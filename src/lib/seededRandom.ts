/**
 * Seeded deterministic pseudo-random number generator.
 *
 * Purpose
 * -------
 * Render paths in ai-news-studio must be deterministic: the same script and
 * the same seed must always produce the same frames, grain, vignette, Ken
 * Burns pans, and layout jitter. `Math.random()` and `Date.now()` break that
 * guarantee, so renderers should draw randomness from this leaf instead.
 *
 * This module is a pure, zero-import leaf: it imports nothing (not even
 * Node built-ins), uses no `Math.random`, no `Date.now`, and no `crypto`.
 * It is safe to import from both the browser client and the Node server.
 *
 * NOT wired into any renderer yet. Milestone 2 will swap the renderers'
 * `Math.random()` calls over to `createSeededRandom(...)`.
 *
 * Algorithm
 * ---------
 * - Core: mulberry32 (G. W. Brydges / Chris Wellons), a small, fast 32-bit
 *   PRNG with a full 2^32 period. Well-known, public-domain reference:
 *   https://github.com/bryc/code/blob/master/jshash/PRNGs.md
 * - String seeds: cyrb53 (Christopher Wellons), a 53-bit string hash. We
 *   take its lower 32 bits as the mulberry32 seed. cyrb53 was preferred
 *   over FNV-1a / xfnv because it has better avalanche behaviour and fewer
 *   collisions for short, similar strings (e.g. segment ids, scene names).
 *   Reference: https://github.com/bryc/code/blob/master/jshash/hashes/cyrb53.js
 *
 * A numeric seed is coerced to an unsigned 32-bit integer (`seed >>> 0`),
 * so `createSeededRandom(42)` and `createSeededRandom("42")` are NOT the
 * same sequence: the string path goes through cyrb53 first. The documented
 * equivalence is `createSeededRandom(n)` === `createSeededRandom(hashSeed(s))`
 * when `n === hashSeed(s)`.
 */

export interface SeededRandom {
  /** Next pseudo-random float in [0, 1). */
  next(): number;
  /**
   * Next pseudo-random integer in [min, max).
   * @throws RangeError when the range is empty or invalid (min >= max,
   * or min/max are not finite integers).
   */
  nextInt(min: number, max: number): number;
  /** Next pseudo-random float in [min, max). */
  nextRange(min: number, max: number): number;
  /**
   * Pick one element of `items`, deterministically for this seed.
   * @throws RangeError when `items` is empty.
   */
  pick<T>(items: readonly T[]): T;
}

/**
 * Hash a string to an unsigned 32-bit seed (cyrb53, lower 32 bits).
 * Stable across calls and across processes: same string -> same number.
 */
export function hashSeed(input: string): number {
  // cyrb53 (Christopher Wellons), 53-bit hash; we keep the low 32 bits.
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  // h2 is the 53-bit hash's low word; return it as uint32.
  return h2 >>> 0;
}

/**
 * Create a deterministic PRNG from a numeric seed or a string seed.
 * Same seed -> identical sequences, across calls and across processes.
 */
export function createSeededRandom(seed: number | string): SeededRandom {
  let state: number =
    typeof seed === "string" ? hashSeed(seed) : (seed >>> 0);

  function next(): number {
    // mulberry32 (G. W. Brydges).
    state = (state + 0x6d2b79f5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function nextInt(min: number, max: number): number {
    if (!Number.isInteger(min) || !Number.isInteger(max)) {
      throw new RangeError(
        `nextInt expects integer bounds, got min=${min}, max=${max}`,
      );
    }
    if (min >= max) {
      throw new RangeError(
        `nextInt expects min < max, got min=${min}, max=${max}`,
      );
    }
    return min + Math.floor(next() * (max - min));
  }

  function nextRange(min: number, max: number): number {
    if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) {
      throw new RangeError(
        `nextRange expects finite min < max, got min=${min}, max=${max}`,
      );
    }
    return min + next() * (max - min);
  }

  function pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new RangeError("pick expects a non-empty array");
    }
    return items[nextInt(0, items.length)];
  }

  return { next, nextInt, nextRange, pick };
}
