/**
 * AI News Studio — Tests du moteur typographique français
 * (`src/lib/frenchTypography.ts`, Milestone 2 Part B, item 3d).
 *
 * Couvre : règles d'espacement (U+202F devant `; ! ?`, U+00A0 devant `:`
 * et dans `« »`, idempotence, gardes heures / URL / données), découpe
 * équilibrée des titres, prévention des veuves, marges optiques.
 *
 * Exécution : `npx tsx --test src/lib/frenchTypography.test.ts`
 * (aussi couvert par `npm test`).
 *
 * Note : les espaces insécables sont écrites en échappement explicite
 * (`'\u202F'`, `'\u00A0'`) — jamais en littéral, pour rester relisibles.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  applyFrenchSpacing,
  balanceLines,
  fixOrphanLines,
  opticalEdgeAdjustments,
  opticalPaddingFor,
  preventOrphan,
  stripFrenchSpacing,
  wrapBalancedHeadline,
} from './frenchTypography';

const N = '\u202F';
const NB = '\u00A0';

describe('applyFrenchSpacing — ponctuation', () => {
  it('met U+202F devant `;`, `!` et `?`', () => {
    assert.equal(applyFrenchSpacing('Bonjour !'), `Bonjour${N}!`);
    assert.equal(applyFrenchSpacing('Vraiment ?'), `Vraiment${N}?`);
    assert.equal(applyFrenchSpacing('Attention ; suite'), `Attention${N}; suite`);
    assert.equal(applyFrenchSpacing('Bonjour!'), `Bonjour${N}!`);
    assert.equal(applyFrenchSpacing('Quoi?'), `Quoi${N}?`);
  });

  it('met U+00A0 devant `:`', () => {
    assert.equal(applyFrenchSpacing('Titre : suite'), `Titre${NB}: suite`);
    assert.equal(applyFrenchSpacing('Titre: suite'), `Titre${NB}: suite`);
  });

  it('met U+00A0 dans les guillemets `« »`', () => {
    assert.equal(applyFrenchSpacing('« Bonjour »'), `«${NB}Bonjour${NB}»`);
    assert.equal(applyFrenchSpacing('«Bonjour»'), `«${NB}Bonjour${NB}»`);
    assert.equal(applyFrenchSpacing('Il dit « oui » et part.'), `Il dit «${NB}oui${NB}» et part.`);
  });

  it('est idempotent', () => {
    const samples = [
      'Bonjour ! Vraiment ? Attention ; Titre : « cité ».',
      'Déjà correct ! Et : « oui ».',
      'Il est 12:30. Voir https://example.com/page.',
      'Quoi ?!',
    ];
    for (const s of samples) {
      const once = applyFrenchSpacing(s);
      assert.equal(applyFrenchSpacing(once), once, s);
    }
  });

  it('ne touche pas aux heures, URL et séparateurs de données', () => {
    assert.equal(applyFrenchSpacing('Il est 12:30.'), 'Il est 12:30.');
    assert.equal(
      applyFrenchSpacing('Voir https://example.com/page.'),
      'Voir https://example.com/page.',
    );
    assert.equal(applyFrenchSpacing('Valeurs 1;2;3.'), 'Valeurs 1;2;3.');
  });

  it("n'insère rien entre deux signes de ponctuation", () => {
    assert.equal(applyFrenchSpacing('Quoi ?!'), `Quoi${N}?!`);
    assert.equal(applyFrenchSpacing('Vraiment !? Non.'), `Vraiment${N}!? Non.`);
  });

  it('laisse les cas triviaux intacts', () => {
    assert.equal(applyFrenchSpacing(''), '');
    assert.equal(applyFrenchSpacing('Mot'), 'Mot');
    assert.equal(applyFrenchSpacing('Sans ponctuation'), 'Sans ponctuation');
  });
});

describe('stripFrenchSpacing', () => {
  it('remet des espaces ordinaires', () => {
    assert.equal(
      stripFrenchSpacing(`Bonjour${N}! Titre${NB}: x`),
      'Bonjour ! Titre : x',
    );
  });

  it('inverse applyFrenchSpacing à la ponctuation près', () => {
    const spaced = applyFrenchSpacing('Bonjour ! Titre : « oui ».');
    assert.equal(stripFrenchSpacing(spaced), 'Bonjour ! Titre : « oui ».');
  });
});

describe('balanceLines / wrapBalancedHeadline', () => {
  const measure = (s: string): number => s.length;

  it('équilibre un titre en lignes de longueurs proches', () => {
    const words = ['Le', 'grand', 'voyage', 'de', 'Youssef', 'et', 'Pablo'];
    const lines = balanceLines(words, 12, measure);
    assert.deepEqual(lines, ['Le grand', 'voyage de', 'Youssef et', 'Pablo']);
    for (const line of lines) assert.ok(line.length <= 12, line);
    assert.equal(lines.join(' '), words.join(' '));
    const lengths = lines.map((l) => l.length);
    assert.ok(Math.max(...lengths) - Math.min(...lengths) <= 5);
  });

  it('tient une ligne unique quand tout rentre', () => {
    assert.deepEqual(balanceLines(['Le', 'grand', 'titre'], 20, measure), [
      'Le grand titre',
    ]);
  });

  it('laisse déborder un mot isolé plus large que maxWidth', () => {
    assert.deepEqual(balanceLines(['anticonstitutionnellement'], 10, measure), [
      'anticonstitutionnellement',
    ]);
  });

  it('fusionne le surplus quand maxLines est atteint', () => {
    const words = ['Le', 'grand', 'voyage', 'de', 'Youssef', 'et', 'Pablo'];
    const lines = balanceLines(words, 12, measure, 2);
    assert.equal(lines.length, 2);
    assert.equal(lines.join(' '), words.join(' '));
    assert.equal(lines[0], 'Le grand');
  });

  it('wrapBalancedHeadline découpe un titre en 2 lignes par défaut', () => {
    const lines = wrapBalancedHeadline(
      'Le grand voyage de Youssef et Pablo',
      20,
      measure,
    );
    assert.equal(lines.length, 2);
    assert.equal(lines.join(' '), 'Le grand voyage de Youssef et Pablo');
    for (const line of lines) assert.ok(line.length <= 20, line);
  });

  it('retourne [] pour un texte vide', () => {
    assert.deepEqual(wrapBalancedHeadline('', 20, measure), []);
    assert.deepEqual(wrapBalancedHeadline('   ', 20, measure), []);
  });
});

describe('preventOrphan / fixOrphanLines', () => {
  it('joint les deux derniers mots par une espace insécable', () => {
    assert.equal(preventOrphan('Le grand voyage'), `Le grand${NB}voyage`);
    assert.equal(
      preventOrphan('Le grand voyage de Pablo'),
      `Le grand voyage de${NB}Pablo`,
    );
  });

  it('ne change rien pour un mot unique ou un texte vide', () => {
    assert.equal(preventOrphan('Pablo'), 'Pablo');
    assert.equal(preventOrphan(''), '');
  });

  it('déplace un mot pour éviter une dernière ligne isolée', () => {
    assert.deepEqual(fixOrphanLines(['Le grand voyage de', 'Pablo']), [
      'Le grand voyage',
      'de Pablo',
    ]);
    assert.deepEqual(fixOrphanLines(['Un titre', 'Long']), ['Un', 'titre Long']);
  });

  it('laisse intactes les lignes déjà équilibrées', () => {
    assert.deepEqual(fixOrphanLines(['Le grand', 'voyage de']), [
      'Le grand',
      'voyage de',
    ]);
    assert.deepEqual(fixOrphanLines(['Titre seul']), ['Titre seul']);
  });
});

describe('opticalPaddingFor / opticalEdgeAdjustments', () => {
  it('donne des marges positives proportionnelles à la taille', () => {
    assert.deepEqual(opticalPaddingFor(100), {
      topPx: 12,
      bottomPx: 8,
      leftPx: 6,
      rightPx: 6,
    });
    assert.deepEqual(opticalPaddingFor(50), {
      topPx: 6,
      bottomPx: 4,
      leftPx: 3,
      rightPx: 3,
    });
  });

  it('suspend la ponctuation ouvrante et fermante', () => {
    assert.deepEqual(opticalEdgeAdjustments('« Bonjour »', 100), {
      leftPx: -10,
      rightPx: -8,
    });
    assert.deepEqual(opticalEdgeAdjustments('(Parenthèse)', 100), {
      leftPx: -5,
      rightPx: 0,
    });
    assert.deepEqual(opticalEdgeAdjustments('Fin.', 100), {
      leftPx: 0,
      rightPx: -5,
    });
  });

  it('ne corrige rien pour une ligne ordinaire', () => {
    assert.deepEqual(opticalEdgeAdjustments('Bonjour', 100), {
      leftPx: 0,
      rightPx: 0,
    });
  });
});

describe('préservation des joints U+202F/U+00A0 (câblage Milestone 2 Part C)', () => {
  const measure = (s: string): number => s.length;

  it('preventOrphan ne re-coupe pas un joint U+202F au milieu du texte', () => {
    assert.equal(
      preventOrphan(applyFrenchSpacing('Victoire ! Bravo')),
      `Victoire${N}!${NB}Bravo`,
    );
  });

  it('wrapBalancedHeadline garde un mot joint U+202F sur une seule ligne', () => {
    const lines = wrapBalancedHeadline(`Bonjour${N}! Le monde`, 12, measure);
    assert.ok(
      lines.every((l) => l !== '!' && l !== 'Bonjour'),
      lines.join(' / '),
    );
    assert.equal(lines.join(' '), `Bonjour${N}! Le monde`);
  });

  it('fixOrphanLines déplace un mot joint sans couper U+202F', () => {
    assert.deepEqual(fixOrphanLines(['Le grand voyage' + N + '!', 'Pablo']), [
      'Le grand',
      `voyage${N}! Pablo`,
    ]);
  });
});

describe('preventOrphan — idempotence', () => {
  it('appliquer deux fois donne le même résultat qu’une fois', () => {
    const samples = [
      'Le grand voyage',
      'Le grand voyage de Pablo',
      'Victoire ! Bravo',
      'Bonjour ! Titre : « oui ».',
      'Le total 12 300',
    ];
    for (const s of samples) {
      const once = preventOrphan(s);
      assert.equal(preventOrphan(once), once, s);
    }
  });

  it('ne mange pas un espace de plus à chaque application', () => {
    assert.equal(preventOrphan('Le grand voyage'), `Le grand${NB}voyage`);
    assert.equal(
      preventOrphan(preventOrphan('Le grand voyage')),
      `Le grand${NB}voyage`,
    );
    assert.equal(
      preventOrphan('Le grand voyage de Pablo'),
      `Le grand voyage de${NB}Pablo`,
    );
    assert.equal(
      preventOrphan(preventOrphan('Le grand voyage de Pablo')),
      `Le grand voyage de${NB}Pablo`,
    );
  });

  it('est idempotent sur un texte déjà espacé (U+202F / U+00A0)', () => {
    const spaced = applyFrenchSpacing('Bonjour ! Titre : « oui » et vraiment ?');
    assert.equal(
      spaced,
      `Bonjour${N}! Titre${NB}: «${NB}oui${NB}» et vraiment${N}?`,
    );
    const once = preventOrphan(spaced);
    assert.equal(
      once,
      `Bonjour${N}! Titre${NB}: «${NB}oui${NB}» et${NB}vraiment${N}?`,
    );
    assert.equal(preventOrphan(once), once);
    // L'espacement français survit : pas de joint U+202F re-coupé,
    // pas d'espace insécable devant « : » transformée en espace ordinaire.
    assert.equal(stripFrenchSpacing(once), 'Bonjour ! Titre : « oui » et vraiment ?');
  });

  it('ne corrompt pas un dernier mot qui contient déjà U+00A0', () => {
    // Séparateur de milliers (« 12 300 ») ou « Titre : » en fin de texte :
    // le dernier mot est déjà joint, on ne recolle rien — et surtout on ne
    // remplace pas son espace insécable par une espace ordinaire.
    assert.equal(preventOrphan(`Le total 12${NB}300`), `Le total 12${NB}300`);
    assert.equal(
      preventOrphan(preventOrphan(`Le total 12${NB}300`)),
      `Le total 12${NB}300`,
    );
    assert.equal(preventOrphan(`Le grand Titre${NB}:`), `Le grand Titre${NB}:`);
    assert.equal(
      preventOrphan(preventOrphan(`Le grand Titre${NB}:`)),
      `Le grand Titre${NB}:`,
    );
  });
});
