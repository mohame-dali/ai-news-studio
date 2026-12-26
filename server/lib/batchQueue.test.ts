/**
 * AI News Studio — Tests de la file de lots reprise après crash
 * (`server/lib/batchQueue.ts`, Milestone 2 Part C, item 1d).
 *
 * Couvre : round-trip de persistance, sémantique de reprise après crash
 * (`running` ⇒ `queued`, `done` jamais renvoyé, `failed` retenté seulement
 * si `attempts < maxAttempts`), atomicité écriture-temp-puis-renommage,
 * listage, purge et suppression. Aucun réseau, aucun FFmpeg : chaque test
 * utilise son propre dossier temporaire.
 *
 * Exécution : `npx tsx --test server/lib/batchQueue.test.ts`
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import {
  BATCH_QUEUE_DEFAULT_DIRNAME,
  createJob,
  deleteJob,
  formatBatchItemId,
  listJobs,
  loadJob,
  pruneJobs,
  resolveBatchQueueDir,
  resumeJob,
  updateItemStatus,
  updateJobStatus,
  type BatchJobContext,
} from './batchQueue.ts';

let TEST_ROOT = '';

before(async () => {
  TEST_ROOT = await fs.mkdtemp(path.join(os.tmpdir(), 'ainews-batchqueue-test-'));
});

after(async () => {
  await fs.rm(TEST_ROOT, { recursive: true, force: true });
});

function dirFor(name: string): string {
  return path.join(TEST_ROOT, name);
}

function testContext(workDir: string, totalItems = 3): BatchJobContext {
  return {
    workDir,
    totalItems,
    isDraft: false,
    expectedTotalDurationSec: 65,
  };
}

/** Crée un faux fichier de segment et retourne son chemin absolu. */
async function writeFakeSegment(dir: string, index: number): Promise<string> {
  const segmentPath = path.join(dir, `segment-${String(index).padStart(4, '0')}.mp4`);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(segmentPath, `faux-segment-${index}`, 'utf8');
  return segmentPath;
}

describe('batchQueue — resolveBatchQueueDir', () => {
  it('utilise baseDir quand il est fourni', () => {
    const dir = resolveBatchQueueDir({ baseDir: '/tmp/ailleurs' });
    assert.equal(dir, path.resolve('/tmp/ailleurs'));
  });

  it('utilise BATCH_QUEUE_DIR quand baseDir est absent', () => {
    const previous = process.env.BATCH_QUEUE_DIR;
    process.env.BATCH_QUEUE_DIR = '/tmp/par-env';
    try {
      assert.equal(resolveBatchQueueDir(), path.resolve('/tmp/par-env'));
    } finally {
      if (previous === undefined) delete process.env.BATCH_QUEUE_DIR;
      else process.env.BATCH_QUEUE_DIR = previous;
    }
  });

  it('retombe sur data/batch-queue sous le répertoire courant par défaut', () => {
    const previous = process.env.BATCH_QUEUE_DIR;
    delete process.env.BATCH_QUEUE_DIR;
    try {
      assert.equal(
        resolveBatchQueueDir(),
        path.resolve(process.cwd(), 'data', BATCH_QUEUE_DEFAULT_DIRNAME)
      );
    } finally {
      if (previous !== undefined) process.env.BATCH_QUEUE_DIR = previous;
    }
  });
});

describe('batchQueue — createJob / loadJob', () => {
  it('crée un lot persistant puis le recharge à l’identique (round-trip)', async () => {
    const baseDir = dirFor('round-trip');
    const created = await createJob({
      jobId: 'lot-round-trip',
      totalItems: 3,
      context: testContext(path.join(baseDir, 'work')),
      baseDir,
      nowMs: 1_000,
    });

    assert.equal(created.status, 'queued');
    assert.deepEqual(
      created.items.map((item) => item.itemId),
      ['segment-0000', 'segment-0001', 'segment-0002']
    );
    assert.ok(created.items.every((item) => item.status === 'queued' && item.attempts === 0));

    // Le fichier brut contient exactement l'état créé (round-trip à l'octet près).
    const raw = await fs.readFile(
      path.join(baseDir, 'lot-round-trip.json'),
      'utf8'
    );
    assert.deepEqual(JSON.parse(raw), JSON.parse(JSON.stringify(created)));

    const reloaded = await loadJob('lot-round-trip', { baseDir });
    assert.deepEqual(reloaded, created);
  });

  it('refuse de créer deux fois le même lot', async () => {
    const baseDir = dirFor('double-creation');
    await createJob({
      jobId: 'lot-double',
      totalItems: 1,
      context: testContext(path.join(baseDir, 'work'), 1),
      baseDir,
    });
    await assert.rejects(
      () =>
        createJob({
          jobId: 'lot-double',
          totalItems: 1,
          context: testContext(path.join(baseDir, 'work'), 1),
          baseDir,
        }),
      /déjà existant/
    );
  });

  it('retourne null pour un lot introuvable', async () => {
    const reloaded = await loadJob('lot-absent', { baseDir: dirFor('absent') });
    assert.equal(reloaded, null);
  });

  it('rejette un jobId avec traversée de chemin', async () => {
    await assert.rejects(
      () =>
        createJob({
          jobId: '../echappement',
          totalItems: 1,
          context: testContext('/tmp/work', 1),
          baseDir: dirFor('traversee'),
        }),
      /invalide/
    );
    await assert.rejects(loadJob('../echappement', { baseDir: dirFor('traversee') }), /invalide/);
  });
});

