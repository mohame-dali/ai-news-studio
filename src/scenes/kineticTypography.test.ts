/**
 * AI News Studio — Tests de `wrapCanvasLines` (`src/scenes/kineticTypography.ts`).
 *
 * Prérequis Milestone 2 Part C (item 2d) : la découpe canvas se fait sur
 * U+0020 uniquement, pour que les joints français U+202F/U+00A0 survivent
 * au retour à la ligne. Le contexte 2D est simulé (10 px par caractère).
 *
 * Exécution : `npx tsx --test src/scenes/kineticTypography.test.ts`
 * (hors `npm test`, qui ne couvre que `src/lib/*.test.ts`).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { wrapCanvasLines } from './kineticTypography';

const N = '\u202F';
const NB = '\u00A0';

function fakeCtx(): CanvasRenderingContext2D {
  return {
    measureText: (text: string) => ({ width: text.length * 10 }),
  } as unknown as CanvasRenderingContext2D;
}

describe('wrapCanvasLines — joints français', () => {
  it('ne coupe jamais un joint U+202F devant `!`', () => {
    const lines = wrapCanvasLines(fakeCtx(), `Bonjour${N}! Le monde entier`, 100);
    assert.deepEqual(lines, [`Bonjour${N}!`, 'Le monde', 'entier']);
  });

  it('ne coupe jamais un joint U+00A0 devant `:`', () => {
    const lines = wrapCanvasLines(fakeCtx(), `Titre${NB}: la suite du monde`, 100);
    assert.deepEqual(lines, [`Titre${NB}: la`, 'suite du', 'monde']);
  });

  it('découpe toujours sur les espaces ordinaires U+0020', () => {
    assert.deepEqual(wrapCanvasLines(fakeCtx(), 'Le grand voyage', 100), [
      'Le grand',
      'voyage',
    ]);
  });

  it('retourne [] pour un texte vide ou blanc', () => {
    assert.deepEqual(wrapCanvasLines(fakeCtx(), '', 100), []);
    assert.deepEqual(wrapCanvasLines(fakeCtx(), '   ', 100), []);
  });

  it('respecte toujours maxCharsPerLine', () => {
    assert.deepEqual(wrapCanvasLines(fakeCtx(), 'Le grand voyage', 1000, 8), [
      'Le grand',
      'voyage',
    ]);
  });
});
