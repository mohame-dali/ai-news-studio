/**
 * AI News Studio — Client Openverse (module feuille, extrait de
 * `server/handlers/mediaHandler.ts`, Milestone 2 Part B, item 3c).
 *
 * Regroupe tout l'état et toute la logique propres à Openverse : constantes
 * de temporisation, cooldown 429 (Retry-After honoré, cf. Issue 4),
 * pacing (intervalle minimal + concurrence max. 2), déduplication des
 * requêtes en vol et file d'attente limitée.
 *
 * Dépendances : `../safeFetch.ts` uniquement, plus un `import type` de
 * `NormalizedMediaItem` (effacé à la compilation — aucun cycle à
 * l'exécution). Aucune autre dépendance, aucun comportement modifié :
 * `mediaHandler.ts` ré-exporte l'API publique pour compatibilité.
 */

import {
  SafeFetchError,
  fetchWithValidatedRedirects,
  type DnsLookupFn,
  type SafeFetchResponse,
} from '../safeFetch.ts';
import type { NormalizedMediaItem } from '../handlers/mediaHandler.ts';

export const OPENVERSE_TIMEOUT_MS = 8_000;
export const OPENVERSE_COOLDOWN_MS = 60_000;
export const OPENVERSE_MIN_INTERVAL_MS = 1_200;
export const OPENVERSE_MAX_CONCURRENCY = 2;
export const OPENVERSE_NEGATIVE_CACHE_TTL_MS = 30_000;
export const OPENVERSE_MAX_RETRY_AFTER_MS = 24 * 60 * 60 * 1000;

export type OpenverseSearchResult = {
  ok: boolean;
  degraded?: boolean;
  items: NormalizedMediaItem[];
  results?: NormalizedMediaItem[];
  status?: number;
  error?: string;
};

let openversePacingChain: Promise<void> = Promise.resolve();
let openverseActiveCount = 0;
const openverseWaitQueue: Array<() => void> = [];
export const openverseInFlightRequests = new Map<string, Promise<OpenverseSearchResult>>();
let lastOpenverseRequestAt = 0;
let openverseCooldownUntil = 0;
let openverseCooldownWarned = false;

export function getOpenverseConcurrencyStats(): {
  active: number;
  queued: number;
  inFlightKeys: number;
} {
  return {
    active: openverseActiveCount,
    queued: openverseWaitQueue.length,
    inFlightKeys: openverseInFlightRequests.size,
  };
}

export function isOpenverseCooldownActive(now = Date.now()): boolean {
  return now < openverseCooldownUntil;
}

export function getOpenverseCooldownRemainingSec(now = Date.now()): number {
  return Math.max(0, Math.ceil((openverseCooldownUntil - now) / 1000));
}

export function resetOpenverseCooldownForTesting(): void {
  openverseCooldownUntil = 0;
  openverseCooldownWarned = false;
}

/**
 * Réinitialise tout l'état mutable du client Openverse (tests uniquement) :
 * requêtes en vol, horodatage de la dernière requête et cooldown.
 * Appelée par `resetMediaProviderCachesForTesting()` dans mediaHandler.ts.
 */
export function resetOpenverseClientForTesting(): void {
  openverseInFlightRequests.clear();
  lastOpenverseRequestAt = 0;
  resetOpenverseCooldownForTesting();
}

/**
 * Parse un en-tête HTTP `Retry-After` (RFC 9110 §10.2.3) : délai en secondes
 * ou date HTTP. Retourne le délai en millisecondes, plafonné à
 * OPENVERSE_MAX_RETRY_AFTER_MS, ou `null` si l'en-tête est absent, invalide
 * ou désigne un instant passé (l'appelant retombe alors sur le cooldown
 * fixe OPENVERSE_COOLDOWN_MS).
 */
export function parseOpenverseRetryAfterMs(
  raw: string | null | undefined,
  nowMs: number = Date.now()
): number | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return null;
  const asSeconds = Number(value);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.min(Math.floor(asSeconds * 1000), OPENVERSE_MAX_RETRY_AFTER_MS);
  }
  const asDateMs = Date.parse(value);
  if (Number.isFinite(asDateMs)) {
    const delayMs = asDateMs - nowMs;
    if (delayMs <= 0) return null;
    return Math.min(delayMs, OPENVERSE_MAX_RETRY_AFTER_MS);
  }
  return null;
}