describe('batchQueue — updateItemStatus', () => {
  it('running incrémente attempts, done conserve le résultat, failed conserve lastError', async () => {
    const baseDir = dirFor('statuts-elements');
    const workDir = path.join(baseDir, 'work');
    const segmentPath = await writeFakeSegment(workDir, 0);
    await createJob({
      jobId: 'lot-statuts',
      totalItems: 2,
      context: testContext(workDir, 2),
      baseDir,
      nowMs: 1_000,
    });

    const running = await updateItemStatus('lot-statuts', formatBatchItemId(0), 'running', {
      baseDir,
      nowMs: 1_100,
    });
    assert.equal(running.items[0].status, 'running');
    assert.equal(running.items[0].attempts, 1);

    const failed = await updateItemStatus('lot-statuts', formatBatchItemId(1), 'failed', {
      lastError: 'Échec de la conversion du lot vidéo sur le serveur.',
      baseDir,
      nowMs: 1_200,
    });
    assert.equal(failed.items[1].status, 'failed');
    assert.equal(
      failed.items[1].lastError,
      'Échec de la conversion du lot vidéo sur le serveur.'
    );

    const done = await updateItemStatus('lot-statuts', formatBatchItemId(0), 'done', {
      result: { durationSec: 12.5, segmentPath },
      baseDir,
      nowMs: 1_300,
    });
    assert.equal(done.items[0].status, 'done');
    assert.equal(done.items[0].result?.durationSec, 12.5);
    assert.equal(done.items[0].result?.segmentPath, segmentPath);
    assert.equal(done.items[0].lastError, undefined);
    assert.equal(done.updatedAt, 1_300);
  });

  it('lève une erreur pour un élément inconnu', async () => {
    const baseDir = dirFor('element-inconnu');
    await createJob({
      jobId: 'lot-inconnu',
      totalItems: 1,
      context: testContext(path.join(baseDir, 'work'), 1),
      baseDir,
    });
    await assert.rejects(
      () => updateItemStatus('lot-inconnu', 'segment-9999', 'done', { baseDir }),
      /introuvable/
    );
  });
});

describe('batchQueue — updateJobStatus', () => {
  it('marque le lot done puis failed avec lastError', async () => {
    const baseDir = dirFor('statut-lot');
    await createJob({
      jobId: 'lot-statut',
      totalItems: 1,
      context: testContext(path.join(baseDir, 'work'), 1),
      baseDir,
      nowMs: 1_000,
    });
    const done = await updateJobStatus('lot-statut', 'done', { baseDir, nowMs: 2_000 });
    assert.equal(done.status, 'done');
    assert.equal(done.updatedAt, 2_000);
    const failed = await updateJobStatus('lot-statut', 'failed', {
      lastError: 'Session expirée.',
      baseDir,
      nowMs: 3_000,
    });
    assert.equal(failed.status, 'failed');
    assert.equal(failed.lastError, 'Session expirée.');
  });
});

