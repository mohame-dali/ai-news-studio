/**
 * AI News Studio — Tests du client Openverse extrait
 * (`server/lib/openverseClient.ts`, Milestone 2 Part B, item 3c).
 *
 * Couvre le seam testable sans réseau : `parseOpenverseRetryAfterMs`,
 * cycle de vie du cooldown (activation, lecture, réinitialisation) et
 * statistiques de concurrence. Le comportement réseau (429, cache,
 * déduplication) reste couvert par
 * `src/lib/openverseRetryAfter.test.ts` via `searchOpenverseServer`.
 *
 * Exécution : `npx tsx --test server/lib/openverseClient.test.ts`
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import {
  OPENVERSE_COOLDOWN_MS,
  OPENVERSE_MAX_RETRY_AFTER_MS,
  activateOpenverseCooldown,
  getOpenverseConcurrencyStats,
  getOpenverseCooldownRemainingSec,
  isOpenverseCooldownActive,
  openverseInFlightRequests,
  parseOpenverseRetryAfterMs,
  resetOpenverseClientForTesting,
  resetOpenverseCooldownForTesting,
} from './openverseClient.ts';

describe('openverseClient — parseOpenverseRetryAfterMs', () => {
  it('parse un délai en secondes', () => {
    assert.equal(parseOpenverseRetryAfterMs('120'), 120_000);
    assert.equal(parseOpenverseRetryAfterMs('84208'), 84_208_000);
    assert.equal(parseOpenverseRetryAfterMs('  45  '), 45_000);
    assert.equal(parseOpenverseRetryAfterMs('0'), 0);
    assert.equal(parseOpenverseRetryAfterMs('1.5'), 1_500);
  });

  it('parse une date HTTP future, rejette une date passée', () => {
    const nowMs = 1_800_000_000_000;
    const future = new Date(nowMs + 5_000).toUTCString();
    const parsed = parseOpenverseRetryAfterMs(future, nowMs);
    assert.ok(parsed !== null && parsed >= 4_000 && parsed <= 5_000);
    const past = new Date(nowMs - 1_000).toUTCString();
    assert.equal(parseOpenverseRetryAfterMs(past, nowMs), null);
  });

  it("retourne null si l'en-tête est absent ou invalide", () => {
    assert.equal(parseOpenverseRetryAfterMs(null), null);
    assert.equal(parseOpenverseRetryAfterMs(undefined), null);
    assert.equal(parseOpenverseRetryAfterMs(''), null);
    assert.equal(parseOpenverseRetryAfterMs('   '), null);
    assert.equal(parseOpenverseRetryAfterMs('abc'), null);
    assert.equal(parseOpenverseRetryAfterMs('-5'), null);
    assert.equal(parseOpenverseRetryAfterMs('12abc'), null);
  });

  it('plafonne à 24 h (OPENVERSE_MAX_RETRY_AFTER_MS)', () => {
    assert.equal(OPENVERSE_MAX_RETRY_AFTER_MS, 24 * 60 * 60 * 1000);
    assert.equal(parseOpenverseRetryAfterMs('999999999'), OPENVERSE_MAX_RETRY_AFTER_MS);
    const nowMs = 1_800_000_000_000;
    const farFuture = new Date(nowMs + 30 * 24 * 60 * 60 * 1000).toUTCString();
    assert.equal(parseOpenverseRetryAfterMs(farFuture, nowMs), OPENVERSE_MAX_RETRY_AFTER_MS);
  });
});

describe('openverseClient — cooldown', () => {
  beforeEach(() => {
    resetOpenverseClientForTesting();
  });
  afterEach(() => {
    resetOpenverseClientForTesting();
  });

  it('inactif au départ, actif après activation, puis réinitialisé', () => {
    assert.equal(isOpenverseCooldownActive(), false);
    assert.equal(getOpenverseCooldownRemainingSec(), 0);
    activateOpenverseCooldown('test', 2_000);
    assert.equal(isOpenverseCooldownActive(), true);
    const remaining = getOpenverseCooldownRemainingSec();
    assert.ok(remaining >= 1 && remaining <= 2, `remaining=${remaining}`);
    resetOpenverseCooldownForTesting();
    assert.equal(isOpenverseCooldownActive(), false);
    assert.equal(getOpenverseCooldownRemainingSec(), 0);
  });

  it("ne raccourcit jamais un cooldown déjà actif", () => {
    activateOpenverseCooldown('premier', 5_000);
    activateOpenverseCooldown('second', 1_000);
    const remaining = getOpenverseCooldownRemainingSec();
    assert.ok(remaining >= 4 && remaining <= 5, `remaining=${remaining}`);
  });

  it('retombe sur 60 s sans durée explicite', () => {
    activateOpenverseCooldown('sans durée');
    const remaining = getOpenverseCooldownRemainingSec();
    assert.ok(
      remaining > OPENVERSE_COOLDOWN_MS / 1000 - 5 && remaining <= 60,
      `remaining=${remaining}`,
    );
  });
});

describe('openverseClient — état et concurrence', () => {
  beforeEach(() => {
    resetOpenverseClientForTesting();
  });
  afterEach(() => {
    resetOpenverseClientForTesting();
  });

  it('statistiques initiales à zéro', () => {
    assert.deepEqual(getOpenverseConcurrencyStats(), {
      active: 0,
      queued: 0,
      inFlightKeys: 0,
    });
  });

  it('resetOpenverseClientForTesting vide les requêtes en vol', () => {
    openverseInFlightRequests.set(
      'clef-test',
      Promise.resolve({ ok: true, items: [] }),
    );
    assert.equal(getOpenverseConcurrencyStats().inFlightKeys, 1);
    activateOpenverseCooldown('test', 60_000);
    assert.equal(isOpenverseCooldownActive(), true);
    resetOpenverseClientForTesting();
    assert.equal(openverseInFlightRequests.size, 0);
    assert.equal(isOpenverseCooldownActive(), false);
    assert.deepEqual(getOpenverseConcurrencyStats(), {
      active: 0,
      queued: 0,
      inFlightKeys: 0,
    });
  });
});
