import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import type { LookupAddress } from 'node:dns';
import { URL } from 'node:url';
import ipaddr from 'ipaddr.js';


export class SafeFetchError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 400, code = 'SSRF_BLOCKED') {
    super(message);
    this.name = 'SafeFetchError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export type DnsLookupFn = (
  hostname: string,
  options: { all: true }
) => Promise<Array<{ address: string; family: number }>>;

export interface SafeFetchOptions {
  method?: 'GET' | 'HEAD' | 'POST';
  headers?: Record<string, string>;
  body?: string | Buffer;
  maxBytes?: number;
  timeoutMs?: number;
  perHopTimeoutMs?: number;
  maxRedirects?: number;
  allowedPorts?: number[];
  allowedHosts?: string[];
  lookupImpl?: DnsLookupFn;
  fetchImpl?: typeof fetch;
  forcePinnedTransport?: boolean;
  onBeforeDispatch?: () => Promise<void> | void;
}

export interface SafeFetchResponse {
  url: string;
  status: number;
  statusText: string;
  headers: Headers;
  body: Buffer;
  ok: boolean;
  text: () => string;
  json: <T = unknown>() => T;
}

const FORBIDDEN_HOSTNAMES = new Set([
  'localhost',
  'ip6-localhost',
  'ip6-loopback',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
]);
const FORBIDDEN_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.onion', '.arpa'];

/**
 * Domaines exclus de l'ingestion automatisée (audit 2026-12-26).
 * AFP Factuel et Le Monde / Les Décodeurs interdisent l'extraction
 * automatisée dans leurs conditions d'utilisation : référence humaine
 * uniquement (lien + citation courte), jamais de scraping, de RSS
 * ni de HTML. Le contrôle vit ici, dans le point de passage unique
 * de toutes les sorties HTTP (`validateUrlSyntaxAndHost`), donc il
 * couvre aussi les cibles de redirection.
 */
export const BLOCKED_INGESTION_HOSTNAMES = new Set([
  'factuel.afp.com',
  'afp.com',
  'afpforum.com',
  'lemonde.fr',
]);

function isBlockedIngestionHost(cleanHost: string): boolean {
  return (
    BLOCKED_INGESTION_HOSTNAMES.has(cleanHost) ||
    [...BLOCKED_INGESTION_HOSTNAMES].some((host) => cleanHost.endsWith(`.${host}`))
  );
}

export function isBlockedIngestionUrl(rawUrl: string): boolean {
  let hostname = '';
  try {
    hostname = new URL(rawUrl).hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return false;
  }
  return isBlockedIngestionHost(hostname);
}

function isPublicUnicastRange(range: string): boolean {
  return range === 'unicast';
}