describe('batchQueue — resumeJob (reprise après crash)', () => {
  it('running ⇒ queued, done inchangé, failed avec tentatives ⇒ queued, et persiste', async () => {
    const baseDir = dirFor('reprise-crash');
    const workDir = path.join(baseDir, 'work');
    const segmentPath = await writeFakeSegment(workDir, 0);
    await createJob({
      jobId: 'lot-crash',
      totalItems: 4,
      context: testContext(workDir, 4),
      baseDir,
      nowMs: 1_000,
    });
    // Élément 0 : terminé (fichier présent sur disque).
    await updateItemStatus('lot-crash', formatBatchItemId(0), 'running', { baseDir });
    await updateItemStatus('lot-crash', formatBatchItemId(0), 'done', {
      result: { durationSec: 10, segmentPath },
      baseDir,
    });
    // Élément 1 : en cours au moment du crash.
    await updateItemStatus('lot-crash', formatBatchItemId(1), 'running', { baseDir });
    // Élément 2 : échoué une fois (tentatives restantes).
    await updateItemStatus('lot-crash', formatBatchItemId(2), 'running', { baseDir });
    await updateItemStatus('lot-crash', formatBatchItemId(2), 'failed', {
      lastError: 'Délai dépassé lors de l’encodage FFmpeg.',
      baseDir,
    });
    // Élément 3 : jamais démarré.
    await updateJobStatus('lot-crash', 'running', { baseDir });

    const resumed = await resumeJob('lot-crash', { baseDir, nowMs: 2_000 });
    assert.equal(resumed.resumable, true);
    assert.equal(resumed.reason, undefined);
    assert.deepEqual(
      resumed.unfinishedItems.map((item) => item.itemId),
      ['segment-0001', 'segment-0002', 'segment-0003']
    );
    assert.equal(resumed.job?.status, 'running');

    // La remise à zéro est persistée : un rechargement voit les mêmes états.
    const reloaded = await loadJob('lot-crash', { baseDir });
    assert.equal(reloaded?.items[0].status, 'done');
    assert.equal(reloaded?.items[0].attempts, 1);
    assert.equal(reloaded?.items[1].status, 'queued');
    assert.equal(reloaded?.items[1].attempts, 1);
    assert.equal(reloaded?.items[2].status, 'queued');
    assert.equal(reloaded?.items[2].attempts, 1);
    assert.equal(
      reloaded?.items[2].lastError,
      'Délai dépassé lors de l’encodage FFmpeg.'
    );
    assert.equal(reloaded?.items[3].status, 'queued');
  });

  it('failed épuisé ⇒ reste failed et lot non reprenable', async () => {
    const baseDir = dirFor('tentatives-epuisees');
    await createJob({
      jobId: 'lot-epuise',
      totalItems: 2,
      context: testContext(path.join(baseDir, 'work'), 2),
      maxAttempts: 2,
      baseDir,
      nowMs: 1_000,
    });
    await updateItemStatus('lot-epuise', formatBatchItemId(0), 'running', { baseDir });
    await updateItemStatus('lot-epuise', formatBatchItemId(0), 'failed', {
      lastError: 'Échec 1.',
      baseDir,
    });
    await updateItemStatus('lot-epuise', formatBatchItemId(0), 'running', { baseDir });
    await updateItemStatus('lot-epuise', formatBatchItemId(0), 'failed', {
      lastError: 'Échec 2.',
      baseDir,
    });
    await updateJobStatus('lot-epuise', 'running', { baseDir });

    const resumed = await resumeJob('lot-epuise', { baseDir });
    assert.equal(resumed.resumable, false);
    assert.equal(resumed.reason, 'tentatives-epuisees');
    const reloaded = await loadJob('lot-epuise', { baseDir });
    assert.equal(reloaded?.items[0].status, 'failed');
    assert.equal(reloaded?.items[0].attempts, 2);
  });

  it('lot terminé ⇒ non reprenable', async () => {
    const baseDir = dirFor('lot-termine');
    await createJob({
      jobId: 'lot-fini',
      totalItems: 1,
      context: testContext(path.join(baseDir, 'work'), 1),
      baseDir,
    });
    await updateJobStatus('lot-fini', 'done', { baseDir });
    const resumed = await resumeJob('lot-fini', { baseDir });
    assert.equal(resumed.resumable, false);
    assert.equal(resumed.reason, 'termine');
    assert.deepEqual(resumed.unfinishedItems, []);
  });

  it('lot introuvable ⇒ non reprenable', async () => {
    const resumed = await resumeJob('lot-inexistant', { baseDir: dirFor('reprise-absente') });
    assert.equal(resumed.resumable, false);
    assert.equal(resumed.reason, 'introuvable');
    assert.equal(resumed.job, null);
  });

  it('fichier de segment manquant ⇒ non reprenable (done jamais renvoyé)', async () => {
    const baseDir = dirFor('segment-manquant');
    const workDir = path.join(baseDir, 'work');
    const segmentPath = await writeFakeSegment(workDir, 0);
    await createJob({
      jobId: 'lot-manquant',
      totalItems: 2,
      context: testContext(workDir, 2),
      baseDir,
    });
    await updateItemStatus('lot-manquant', formatBatchItemId(0), 'running', { baseDir });
    await updateItemStatus('lot-manquant', formatBatchItemId(0), 'done', {
      result: { durationSec: 10, segmentPath },
      baseDir,
    });
    await updateJobStatus('lot-manquant', 'running', { baseDir });

    // La purge de %TEMP% fait disparaître le MP4 terminé.
    await fs.rm(segmentPath, { force: true });

    const resumed = await resumeJob('lot-manquant', { baseDir });
    assert.equal(resumed.resumable, false);
    assert.equal(resumed.reason, 'fichier-segment-manquant');
    const reloaded = await loadJob('lot-manquant', { baseDir });
    assert.equal(reloaded?.items[0].status, 'done');
  });
});

