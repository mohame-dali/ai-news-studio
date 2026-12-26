/**
 * AI News Studio — Tests du cache de segments adressable par le contenu
 * (`server/lib/segmentCache.ts`, Milestone 2 Part C, item 1b).
 *
 * Couvre : déterminisme et sensibilité des clés SHA-256 (segment + lot),
 * cycle hit/miss, invalidation, éviction LRU, persistance disque de
 * l'index et réinitialisation de test. Aucun accès réseau, aucun FFmpeg.
 *
 * Exécution : `npx tsx --test server/lib/segmentCache.test.ts`
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import {
  SEGMENT_CACHE_KEY_PREFIX,
  SegmentCache,
  buildBatchCacheKey,
  buildSegmentCacheKey,
  configureSegmentCache,
  getCachedSegment,
  getSegmentCacheStats,
  hashFileSha256,
  hashFilesSha256,
  invalidateCachedSegmentByKey,
  invalidateCachedSegmentsById,
  resetSegmentCacheForTesting,
  setCachedSegment,
  type SegmentCacheInput,
} from './segmentCache.ts';

const BASE_INPUT: SegmentCacheInput = {
  segmentId: 'story-1:seg-0',
  script: 'Bonjour, voici les titres du jour.',
  sources: [
    { name: 'AFP', url: 'https://example.invalid/depeche' },
    { name: 'France Info', url: 'https://example.invalid/article' },
  ],
  media: { id: 'media-42', url: 'https://example.invalid/image.jpg', license: 'CC BY' },
  voice: 'fr-FR-DeniseNeural',
  preset: 'vox_classic',
  renderParams: { fps: 30, width: 1080, height: 1920, frameFormat: 'jpeg' },
};

function variant(patch: Partial<SegmentCacheInput>): SegmentCacheInput {
  return { ...BASE_INPUT, ...patch };
}

describe('buildSegmentCacheKey', () => {
  it('est déterministe : mêmes entrées ⇒ même clé', () => {
    assert.equal(buildSegmentCacheKey(BASE_INPUT), buildSegmentCacheKey(BASE_INPUT));
    assert.equal(
      buildSegmentCacheKey(BASE_INPUT),
      buildSegmentCacheKey(JSON.parse(JSON.stringify(BASE_INPUT)) as SegmentCacheInput)
    );
  });

  it('retourne une clé `sha256:` de 64 caractères hexadécimaux', () => {
    const key = buildSegmentCacheKey(BASE_INPUT);
    assert.ok(key.startsWith(SEGMENT_CACHE_KEY_PREFIX), key);
    assert.match(key.slice(SEGMENT_CACHE_KEY_PREFIX.length), /^[0-9a-f]{64}$/);
  });

  it('ignore l’ordre des clés des objets imbriqués', () => {
    const reordered: SegmentCacheInput = {
      ...BASE_INPUT,
      renderParams: { frameFormat: 'jpeg', height: 1920, width: 1080, fps: 30 },
      media: { license: 'CC BY', url: 'https://example.invalid/image.jpg', id: 'media-42' },
    };
    assert.equal(buildSegmentCacheKey(BASE_INPUT), buildSegmentCacheKey(reordered));
  });

  it('change de clé pour chaque entrée modifiée', () => {
    const baseKey = buildSegmentCacheKey(BASE_INPUT);
    const changed: Array<[string, SegmentCacheInput]> = [
      ['script', variant({ script: 'Bonjour, voici les titres du soir.' })],
      ['sources', variant({ sources: [{ name: 'AFP', url: 'https://example.invalid/autre' }] })],
      ['media', variant({ media: { id: 'media-43', url: 'https://example.invalid/image.jpg', license: 'CC BY' } })],
      ['voice', variant({ voice: 'fr-FR-HenriNeural' })],
      ['preset', variant({ preset: 'vox_modern' })],
      ['renderParams', variant({ renderParams: { fps: 25, width: 1080, height: 1920, frameFormat: 'jpeg' } })],
      ['segmentId', variant({ segmentId: 'story-1:seg-1' })],
    ];
    for (const [name, input] of changed) {
      assert.notEqual(buildSegmentCacheKey(input), baseKey, `clé inchangée pour ${name}`);
    }
  });

  it('ne change pas de clé pour des espaces en début/fin de script, voix ou preset', () => {
    assert.equal(
      buildSegmentCacheKey(BASE_INPUT),
      buildSegmentCacheKey(
        variant({
          script: '  Bonjour, voici les titres du jour.  ',
          voice: '  fr-FR-DeniseNeural  ',
          preset: ' vox_classic ',
        })
      )
    );
  });

  it('distingue un média absent d’un média présent', () => {
    const withoutMedia = variant({ media: undefined });
    assert.notEqual(buildSegmentCacheKey(withoutMedia), buildSegmentCacheKey(BASE_INPUT));
  });
});

describe('buildBatchCacheKey', () => {
  const baseBatch = {
    batchId: 'lot-1:0',
    approvalFingerprint: 'a'.repeat(64),
    mediaRightsFingerprint: 'b'.repeat(64),
    aiReviewFingerprint: 'c'.repeat(64),
    fps: 30,
    width: 1080,
    height: 1920,
    frameCount: 100,
    expectedDuration: 3.333,
    frameFormat: 'jpeg' as const,
    audioSha256: 'd'.repeat(64),
    framesSha256: 'e'.repeat(64),
  };

  it('est déterministe et indépendant de batchId', () => {
    assert.equal(buildBatchCacheKey(baseBatch), buildBatchCacheKey(baseBatch));
    assert.equal(
      buildBatchCacheKey(baseBatch),
      buildBatchCacheKey({ ...baseBatch, batchId: 'lot-2:0' })
    );
  });

  it('change de clé si une empreinte ou un paramètre de rendu change', () => {
    const baseKey = buildBatchCacheKey(baseBatch);
    assert.notEqual(
      buildBatchCacheKey({ ...baseBatch, approvalFingerprint: 'f'.repeat(64) }),
      baseKey
    );
    assert.notEqual(buildBatchCacheKey({ ...baseBatch, fps: 25 }), baseKey);
    assert.notEqual(buildBatchCacheKey({ ...baseBatch, audioSha256: 'f'.repeat(64) }), baseKey);
    assert.notEqual(buildBatchCacheKey({ ...baseBatch, framesSha256: 'f'.repeat(64) }), baseKey);
    assert.notEqual(buildBatchCacheKey({ ...baseBatch, isDraft: true }), baseKey);
  });
});

describe('SegmentCache — hit / miss / invalidation', () => {
  beforeEach(() => {
    resetSegmentCacheForTesting();
  });
  afterEach(() => {
    resetSegmentCacheForTesting();
  });

  it('miss sur une clé inconnue, hit après set', () => {
    const key = buildSegmentCacheKey(BASE_INPUT);
    assert.equal(getCachedSegment(key), undefined);
    assert.deepEqual(getSegmentCacheStats(), {
      entries: 0,
      hits: 0,
      misses: 1,
      sets: 0,
      evictions: 0,
      invalidations: 0,
    });
    const entry = setCachedSegment({
      key,
      segmentId: BASE_INPUT.segmentId,
      outputPath: '/tmp/faux-segment.mp4',
      bytes: 12345,
      durationSec: 3.333,
    });
    assert.equal(entry.hits, 0);
    assert.equal(entry.durationSec, 3.333);
    const found = getCachedSegment(key);
    assert.ok(found);
    assert.equal(found.outputPath, '/tmp/faux-segment.mp4');
    assert.equal(found.hits, 1);
    assert.equal(getSegmentCacheStats().hits, 1);
    assert.equal(getSegmentCacheStats().entries, 1);
  });

  it('un changement d’entrée ⇒ miss (la clé change)', () => {
    const keyV1 = buildSegmentCacheKey(BASE_INPUT);
    setCachedSegment({
      key: keyV1,
      segmentId: BASE_INPUT.segmentId,
      outputPath: '/tmp/faux-segment.mp4',
      bytes: 100,
    });
    const keyV2 = buildSegmentCacheKey(variant({ script: 'Texte modifié.' }));
    assert.notEqual(keyV1, keyV2);
    assert.equal(getCachedSegment(keyV2), undefined);
    assert.equal(getSegmentCacheStats().misses, 1);
  });

  it('invalidation par clé puis par segment', () => {
    const key = buildSegmentCacheKey(BASE_INPUT);
    setCachedSegment({
      key,
      segmentId: BASE_INPUT.segmentId,
      outputPath: '/tmp/faux-segment.mp4',
      bytes: 100,
    });
    assert.equal(invalidateCachedSegmentByKey(key), true);
    assert.equal(getCachedSegment(key), undefined);
    assert.equal(invalidateCachedSegmentByKey(key), false);
    const key2 = buildSegmentCacheKey(variant({ preset: 'vox_modern' }));
    setCachedSegment({
      key: key2,
      segmentId: BASE_INPUT.segmentId,
      outputPath: '/tmp/faux-segment-2.mp4',
      bytes: 200,
    });
    assert.equal(invalidateCachedSegmentsById(BASE_INPUT.segmentId), 1);
    assert.equal(getCachedSegment(key2), undefined);
    assert.equal(invalidateCachedSegmentsById('segment-inexistant'), 0);
  });

  it('resetSegmentCacheForTesting remet les statistiques à zéro', () => {
    const key = buildSegmentCacheKey(BASE_INPUT);
    setCachedSegment({
      key,
      segmentId: BASE_INPUT.segmentId,
      outputPath: '/tmp/faux-segment.mp4',
      bytes: 100,
    });
    getCachedSegment(key);
    resetSegmentCacheForTesting();
    assert.deepEqual(getSegmentCacheStats(), {
      entries: 0,
      hits: 0,
      misses: 0,
      sets: 0,
      evictions: 0,
      invalidations: 0,
    });
  });

  it('rejette une entrée incomplète ou une taille invalide', () => {
    const key = buildSegmentCacheKey(BASE_INPUT);
    assert.throws(
      () => setCachedSegment({ key, segmentId: '', outputPath: '/tmp/x.mp4', bytes: 10 }),
      /incomplète/
    );
    assert.throws(
      () =>
        setCachedSegment({
          key,
          segmentId: BASE_INPUT.segmentId,
          outputPath: '/tmp/x.mp4',
          bytes: -1,
        }),
      /invalide/
    );
  });
});

describe('SegmentCache — éviction LRU et persistance disque', () => {
  it('évince la plus ancienne entrée au-delà de maxEntries', () => {
    const cache = new SegmentCache({ maxEntries: 2, clock: () => 1_000 });
    const k1 = buildSegmentCacheKey(variant({ segmentId: 's1' }));
    const k2 = buildSegmentCacheKey(variant({ segmentId: 's2' }));
    const k3 = buildSegmentCacheKey(variant({ segmentId: 's3' }));
    cache.set({ key: k1, segmentId: 's1', outputPath: '/tmp/s1.mp4', bytes: 10 });
    cache.set({ key: k2, segmentId: 's2', outputPath: '/tmp/s2.mp4', bytes: 10 });
    cache.set({ key: k3, segmentId: 's3', outputPath: '/tmp/s3.mp4', bytes: 10 });
    assert.equal(cache.size, 2);
    assert.equal(cache.has(k1), false);
    assert.equal(cache.has(k2), true);
    assert.equal(cache.has(k3), true);
    assert.equal(cache.stats().evictions, 1);
  });

  it('recharge l’index disque et élimine les fichiers disparus', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-segment-test-'));
    const kept = path.join(dir, 'conserve.mp4');
    const gone = path.join(dir, 'disparu.mp4');
    fs.writeFileSync(kept, Buffer.from('mp4-factice'));
    fs.writeFileSync(gone, Buffer.from('mp4-factice'));
    const first = new SegmentCache({ persistDir: dir, clock: () => 2_000 });
    first.set({
      key: 'clef-conservee',
      segmentId: 's-keep',
      outputPath: kept,
      bytes: 11,
    });
    first.set({ key: 'clef-disparue', segmentId: 's-gone', outputPath: gone, bytes: 11 });
    assert.ok(fs.existsSync(path.join(dir, 'index.json')));
    fs.rmSync(gone);
    const second = new SegmentCache({ persistDir: dir, clock: () => 3_000 });
    assert.equal(second.size, 1);
    assert.equal(second.has('clef-conservee'), true);
    assert.equal(second.has('clef-disparue'), false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('configureSegmentCache remplace l’instance partagée', () => {
    configureSegmentCache({ maxEntries: 3 });
    const key = buildSegmentCacheKey(BASE_INPUT);
    setCachedSegment({
      key,
      segmentId: BASE_INPUT.segmentId,
      outputPath: '/tmp/faux-segment.mp4',
      bytes: 10,
    });
    assert.equal(getSegmentCacheStats().entries, 1);
    resetSegmentCacheForTesting();
    configureSegmentCache({});
  });
});

describe('hashFileSha256 / hashFilesSha256', () => {
  it('hache un fichier avec le vecteur connu de SHA-256', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-hash-test-'));
    const file = path.join(dir, 'abc.txt');
    fs.writeFileSync(file, 'abc');
    // SHA-256("abc") — vecteur de test FIPS 180-4.
    assert.equal(
      await hashFileSha256(file),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
    assert.equal(await hashFilesSha256([file]), await hashFileSha256(file));
    const other = path.join(dir, 'def.txt');
    fs.writeFileSync(other, 'def');
    assert.notEqual(await hashFilesSha256([file, other]), await hashFilesSha256([other, file]));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