function isBlockedIpv4Bytes(bytes: number[]): boolean {
  if (bytes.length !== 4) return true;
  const [b0, b1, b2] = bytes;
  if (b0 === 0) return true; // 0.0.0.0/8 ("this network")
  if (b0 === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (b0 === 100 && b1 >= 64 && b1 <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (b0 === 127) return true; // 127.0.0.0/8 (loopback)
  if (b0 === 169 && b1 === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if (b0 === 172 && b1 >= 16 && b1 <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (b0 === 192 && b1 === 0 && b2 === 0) return true; // 192.0.0.0/24 (IETF protocol)
  if (b0 === 192 && b1 === 0 && b2 === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (b0 === 192 && b1 === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (b0 === 198 && (b1 === 18 || b1 === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (b0 === 198 && b1 === 51 && b2 === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (b0 === 203 && b1 === 0 && b2 === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (b0 >= 224) return true; // multicast & reserved (224.0.0.0/4+)
  return false;
}

function parseInetAtonPart(part: string): number | null {
  if (!part) return null;
  if (/^0x[0-9a-f]+$/i.test(part)) {
    const val = Number.parseInt(part, 16);
    return Number.isSafeInteger(val) && val >= 0 && val <= 0xffffffff ? val : null;
  }
  if (/^0[0-7]+$/.test(part)) {
    const val = Number.parseInt(part, 8);
    return Number.isSafeInteger(val) && val >= 0 && val <= 0xffffffff ? val : null;
  }
  if (/^(?:0|[1-9][0-9]*)$/.test(part)) {
    const val = Number.parseInt(part, 10);
    return Number.isSafeInteger(val) && val >= 0 && val <= 0xffffffff ? val : null;
  }
  return null;
}

/**
 * Parses standard, shortened (127.1), decimal (2130706433), hex (0x7f000001),
 * or octal (0177.0.0.1) IPv4 literals into 4 octets, or returns null for DNS names.
 */
export function tryParseNumericOrShortIpv4(rawHost: string): number[] | null {
  const clean = rawHost.trim().replace(/\.+$/, '');
  if (!clean) return null;
  const parts = clean.split('.');
  if (parts.length < 1 || parts.length > 4) return null;

  const nums: number[] = [];
  for (const part of parts) {
    const val = parseInetAtonPart(part);
    if (val === null) return null;
    nums.push(val);
  }

  if (nums.length === 1) {
    const a = nums[0];
    return [(a >>> 24) & 0xff, (a >>> 16) & 0xff, (a >>> 8) & 0xff, a & 0xff];
  }
  if (nums.length === 2) {
    const [a, b] = nums;
    if (a > 0xff || b > 0xffffff) return null;
    return [a, (b >>> 16) & 0xff, (b >>> 8) & 0xff, b & 0xff];
  }
  if (nums.length === 3) {
    const [a, b, c] = nums;
    if (a > 0xff || b > 0xff || c > 0xffff) return null;
    return [a, b, (c >>> 8) & 0xff, c & 0xff];
  }
  const [a, b, c, d] = nums;
  if (a > 0xff || b > 0xff || c > 0xff || d > 0xff) return null;
  return [a, b, c, d];
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const clean = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0];
  if (!clean) {
    return true;
  }

  const numericV4 = tryParseNumericOrShortIpv4(clean);
  if (numericV4) {
    return isBlockedIpv4Bytes(numericV4);
  }

  if (!ipaddr.isValid(clean)) {
    return true;
  }

  try {
    const parsed = ipaddr.parse(clean);
    if (parsed.kind() === 'ipv6') {
      const v6 = parsed as ipaddr.IPv6;
      if (v6.isIPv4MappedAddress()) {
        const mappedV4 = v6.toIPv4Address();
        if (isBlockedIpv4Bytes(mappedV4.toByteArray()) || !isPublicUnicastRange(mappedV4.range())) {
          return true;
        }
      }
      const bytes = v6.toByteArray();
      // ::/96 IPv4-compatible / unspecified / loopback
      if (bytes.slice(0, 12).every((b) => b === 0)) {
        return true;
      }
      // 2002::/16 (6to4) can embed private IPv4 in bytes 2..5
      if (bytes[0] === 0x20 && bytes[1] === 0x02) {
        return true;
      }
      // 2001:0000::/32 (Teredo)
      if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) {
        return true;
      }
      if (!isPublicUnicastRange(v6.range())) {
        return true;
      }
      return false;
    }

    const v4 = parsed as ipaddr.IPv4;
    return isBlockedIpv4Bytes(v4.toByteArray()) || !isPublicUnicastRange(v4.range());
  } catch {
    return true;
  }
}

function validateUrlSyntaxAndHost(
  rawUrl: string,
  options: { allowedPorts?: number[]; allowedHosts?: string[] } = {}
): {
  parsed: URL;
  cleanHost: string;
  effectivePort: number;
  literalIp: { resolvedIp: string; resolvedFamily: 4 | 6 } | null;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SafeFetchError('URL invalide ou malformée.', 400, 'INVALID_URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SafeFetchError(
      'Protocole non autorisé : seuls HTTP et HTTPS sont permis.',
      403,
      'FORBIDDEN_PROTOCOL'
    );
  }

  if (parsed.username || parsed.password) {
    throw new SafeFetchError(
      'Les identifiants intégrés dans l’URL ne sont pas autorisés.',
      403,
      'FORBIDDEN_USERINFO'
    );
  }

  const defaultPort = parsed.protocol === 'https:' ? 443 : 80;
  const effectivePort = parsed.port ? Number(parsed.port) : defaultPort;
  if (!Number.isInteger(effectivePort) || effectivePort < 1 || effectivePort > 65535) {
    throw new SafeFetchError('Port réseau invalide.', 400, 'INVALID_PORT');
  }

  const allowedPorts = options.allowedPorts
    ? new Set(options.allowedPorts)
    : new Set([80, 443]);
  if (!allowedPorts.has(effectivePort)) {
    throw new SafeFetchError(
      `Port réseau non autorisé (${effectivePort}).`,
      403,
      'FORBIDDEN_PORT'
    );
  }

  const cleanHost = parsed.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');

  if (
    !cleanHost ||
    FORBIDDEN_HOSTNAMES.has(cleanHost) ||
    FORBIDDEN_HOST_SUFFIXES.some((suffix) => cleanHost.endsWith(suffix))
  ) {
    throw new SafeFetchError('Hôte local ou interne non autorisé.', 403, 'FORBIDDEN_HOST');
  }

  if (isBlockedIngestionHost(cleanHost)) {
    throw new SafeFetchError(
      'Domaine exclu de l’ingestion automatisée (AFP Factuel / Le Monde : référence humaine uniquement).',
      403,
      'BLOCKED_INGESTION_HOST'
    );
  }

  if (options.allowedHosts && options.allowedHosts.length > 0) {
    const allowedSet = new Set(options.allowedHosts.map((h) => h.toLowerCase()));
    if (!allowedSet.has(cleanHost)) {
      throw new SafeFetchError('Domaine distant hors liste blanche.', 403, 'HOST_NOT_ALLOWLISTED');
    }
  }

  const numericV4 = tryParseNumericOrShortIpv4(cleanHost);
  if (numericV4) {
    if (isBlockedIpv4Bytes(numericV4)) {
      throw new SafeFetchError(
        'Adresse IP privée, locale ou réservée interdite (SSRF).',
        403,
        'FORBIDDEN_IP'
      );
    }
    return {
      parsed,
      cleanHost,
      effectivePort,
      literalIp: { resolvedIp: numericV4.join('.'), resolvedFamily: 4 },
    };
  }

  if (ipaddr.isValid(cleanHost)) {
    if (isBlockedIpAddress(cleanHost)) {
      throw new SafeFetchError(
        'Adresse IP privée, locale ou réservée interdite (SSRF).',
        403,
        'FORBIDDEN_IP'
      );
    }
    const parsedIp = ipaddr.process(cleanHost);
    return {
      parsed,
      cleanHost,
      effectivePort,
      literalIp: {
        resolvedIp: parsedIp.toString(),
        resolvedFamily: parsedIp.kind() === 'ipv6' ? 6 : 4,
      },
    };
  }

  return { parsed, cleanHost, effectivePort, literalIp: null };
}

/**
 * Synchronous hostname/protocol/IP pre-check for outbound URLs.
 * Returns true if the URL is forbidden or malformed.
 */
export function isUrlForbidden(rawUrl: string): boolean {
  try {
    validateUrlSyntaxAndHost(rawUrl);
    return false;
  } catch {
    return true;
  }
}

export async function validateAndResolveUrl(
  rawUrl: string,
  options: {
    allowedPorts?: number[];
    allowedHosts?: string[];
    lookupImpl?: DnsLookupFn;
  } = {}
): Promise<{
  parsed: URL;
  hostname: string;
  port: number;
  resolvedIp: string;
  resolvedFamily: 4 | 6;
  allResolvedIps: string[];
}> {
  const { parsed, cleanHost, effectivePort, literalIp } = validateUrlSyntaxAndHost(rawUrl, options);

  if (literalIp) {
    return {
      parsed,
      hostname: cleanHost,
      port: effectivePort,
      resolvedIp: literalIp.resolvedIp,
      resolvedFamily: literalIp.resolvedFamily,
      allResolvedIps: [literalIp.resolvedIp],
    };
  }

  const lookupFn =
    options.lookupImpl ||
    ((host: string, opts: { all: true }) => dns.lookup(host, opts));

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(cleanHost, { all: true });
  } catch {
    throw new SafeFetchError('Résolution DNS impossible pour l’hôte cible.', 403, 'DNS_ERROR');
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new SafeFetchError('Aucune adresse DNS retournée pour l’hôte cible.', 403, 'DNS_EMPTY');
  }

  for (const rec of records) {
    if (!rec?.address || isBlockedIpAddress(rec.address)) {
      throw new SafeFetchError(
        'L’hôte cible résout vers une adresse IP interdite (SSRF / DNS rebinding).',
        403,
        'DNS_REBINDING_BLOCKED'
      );
    }
  }

  const primary = records[0];
  const parsedPrimary = ipaddr.process(primary.address);
  return {
    parsed,
    hostname: cleanHost,
    port: effectivePort,
    resolvedIp: parsedPrimary.toString(),
    resolvedFamily: parsedPrimary.kind() === 'ipv6' ? 6 : 4,
    allResolvedIps: records.map((r) => r.address),
  };
}

export const validateOutboundUrl = validateAndResolveUrl;

function createPinnedLookup(resolvedIp: string, resolvedFamily: 4 | 6) {
  return (
    _hostname: string,
    optionsOrCb:
      | number
      | { all?: boolean }
      | ((err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void),
    maybeCb?: (
      err: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number
    ) => void
  ) => {
    const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
    const opts = typeof optionsOrCb === 'object' && optionsOrCb !== null ? optionsOrCb : undefined;
    if (!cb) return;
    if (opts?.all) {
      cb(null, [{ address: resolvedIp, family: resolvedFamily }]);
      return;
    }
    cb(null, resolvedIp, resolvedFamily);
  };
}

async function readBoundedWebBody(
  response: Response,
  maxBytes: number,
  deadlineMs: number
): Promise<Buffer> {
  const cl = response.headers.get('content-length');
  if (cl) {
    const parsedCl = Number.parseInt(cl, 10);
    if (Number.isFinite(parsedCl) && parsedCl > maxBytes) {
      throw new SafeFetchError(
        `Réponse distante trop volumineuse (> ${Math.round(maxBytes / 1024)} Ko).`,
        413,
        'RESPONSE_TOO_LARGE'
      );
    }
  }

  if (!response.body) {
    if (typeof response.arrayBuffer === 'function') {
      const buf = Buffer.from(await response.arrayBuffer());
      if (buf.length > maxBytes) {
        throw new SafeFetchError(
          `Réponse distante trop volumineuse (> ${Math.round(maxBytes / 1024)} Ko).`,
          413,
          'RESPONSE_TOO_LARGE'
        );
      }
      return buf;
    }
    return Buffer.alloc(0);
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const remainingMs = deadlineMs - Date.now();
      if (remainingMs <= 0) {
        await reader.cancel().catch(() => undefined);
        throw new SafeFetchError('Délai dépassé lors du téléchargement distant.', 504, 'TIMEOUT');
      }
      let readTimer: ReturnType<typeof setTimeout> | undefined;
      let readResult: ReadableStreamReadResult<Uint8Array>;
      try {
        readResult = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => {
            readTimer = setTimeout(() => {
              reject(
                new SafeFetchError(
                  'Délai dépassé lors du téléchargement distant.',
                  504,
                  'TIMEOUT'
                )
              );
              void reader.cancel().catch(() => undefined);
            }, remainingMs);
          }),
        ]);
      } finally {
        if (readTimer !== undefined) {
          clearTimeout(readTimer);
        }
      }
      const { done, value } = readResult;
      if (done) break;
      if (value && value.byteLength > 0) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new SafeFetchError(
            `Réponse distante trop volumineuse (> ${Math.round(maxBytes / 1024)} Ko).`,
            413,
            'RESPONSE_TOO_LARGE'
          );
        }
        chunks.push(Buffer.from(value));
      }
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks);
}

function executePinnedNodeHttpRequest(params: {
  parsed: URL;
  port: number;
  resolvedIp: string;
  resolvedFamily: 4 | 6;
  method: string;
  headers: Record<string, string>;
  body?: string | Buffer;
  maxBytes: number;
  timeoutMs: number;
}): Promise<{
  status: number;
  statusText: string;
  headers: Headers;
  body: Buffer;
}> {
  return new Promise((resolve, reject) => {
    const isHttps = params.parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const pinnedLookup = createPinnedLookup(params.resolvedIp, params.resolvedFamily);

    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const reqOptions: https.RequestOptions = {
      protocol: params.parsed.protocol,
      hostname: params.parsed.hostname,
      port: params.port,
      path: `${params.parsed.pathname}${params.parsed.search}`,
      method: params.method,
      headers: params.headers,
      lookup: pinnedLookup as unknown as https.RequestOptions['lookup'],
      ...(isHttps ? { servername: params.parsed.hostname } : {}),
    };

    const req = transport.request(reqOptions, (res) => {
      const outHeaders = new Headers();
      for (const [k, v] of Object.entries(res.headers)) {
        if (Array.isArray(v)) {
          v.forEach((item) => outHeaders.append(k, item));
        } else if (typeof v === 'string') {
          outHeaders.set(k, v);
        }
      }

      const clHeader = res.headers['content-length'];
      if (clHeader) {
        const cl = Number.parseInt(Array.isArray(clHeader) ? clHeader[0] : clHeader, 10);
        if (Number.isFinite(cl) && cl > params.maxBytes) {
          res.destroy();
          fail(
            new SafeFetchError(
              `Réponse distante trop volumineuse (> ${Math.round(params.maxBytes / 1024)} Ko).`,
              413,
              'RESPONSE_TOO_LARGE'
            )
          );
          return;
        }
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;

      res.on('data', (chunk: Buffer | string) => {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        totalBytes += buf.length;
        if (totalBytes > params.maxBytes) {
          res.destroy();
          fail(
            new SafeFetchError(
              `Réponse distante trop volumineuse (> ${Math.round(params.maxBytes / 1024)} Ko).`,
              413,
              'RESPONSE_TOO_LARGE'
            )
          );
          return;
        }
        chunks.push(buf);
      });

      res.on('end', () => {
        if (settled) return;
        settled = true;
        resolve({
          status: res.statusCode || 502,
          statusText: res.statusMessage || '',
          headers: outHeaders,
          body: Buffer.concat(chunks),
        });
      });

      res.on('error', (err) => fail(err));
    });

    req.setTimeout(params.timeoutMs, () => {
      req.destroy(
        new SafeFetchError('Délai dépassé lors de la requête distante.', 504, 'TIMEOUT')
      );
    });

    req.on('error', (err) => {
      if (err instanceof SafeFetchError) {
        fail(err);
      } else {
        fail(
          new SafeFetchError(
            `Erreur de connexion distante : ${err.message}`,
            502,
            'UPSTREAM_NETWORK_ERROR'
          )
        );
      }
    });

    if (params.body && params.method !== 'GET' && params.method !== 'HEAD') {
      req.write(params.body);
    }
    req.end();
  });
}

function buildHopHeaders(
  baseHeaders: Record<string, string>,
  previousOrigin: string,
  nextOrigin: string
): Record<string, string> {
  if (previousOrigin === nextOrigin) {
    return { ...baseHeaders };
  }
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(baseHeaders)) {
    const lower = k.toLowerCase();
    if (
      lower === 'authorization' ||
      lower === 'cookie' ||
      lower === 'x-api-key' ||
      lower === 'x-goog-api-key'
    ) {
      continue;
    }
    clean[k] = v;
  }
  return clean;
}

export async function safeFetchUrl(
  rawUrl: string,
  options: SafeFetchOptions = {}
): Promise<SafeFetchResponse> {
  const maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
  const timeoutMs =
    typeof options.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : 15_000;
  const perHopTimeoutMs =
    typeof options.perHopTimeoutMs === 'number' &&
    Number.isFinite(options.perHopTimeoutMs) &&
    options.perHopTimeoutMs > 0
      ? Math.floor(options.perHopTimeoutMs)
      : timeoutMs;
  const maxRedirects = options.maxRedirects ?? 5;
  const deadlineMs = Date.now() + timeoutMs;

  let currentUrl = rawUrl;
  let currentMethod: string = options.method || 'GET';
  let currentBody = options.body;
  let currentHeaders = { ...options.headers };
  let redirects = 0;
  let mustStayHttps = false;
  const visitedHopKeys = new Set<string>();

  while (true) {
    const resolved = await validateAndResolveUrl(currentUrl, {
      allowedPorts: options.allowedPorts,
      allowedHosts: options.allowedHosts,
      lookupImpl: options.lookupImpl,
    });

    if (resolved.parsed.protocol === 'https:') {
      mustStayHttps = true;
    }

    const hopKey = `${currentMethod}:${resolved.parsed.toString()}`;
    if (visitedHopKeys.has(hopKey)) {
      throw new SafeFetchError('Boucle de redirection HTTP détectée.', 403, 'REDIRECT_LOOP');
    }
    visitedHopKeys.add(hopKey);

    if (options.onBeforeDispatch) {
      await options.onBeforeDispatch();
    }

    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 0) {
      throw new SafeFetchError('Délai dépassé lors de la requête distante.', 504, 'TIMEOUT');
    }
    const hopTimeoutMs = Math.max(100, Math.min(perHopTimeoutMs, remainingMs));

    // Keep IP-pinned Node HTTP/HTTPS transport active by default even if globalThis.fetch
    // was monkey-patched. Explicit options.fetchImpl is reserved for isolated unit tests.
    const activeFetch = options.fetchImpl || globalThis.fetch;
    const usePinnedTransport = options.forcePinnedTransport === true || !options.fetchImpl;

    let status: number;
    let statusText: string;
    let headers: Headers;
    let body: Buffer;

    if (usePinnedTransport) {
      const res = await executePinnedNodeHttpRequest({
        parsed: resolved.parsed,
        port: resolved.port,
        resolvedIp: resolved.resolvedIp,
        resolvedFamily: resolved.resolvedFamily,
        method: currentMethod,
        headers: currentHeaders,
        body: currentBody,
        maxBytes,
        timeoutMs: hopTimeoutMs,
      });
      status = res.status;
      statusText = res.statusText;
      headers = res.headers;
      body = res.body;
    } else {
      const fetchBody =
        currentBody !== undefined && currentMethod !== 'GET' && currentMethod !== 'HEAD'
          ? typeof currentBody === 'string'
            ? currentBody
            : new Uint8Array(currentBody)
          : undefined;
      let webRes: Response;
      try {
        webRes = await activeFetch(currentUrl, {
          method: currentMethod,
          headers: currentHeaders,
          body: fetchBody,
          redirect: 'manual',
          signal: AbortSignal.timeout(hopTimeoutMs),
        });
      } catch (err) {
        if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
          throw new SafeFetchError('Délai dépassé lors de la requête distante.', 504, 'TIMEOUT');
        }
        throw err;
      }
      status = webRes.status;
      statusText = webRes.statusText;
      headers = webRes.headers;
      if ([301, 302, 303, 307, 308].includes(status)) {
        body = Buffer.alloc(0);
      } else {
        body = await readBoundedWebBody(webRes, maxBytes, deadlineMs);
      }
    }

    if ([301, 302, 303, 307, 308].includes(status)) {
      const location = headers.get('location');
      if (!location) {
        return {
          url: currentUrl,
          status,
          statusText,
          headers,
          body,
          ok: status >= 200 && status < 300,
          text: () => body.toString('utf8'),
          json: <T = unknown>() => JSON.parse(body.toString('utf8')) as T,
        };
      }
      if (redirects >= maxRedirects) {
        throw new SafeFetchError('Trop de redirections HTTP.', 403, 'TOO_MANY_REDIRECTS');
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        throw new SafeFetchError('URL de redirection invalide.', 403, 'INVALID_REDIRECT');
      }
      if (mustStayHttps && nextUrl.protocol === 'http:') {
        throw new SafeFetchError(
          'Rétrogradation de protocole HTTPS vers HTTP interdite lors d’une redirection.',
          403,
          'HTTPS_DOWNGRADE_BLOCKED'
        );
      }
      currentHeaders = buildHopHeaders(currentHeaders, resolved.parsed.origin, nextUrl.origin);
      if (status === 303 || ((status === 301 || status === 302) && currentMethod === 'POST')) {
        currentMethod = 'GET';
        currentBody = undefined;
      }
      currentUrl = nextUrl.toString();
      redirects += 1;
      continue;
    }

    return {
      url: currentUrl,
      status,
      statusText,
      headers,
      body,
      ok: status >= 200 && status < 300,
      text: () => body.toString('utf8'),
      json: <T = unknown>() => JSON.parse(body.toString('utf8')) as T,
    };
  }
}

export async function fetchWithValidatedRedirects(
  initialUrl: string,
  options: SafeFetchOptions = {}
): Promise<SafeFetchResponse> {
  return safeFetchUrl(initialUrl, options);
}
