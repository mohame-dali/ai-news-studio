import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createSeededRandom, hashSeed } from "./seededRandom";

describe("hashSeed", () => {
  it("is stable: same string -> same number", () => {
    assert.equal(hashSeed("scene-12"), hashSeed("scene-12"));
    assert.equal(hashSeed(""), hashSeed(""));
    assert.equal(hashSeed("Youssef et Pablo"), hashSeed("Youssef et Pablo"));
  });

  it("returns an unsigned 32-bit integer", () => {
    for (const input of ["", "a", "scene-1", "longer seed string 12345"]) {
      const value = hashSeed(input);
      assert.ok(Number.isInteger(value));
      assert.ok(value >= 0 && value <= 0xffffffff);
    }
  });

  it("distinguishes different strings", () => {
    const values = new Set([
      "scene-1",
      "scene-2",
      "scene-3",
      "scene-4",
      "scene-5",
    ].map(hashSeed));
    assert.equal(values.size, 5);
  });
});

describe("createSeededRandom", () => {
  it("is deterministic: same numeric seed -> same first 10 values", () => {
    const a = createSeededRandom(42);
    const b = createSeededRandom(42);
    for (let i = 0; i < 10; i++) {
      assert.equal(a.next(), b.next());
    }
  });

  it("is deterministic: same string seed -> same values", () => {
    const a = createSeededRandom("vox-hook");
    const b = createSeededRandom("vox-hook");
    const valuesA = Array.from({ length: 10 }, () => a.next());
    const valuesB = Array.from({ length: 10 }, () => b.next());
    assert.deepEqual(valuesA, valuesB);
  });

  it("number seed equal to hashSeed of a string behaves identically", () => {
    const seed = hashSeed("actu-65s");
    const fromString = createSeededRandom("actu-65s");
    const fromNumber = createSeededRandom(seed);
    for (let i = 0; i < 10; i++) {
      assert.equal(fromString.next(), fromNumber.next());
    }
  });

  it("different seeds give different sequences", () => {
    const seeds = [1, 2, 3, 42, 12345];
    const sequences = seeds.map((seed) =>
      Array.from({ length: 10 }, () => createSeededRandom(seed).next()),
    );
    // Every pair of sequences must differ somewhere.
    for (let i = 0; i < sequences.length; i++) {
      for (let j = i + 1; j < sequences.length; j++) {
        assert.notDeepEqual(sequences[i], sequences[j]);
      }
    }
    const stringSequences = ["a", "b", "c", "seed", "vox"].map((seed) =>
      Array.from({ length: 10 }, () => createSeededRandom(seed).next()),
    );
    for (let i = 0; i < stringSequences.length; i++) {
      for (let j = i + 1; j < stringSequences.length; j++) {
        assert.notDeepEqual(stringSequences[i], stringSequences[j]);
      }
    }
  });

  it("next() always returns a float in [0, 1)", () => {
    const rng = createSeededRandom("range-check");
    for (let i = 0; i < 10000; i++) {
      const value = rng.next();
      assert.ok(value >= 0 && value < 1, `out of range: ${value}`);
    }
  });

  it("nextInt respects bounds over many draws", () => {
    const rng = createSeededRandom(7);
    const seen = new Set<number>();
    for (let i = 0; i < 1000; i++) {
      const value = rng.nextInt(3, 9);
      assert.ok(Number.isInteger(value));
      assert.ok(value >= 3 && value < 9, `out of range: ${value}`);
      seen.add(value);
    }
    // Over 1000 draws the full range [3, 9) should be covered.
    assert.equal(seen.size, 6);
  });

  it("nextInt throws on min >= max", () => {
    const rng = createSeededRandom(1);
    assert.throws(() => rng.nextInt(5, 5), RangeError);
    assert.throws(() => rng.nextInt(6, 5), RangeError);
    assert.throws(() => rng.nextInt(1.5, 5), RangeError);
    assert.throws(() => rng.nextInt(1, 5.5), RangeError);
  });

  it("nextRange returns a float in [min, max)", () => {
    const rng = createSeededRandom("range");
    for (let i = 0; i < 1000; i++) {
      const value = rng.nextRange(-2.5, 7.5);
      assert.ok(value >= -2.5 && value < 7.5, `out of range: ${value}`);
    }
    assert.throws(() => rng.nextRange(5, 5), RangeError);
    assert.throws(() => rng.nextRange(6, 5), RangeError);
  });

  it("pick returns an element of the array and is deterministic per seed", () => {
    const items = ["a", "b", "c", "d", "e"];
    const a = createSeededRandom("pick-seed");
    const b = createSeededRandom("pick-seed");
    for (let i = 0; i < 20; i++) {
      const pickedA = a.pick(items);
      const pickedB = b.pick(items);
      assert.equal(pickedA, pickedB);
      assert.ok(items.includes(pickedA));
    }
  });

  it("pick throws on an empty array", () => {
    const rng = createSeededRandom(1);
    assert.throws(() => rng.pick([]), RangeError);
  });
});
