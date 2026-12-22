/**
 * Centralized browser-side API client & in-memory Bearer token manager
 * for optional `STUDIO_ACCESS_TOKEN` protection (`R-03`).
 *
 * Security invariants:
 * - Token lives strictly in module memory (never localStorage, sessionStorage, IndexedDB, cookies, URLs, or logs).
 * - Reloading the page clears the token.
 * - `Authorization: Bearer <token>` is only attached to same-origin `/api/*` requests.
 */

export interface StudioAuthState {
  hasToken: boolean;
  modalOpen: boolean;
  lastError: string | null;
  statusMessage: string | null;
  authRequiredDetected: boolean;
}

type StudioAuthListener = (state: StudioAuthState) => void;

let inMemoryToken: string | null = null;
let modalOpen = false;
let lastError: string | null = null;
let statusMessage: string | null = null;
let authRequiredDetected = false;
let interceptorInstalled = false;
let baseFetchImpl: typeof globalThis.fetch | null = null;

const listeners = new Set<StudioAuthListener>();

function snapshotState(): StudioAuthState {
  return {
    hasToken: Boolean(inMemoryToken),
    modalOpen,
    lastError,
    statusMessage,
    authRequiredDetected,
  };
}

function emitState(): void {
  const next = snapshotState();
  for (const listener of listeners) {
    try {
      listener(next);
    } catch {
      // Ignore listener exceptions to keep auth state coherent
    }
  }
}

export function getStudioAuthState(): StudioAuthState {
  return snapshotState();
}

export function subscribeStudioAuthState(listener: StudioAuthListener): () => void {
  listeners.add(listener);
  listener(snapshotState());
  return () => {
    listeners.delete(listener);
  };
}

export function getStudioAccessToken(): string | null {
  return inMemoryToken;
}

export function setStudioAccessToken(token: string | null): void {
  const normalized = typeof token === "string" ? token.trim() : "";
  inMemoryToken = normalized.length > 0 ? normalized : null;
  lastError = null;
  statusMessage = inMemoryToken ? "Jeton d’accès chargé en mémoire pour cette session." : null;
  emitState();
}

export function clearStudioAccessToken(): void {
  inMemoryToken = null;
  lastError = null;
  statusMessage = "Jeton d’accès effacé de la mémoire.";
  emitState();
}

export function openStudioAuthModal(errorMessage?: string | null): void {
  modalOpen = true;
  if (errorMessage !== undefined) {
    lastError = errorMessage;
  }
  emitState();
}

export function closeStudioAuthModal(): void {
  modalOpen = false;
  lastError = null;
  emitState();
}

export function resetStudioAuthStateForTesting(): void {
  inMemoryToken = null;
  modalOpen = false;
  lastError = null;
  statusMessage = null;
  authRequiredDetected = false;
  listeners.clear();
}

export function isSameOriginApiRequest(input: RequestInfo | URL): boolean {
  const rawUrl =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;

  if (!rawUrl) return false;
  if (typeof window !== "undefined" && window.location?.origin) {
    try {
      const parsed = new URL(rawUrl, window.location.origin);
      return parsed.origin === window.location.origin && parsed.pathname.startsWith("/api/");
    } catch {
      return false;
    }
  }

  // Non-browser fallback (Node tests without window.location)
  try {
    const parsed = new URL(rawUrl, "http://localhost");
    return parsed.origin === "http://localhost" && parsed.pathname.startsWith("/api/");
  } catch {
    return false;
  }
}

function mergeAuthorizationHeader(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  token: string
): Headers {
  const headers = new Headers(
    init?.headers || (input instanceof Request ? input.headers : undefined)
  );
  if (!headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  return headers;
}

function resolveUnauthorizedMessage(hadToken: boolean, serverMessage?: string): string {
  if (serverMessage && /invalide|refus/i.test(serverMessage) && hadToken) {
    return "Jeton d’accès invalide ou expiré. Saisissez un jeton Bearer valide (STUDIO_ACCESS_TOKEN).";
  }
  if (hadToken) {
    return "Le serveur a refusé le jeton fourni (HTTP 401). Vérifiez STUDIO_ACCESS_TOKEN et réessayez.";
  }
  return "Ce serveur exige une authentification (STUDIO_ACCESS_TOKEN). Saisissez votre jeton Bearer (conservé uniquement en mémoire).";
}

/**
 * Performs a fetch request attaching the in-memory Bearer token to same-origin `/api/*` calls.
 * On HTTP 401, triggers the authentication modal with a clear user-facing message.
 */
export async function studioFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  fetchFn?: typeof globalThis.fetch
): Promise<Response> {
  const underlyingFetch = fetchFn || baseFetchImpl || globalThis.fetch;
  const isApi = isSameOriginApiRequest(input);
  const activeToken = inMemoryToken;

  let nextInit = init;
  if (isApi && activeToken) {
    const headers = mergeAuthorizationHeader(input, init, activeToken);
    nextInit = { ...init, headers };
  }

  const response = await underlyingFetch(input, nextInit);

  if (isApi && response.status === 401) {
    authRequiredDetected = true;
    let serverErr: string | undefined;
    try {
      const cloned = response.clone();
      const body = (await cloned.json()) as { error?: unknown };
      if (typeof body?.error === "string") {
        serverErr = body.error;
      }
    } catch {
      // Non-JSON 401 response body
    }
    lastError = resolveUnauthorizedMessage(Boolean(activeToken), serverErr);
    modalOpen = true;
    emitState();
  }

  return response;
}