describe('batchQueue — atomicité (temp-puis-renommage)', () => {
  it('aucun fichier temporaire ne subsiste après écriture', async () => {
    const baseDir = dirFor('atomicite-propre');
    await createJob({
      jobId: 'lot-atomique',
      totalItems: 2,
      context: testContext(path.join(baseDir, 'work'), 2),
      baseDir,
    });
    await updateItemStatus('lot-atomique', formatBatchItemId(0), 'running', { baseDir });
    await updateJobStatus('lot-atomique', 'done', { baseDir });
    const entries = await fs.readdir(baseDir);
    assert.deepEqual(entries, ['lot-atomique.json']);
  });

  it('un fichier temporaire abandonné n’écrase pas le dernier bon fichier', async () => {
    const baseDir = dirFor('atomicite-crash');
    const created = await createJob({
      jobId: 'lot-crash-ecriture',
      totalItems: 1,
      context: testContext(path.join(baseDir, 'work'), 1),
      baseDir,
      nowMs: 1_000,
    });
    // Crash simulé en pleine écriture : un .tmp- orphelin et corrompu.
    await fs.mkdir(baseDir, { recursive: true });
    await fs.writeFile(
      path.join(baseDir, '.lot-crash-ecriture.json.tmp-99999-deadbeef'),
      '{"jobId": "lot-crash-ecriture", "corrompu": true',
      'utf8'
    );
    const reloaded = await loadJob('lot-crash-ecriture', { baseDir });
    assert.deepEqual(reloaded, created);
    const listed = await listJobs({ baseDir });
    assert.deepEqual(
      listed.map((job) => job.jobId),
      ['lot-crash-ecriture']
    );
  });
});

describe('batchQueue — listJobs / pruneJobs / deleteJob', () => {
  it('listJobs trie par createdAt et ignore les fichiers corrompus', async () => {
    const baseDir = dirFor('listage');
    await fs.mkdir(baseDir, { recursive: true });
    await fs.writeFile(path.join(baseDir, 'corrompu.json'), '{ pas du json', 'utf8');
    await createJob({
      jobId: 'lot-b',
      totalItems: 1,
      context: testContext(path.join(baseDir, 'w'), 1),
      baseDir,
      nowMs: 2_000,
    });
    await createJob({
      jobId: 'lot-a',
      totalItems: 1,
      context: testContext(path.join(baseDir, 'w'), 1),
      baseDir,
      nowMs: 1_000,
    });
    const listed = await listJobs({ baseDir });
    assert.deepEqual(
      listed.map((job) => job.jobId),
      ['lot-a', 'lot-b']
    );
  });

  it('pruneJobs supprime les lots terminés anciens et conserve les autres', async () => {
    const baseDir = dirFor('purge');
    await createJob({
      jobId: 'lot-ancien',
      totalItems: 1,
      context: testContext(path.join(baseDir, 'w'), 1),
      baseDir,
      nowMs: 1_000,
    });
    await updateJobStatus('lot-ancien', 'done', { baseDir, nowMs: 1_000 });
    await createJob({
      jobId: 'lot-recent',
      totalItems: 1,
      context: testContext(path.join(baseDir, 'w'), 1),
      baseDir,
      nowMs: 9_000,
    });
    await updateJobStatus('lot-recent', 'done', { baseDir, nowMs: 9_000 });
    await createJob({
      jobId: 'lot-actif',
      totalItems: 1,
      context: testContext(path.join(baseDir, 'w'), 1),
      baseDir,
      nowMs: 1_000,
    });
    await updateJobStatus('lot-actif', 'running', { baseDir, nowMs: 1_000 });

    const pruned = await pruneJobs({ baseDir, nowMs: 10_000, maxAgeMs: 5_000 });
    assert.deepEqual(pruned.removed, ['lot-ancien']);
    assert.equal(pruned.kept, 2);
    assert.equal(await loadJob('lot-ancien', { baseDir }), null);
    assert.notEqual(await loadJob('lot-recent', { baseDir }), null);
    assert.notEqual(await loadJob('lot-actif', { baseDir }), null);
  });

  it('deleteJob supprime le fichier et retourne false ensuite', async () => {
    const baseDir = dirFor('suppression');
    await createJob({
      jobId: 'lot-supprime',
      totalItems: 1,
      context: testContext(path.join(baseDir, 'w'), 1),
      baseDir,
    });
    assert.equal(await deleteJob('lot-supprime', { baseDir }), true);
    assert.equal(await loadJob('lot-supprime', { baseDir }), null);
    assert.equal(await deleteJob('lot-supprime', { baseDir }), false);
  });

  it('listJobs retourne une liste vide quand le dossier est absent', async () => {
    const listed = await listJobs({ baseDir: dirFor('dossier-absent') });
    assert.deepEqual(listed, []);
  });
});