export function activateOpenverseCooldown(reason: string, waitMs: number = OPENVERSE_COOLDOWN_MS): void {
  const now = Date.now();
  const alreadyActive = now < openverseCooldownUntil;
  const effectiveWaitMs = Math.min(
    Math.max(0, Math.floor(waitMs)),
    OPENVERSE_MAX_RETRY_AFTER_MS
  );
  // Ne jamais raccourcir un refroidissement déjà actif : une 5xx ne doit
  // pas lever un ban 429 de 23 h.
  openverseCooldownUntil = Math.max(openverseCooldownUntil, now + effectiveWaitMs);
  if (!alreadyActive || !openverseCooldownWarned) {
    openverseCooldownWarned = true;
    console.warn(`[Openverse] Fast-fail (${reason}) — mode dégradé activé pour ${Math.ceil(effectiveWaitMs / 1000)} s.`);
  }
}

export interface OpenverseServerOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  lookupImpl?: DnsLookupFn;
}

function isOpenverseTimeoutOrAbortError(err: unknown): boolean {
  if (err instanceof SafeFetchError) {
    return err.code === 'TIMEOUT' || err.statusCode === 504;
  }
  if (err instanceof Error) {
    return (
      err.name === 'TimeoutError' ||
      err.name === 'AbortError' ||
      /timeout|timed out|aborted/i.test(err.message)
    );
  }
  if (typeof err === 'object' && err !== null && 'name' in err) {
    const name = String((err as { name?: unknown }).name || '');
    return name === 'TimeoutError' || name === 'AbortError';
  }
  return false;
}

async function acquireOpenverseSlot(): Promise<void> {
  if (openverseActiveCount >= OPENVERSE_MAX_CONCURRENCY) {
    await new Promise<void>((resolve) => {
      openverseWaitQueue.push(resolve);
    });
  }
  openverseActiveCount += 1;
}

function releaseOpenverseSlot(): void {
  openverseActiveCount = Math.max(0, openverseActiveCount - 1);
  const next = openverseWaitQueue.shift();
  if (next) next();
}

async function waitForOpenversePacing(): Promise<boolean> {
  let allowed = true;
  const step = openversePacingChain.then(async () => {
    if (isOpenverseCooldownActive()) {
      allowed = false;
      return;
    }
    if (lastOpenverseRequestAt > 0) {
      const delay = Math.max(0, OPENVERSE_MIN_INTERVAL_MS - (Date.now() - lastOpenverseRequestAt));
      if (delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      if (isOpenverseCooldownActive()) {
        allowed = false;
        return;
      }
    }
    lastOpenverseRequestAt = Date.now();
  });
  openversePacingChain = step.then(() => undefined, () => undefined);
  await step;
  return allowed;
}

export async function fetchOpenverseQueued(
  url: string,
  options: OpenverseServerOptions = {}
): Promise<{ degraded: true; reason: string } | { degraded: false; response: SafeFetchResponse }> {
  if (isOpenverseCooldownActive()) {
    return { degraded: true, reason: 'cooldown actif' };
  }

  const effectiveTimeoutMs =
    typeof options.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : OPENVERSE_TIMEOUT_MS;

  await acquireOpenverseSlot();
  try {
    if (isOpenverseCooldownActive()) {
      return { degraded: true, reason: 'cooldown actif' };
    }
    const pacedOk = await waitForOpenversePacing();
    if (!pacedOk || isOpenverseCooldownActive()) {
      return { degraded: true, reason: 'cooldown actif' };
    }

    try {
      const response = await fetchWithValidatedRedirects(url, {
        timeoutMs: effectiveTimeoutMs,
        perHopTimeoutMs: effectiveTimeoutMs,
        maxBytes: 2 * 1024 * 1024,
        maxRedirects: 5,
        allowedPorts: [443],
        allowedHosts: ['api.openverse.org'],
        headers: {
          'User-Agent': 'AINewsStudio/1.0 (contact@example.com)',
          Accept: 'application/json',
        },
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.lookupImpl ? { lookupImpl: options.lookupImpl } : {}),
      });

      if (response.status === 429 || response.status >= 500) {
        const reason = `HTTP ${response.status}`;
        // 429 : honorer Retry-After (secondes ou date HTTP) au lieu du
        // cooldown fixe de 60 s. Sans en-tête (ou en-tête invalide), on
        // retombe sur OPENVERSE_COOLDOWN_MS. Jamais de sleep synchrone :
        // les appels suivants fast-fail sur openverseCooldownUntil.
        const retryAfterMs =
          response.status === 429
            ? parseOpenverseRetryAfterMs(response.headers.get('retry-after'))
            : null;
        activateOpenverseCooldown(reason, retryAfterMs ?? OPENVERSE_COOLDOWN_MS);
        return { degraded: true, reason };
      }

      return { degraded: false, response };
    } catch (err) {
      if (isOpenverseTimeoutOrAbortError(err)) {
        const reason =
          err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')
            ? err.name
            : 'TimeoutError';
        activateOpenverseCooldown(reason);
        return { degraded: true, reason };
      }
      throw err;
    }
  } finally {
    releaseOpenverseSlot();
  }
}
