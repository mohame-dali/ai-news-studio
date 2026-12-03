import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import type { LookupAddress } from 'node:dns';
import { URL } from 'node:url';
import ipaddr from 'ipaddr.js';

const NATIVE_FETCH = globalThis.fetch;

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
  maxRedirects?: number;
  allowedPorts?: number[];
  allowedHosts?: string[];
  lookupImpl?: DnsLookupFn;
  forcePinnedTransport?: boolean;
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

const FORBIDDEN_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.onion', '.arpa'];

function isPublicUnicastRange(range: string): boolean {
  return range === 'unicast';
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const clean = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0];
  if (!clean || !ipaddr.isValid(clean)) {
    return true;
  }

  try {
    const parsed = ipaddr.parse(clean);
    if (parsed.kind() === 'ipv6') {
      const v6 = parsed as ipaddr.IPv6;
      if (v6.isIPv4MappedAddress()) {
        const mappedV4 = v6.toIPv4Address();
        if (!isPublicUnicastRange(mappedV4.range())) {
          return true;
        }
      }
      // Explicitly block Teredo / 6to4 / IPv4-compatible / loopback / ULA / link-local / multicast
      const bytes = v6.toByteArray();
      // ::/96 IPv4-compatible or ::ffff:0:0/96 already checked via process/isIPv4MappedAddress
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
    return !isPublicUnicastRange(v4.range());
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
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SafeFetchError('URL invalide ou malformée.', 400, 'INVALID_URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SafeFetchError(
      'Protocole non autorisé : seuls HTTP et HTTPS sont permis.',
      400,
      'FORBIDDEN_PROTOCOL'
    );
  }

  if (parsed.username || parsed.password) {
    throw new SafeFetchError(
      'Les identifiants intégrés dans l’URL ne sont pas autorisés.',
      400,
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
    : new Set([defaultPort]);
  if (!allowedPorts.has(effectivePort)) {
    throw new SafeFetchError(
      `Port réseau non autorisé (${effectivePort}).`,
      400,
      'FORBIDDEN_PORT'
    );
  }

  const cleanHost = parsed.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');

  if (
    !cleanHost ||
    cleanHost === 'localhost' ||
    FORBIDDEN_HOST_SUFFIXES.some((suffix) => cleanHost.endsWith(suffix))
  ) {
    throw new SafeFetchError('Hôte local ou interne non autorisé.', 400, 'FORBIDDEN_HOST');
  }

  if (options.allowedHosts && options.allowedHosts.length > 0) {
    const allowedSet = new Set(options.allowedHosts.map((h) => h.toLowerCase()));
    if (!allowedSet.has(cleanHost)) {
      throw new SafeFetchError('Domaine distant hors liste blanche.', 400, 'HOST_NOT_ALLOWLISTED');
    }
  }

  if (ipaddr.isValid(cleanHost)) {
    if (isBlockedIpAddress(cleanHost)) {
      throw new SafeFetchError(
        'Adresse IP privée, locale ou réservée interdite (SSRF).',
        400,
        'FORBIDDEN_IP'
      );
    }
    const parsedIp = ipaddr.process(cleanHost);
    return {
      parsed,
      hostname: cleanHost,
      port: effectivePort,
      resolvedIp: parsedIp.toString(),
      resolvedFamily: parsedIp.kind() === 'ipv6' ? 6 : 4,
      allResolvedIps: [parsedIp.toString()],
    };
  }

  const lookupFn =
    options.lookupImpl ||
    ((host: string, opts: { all: true }) => dns.lookup(host, opts));

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(cleanHost, { all: true });
  } catch {
    throw new SafeFetchError('Résolution DNS impossible pour l’hôte cible.', 400, 'DNS_ERROR');
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new SafeFetchError('Aucune adresse DNS retournée pour l’hôte cible.', 400, 'DNS_EMPTY');
  }

  for (const rec of records) {
    if (!rec?.address || isBlockedIpAddress(rec.address)) {
      throw new SafeFetchError(
        'L’hôte cible résout vers une adresse IP interdite (SSRF / DNS rebinding).',
        400,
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
      const { done, value } = await reader.read();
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
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxRedirects = options.maxRedirects ?? 5;
  const deadlineMs = Date.now() + timeoutMs;

  let currentUrl = rawUrl;
  let currentMethod: string = options.method || 'GET';
  let currentBody = options.body;
  let currentHeaders = { ...(options.headers || {}) };
  let redirects = 0;

  while (true) {
    const resolved = await validateAndResolveUrl(currentUrl, {
      allowedPorts: options.allowedPorts,
      allowedHosts: options.allowedHosts,
      lookupImpl: options.lookupImpl,
    });

    const remainingMs = Math.max(100, deadlineMs - Date.now());
    if (Date.now() >= deadlineMs) {
      throw new SafeFetchError('Délai dépassé lors de la requête distante.', 504, 'TIMEOUT');
    }

    const usePinnedTransport =
      options.forcePinnedTransport === true || globalThis.fetch === NATIVE_FETCH;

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
        timeoutMs: remainingMs,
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
      const webRes = await globalThis.fetch(currentUrl, {
        method: currentMethod,
        headers: currentHeaders,
        body: fetchBody,
        redirect: 'manual',
        signal: AbortSignal.timeout(remainingMs),
      });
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
        throw new SafeFetchError('Trop de redirections HTTP.', 400, 'TOO_MANY_REDIRECTS');
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        throw new SafeFetchError('URL de redirection invalide.', 400, 'INVALID_REDIRECT');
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