/**
 * Validates a candidate token against a lightweight protected endpoint (`/api/tts/voices`)
 * without persisting it if rejected.
 */
export async function verifyAndSetStudioAccessToken(
  candidateToken: string,
  fetchFn?: typeof globalThis.fetch
): Promise<{ ok: boolean; error?: string }> {
  const trimmed = candidateToken.trim();
  if (!trimmed) {
    return { ok: false, error: "Veuillez saisir un jeton d’accès non vide." };
  }

  const underlyingFetch = fetchFn || baseFetchImpl || globalThis.fetch;
  try {
    const res = await underlyingFetch("/api/tts/voices", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${trimmed}`,
      },
      cache: "no-store",
    });

    if (res.status === 401) {
      lastError = "Jeton refusé par le serveur (HTTP 401). Vérifiez la valeur de STUDIO_ACCESS_TOKEN.";
      authRequiredDetected = true;
      emitState();
      return { ok: false, error: lastError };
    }

    if (!res.ok) {
      const errMsg = `Échec de la vérification du jeton (HTTP ${res.status}).`;
      lastError = errMsg;
      emitState();
      return { ok: false, error: errMsg };
    }

    inMemoryToken = trimmed;
    lastError = null;
    statusMessage = "Authentification réussie (jeton stocké uniquement en mémoire).";
    modalOpen = false;
    emitState();
    return { ok: true };
  } catch (err) {
    const errMsg =
      err instanceof Error
        ? `Erreur réseau lors de la vérification : ${err.message}`
        : "Impossible de joindre le serveur pour vérifier le jeton.";
    lastError = errMsg;
    emitState();
    return { ok: false, error: errMsg };
  }
}

/**
 * Installs a single, idempotent same-origin `/api/*` interceptor on `window.fetch`
 * so all existing modules automatically attach the in-memory Bearer token and handle 401s.
 *
 * Handles sandboxed/instrumented environments where `window.fetch` is getter-only:
 * uses `Object.defineProperty` when configurable, and degrades gracefully without
 * crashing startup if `fetch` cannot be overridden.
 */
export function installStudioAuthFetchInterceptor(
  target?: { fetch?: typeof globalThis.fetch }
): boolean {
  const host = target ?? (typeof window !== "undefined" ? window : undefined);
  if (!host || (!target && interceptorInstalled) || typeof host.fetch !== "function") {
    return false;
  }

  const originalFetch = host.fetch.bind(host);
  const wrappedFetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    studioFetch(input, init, originalFetch)) as typeof globalThis.fetch;

  const descriptor = Object.getOwnPropertyDescriptor(host, "fetch");
  let installed = false;

  try {
    if (!descriptor || descriptor.writable || typeof descriptor.set === "function") {
      host.fetch = wrappedFetch;
      installed = true;
    } else if (descriptor.configurable) {
      Object.defineProperty(host, "fetch", {
        value: wrappedFetch,
        configurable: true,
        writable: true,
        enumerable: descriptor.enumerable ?? true,
      });
      installed = true;
    } else if (typeof console !== "undefined" && typeof console.warn === "function") {
      console.warn(
        "[StudioAuth] Impossible de remplacer window.fetch (propriété en lecture seule non configurable)."
      );
    }
  } catch (err) {
    // Fallback: if direct assignment fails (e.g., proxy/prototype getter), try defineProperty once.
    try {
      if (!descriptor || descriptor.configurable) {
        Object.defineProperty(host, "fetch", {
          value: wrappedFetch,
          configurable: true,
          writable: true,
          enumerable: descriptor?.enumerable ?? true,
        });
        installed = true;
      } else if (typeof console !== "undefined" && typeof console.warn === "function") {
        console.warn("[StudioAuth] Remplacement de window.fetch ignoré :", err);
      }
    } catch (defineErr) {
      if (typeof console !== "undefined" && typeof console.warn === "function") {
        console.warn("[StudioAuth] Remplacement de window.fetch ignoré :", defineErr);
      }
    }
  }

  if (!target) {
    baseFetchImpl = originalFetch;
    if (installed) {
      interceptorInstalled = true;
    }
  }

  return installed;
}
