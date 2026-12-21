/**
 * Pure TypeScript synchronous canonical serialization & FNV-1a 64-bit content fingerprinting.
 * Browser-safe and Node-safe (no `node:crypto`, no async `crypto.subtle.digest()`).
 */

const FNV1A_64_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV1A_64_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

function normalizeCanonical(value: unknown): unknown {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => {
      const normalized = normalizeCanonical(item);
      return normalized === undefined ? null : normalized;
    });
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(
        ([, val]) =>
          val !== undefined && typeof val !== "function" && typeof val !== "symbol"
      )
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const sorted: Record<string, unknown> = {};
    for (const [key, val] of entries) {
      const normalized = normalizeCanonical(val);
      if (normalized !== undefined) {
        sorted[key] = normalized;
      }
    }
    return sorted;
  }
  return undefined;
}

export function stableStringify(value: unknown): string {
  const normalized = normalizeCanonical(value);
  return JSON.stringify(normalized === undefined ? null : normalized);
}

/**
 * Deterministic UTF-8 byte encoding matching `TextEncoder` when available,
 * with a pure TypeScript UTF-16 -> UTF-8 surrogate-pair fallback.
 */
export function encodeUtf8Bytes(input: string): Uint8Array {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(input);
  }
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i++) {
    let code = input.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i++;
        bytes.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f)
        );
      } else {
        bytes.push(0xef, 0xbf, 0xbd);
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      bytes.push(0xef, 0xbf, 0xbd);
    } else {
      bytes.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  return new Uint8Array(bytes);
}

/**
 * Synchronous FNV-1a 64-bit fingerprint over UTF-8 bytes, formatted as 16 lowercase hex chars.
 */
export function fnv1a64Hex(input: string): string {
  const bytes = encodeUtf8Bytes(input);
  let state = FNV1A_64_OFFSET_BASIS;
  for (let i = 0; i < bytes.length; i++) {
    state ^= BigInt(bytes[i]);
    state = (state * FNV1A_64_PRIME) & MASK_64;
  }
  return state.toString(16).padStart(16, "0");
}

/**
 * Synchronous deterministic 64-bit FNV-1a content fingerprint over canonical sorted JSON.
 */
export function contentFingerprint(value: unknown): string {
  return fnv1a64Hex(stableStringify(value));
}
