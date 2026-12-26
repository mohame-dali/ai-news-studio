# AUTONOMOUS_DECISIONS.md — Videofy (ai-news-studio)

Decisions prises par l'agent autonome (mandat du 26 décembre 2026) sur `main`.
Chaque décision indique son rationnel et son statut de vérification
(`VERIFIED` / `PENDING LOCAL VERIFICATION`). Ce fichier est tenu à jour
milestone par milestone ; il ne contient aucune donnée utilisateur.

Milestone 1 — parent `bce718a1`, 8 commits de code (voir §5) + ce fichier.

## 1. Règle typographique française (décision M1-TYPO)

**Décision :** forme stricte française — `U+202F` (espace fine insécable)
devant `; ! ?`, `U+00A0` (espace insécable) devant `:` et à l'intérieur
des guillemets `« »`.

**Rationnel :** c'est la règle de l'Imprimerie nationale
(*Lexique des règles typographiques*, référence uniquement — ouvrage
commercial sous droits, jamais copié) et la règle encodée par
`polytypo/text` (spec 1.33.1, MIT), dont les cas de test font foi.
`U+202F` devant `; ! ?` est la forme France métropolitaine ; la forme
québécoise tolérante (`U+00A0` partout) est écartée pour éviter de
mélanger deux formes dans une même vidéo.

**Réserve explicite :** la règle n'est appliquée nulle part dans le rendu
en Milestone 1. Avant le câblage (Milestone 2, moteur typographique), on
vérifiera au rendu que chaque police OFL embarquée possède bien le glyphe
`U+202F` ; si une police l'ignore, le repli est `U+00A0` partout pour cette
police, documenté ici. Le normalisateur TTS (`src/lib/frenchTtsNormalizer.ts`)
ramène déjà `U+202F`/`U+00A0` à une espace simple : ce sont des
préoccupations typographiques, pas TTS.

## 2. Intégration Phase 1, blocklist et `lemonde-une`

**Phase 1 intégrée telle quelle** (commits `381249de`, `9ac5695c`,
`a477476f`, `607cbde3`) : les fichiers avaient été préparés et vérifiés
hors-ligne (FFmpeg 9.1 Linux, Node 24) et n'ont pas été refaits. Deux
correctifs de cette préparation sont préservés : le parseur
`blackdetect`/`freezedetect` accepte les champs séparés par des espaces
(pas de `|` comme `silencedetect`), et `ebur128` accepte la crête vraie
étiquetée `dBFS` (FFmpeg 9.1) comme `dBTP` (FFmpeg 8.1.1).

**`.gitattributes` — `* -text` uniquement :** l'arborescence mélange CRLF
et LF selon les fichiers ; une règle `*.ts text eol=lf` aurait renormalisé
des centaines de fichiers suivis. La seule règle est donc de ne rien
convertir, et le hook pre-commit refuse un fichier stagé dont les fins de
ligne diffèrent de sa forme suivie. Aucun `git add --renormalize .`.

**Blocklist d'ingestion (`server/safeFetch.ts`, commit `a477476f`) :**
`factuel.afp.com`, `afp.com`, `afpforum.com`, `lemonde.fr` — AFP Factuel
et Le Monde / Les Décodeurs interdisent l'extraction automatisée dans
leurs conditions d'utilisation (référence humaine uniquement, lien +
citation courte). Le contrôle vit dans `validateUrlSyntaxAndHost`, point
de passage unique de toutes les sorties HTTP, donc il couvre aussi les
cibles de redirection (`validateAndResolveUrl` est rappelé à chaque saut).
`scrapingHandler.ts` ne fait que réexporter les noms.

**`lemonde-une` désactivée (commit `50813fc0`) :** la source par défaut
`https://www.lemonde.fr/rss/une.xml` (`enabled: true`) est passée à
`enabled: false` avec un commentaire pointant vers la blocklist. Sans
cela, la source échouait systématiquement en 403 bruyante à chaque
récupération. L'entrée est conservée (pas supprimée) pour garder la
traçabilité de la source et permettre une réactivation manuelle si les
conditions changent. Les 4 autres `enabled: true` du fichier sont
intouchés.

**`package.json` (commit `607cbde3`) :** `lefthook@2.3.3` +
`lint-staged@17.7.1` (MIT, approuvés par jacobe le 2026-12-26 ;
`lint-staged` exige Node `>= 22.22.1`), versions exactes sans `^`, plus
`"prepare": "lefthook install"`. Les lockfiles (`bun.lock`,
`package-lock.json`) n'ont PAS été touchés : `npm install` devra tourner
sur le poste Windows de jacobe pour les régénérer — c'est attendu et
signalé dans le rapport de milestone.

## 3. Normalisateur TTS français (commit `66fe80eb`)

**Portée :** `src/lib/frenchTtsNormalizer.ts`, feuille pure zéro-import.
Cardinaux 0–999 999 999 999 (orthographe rectifiée 1990, traits d'union),
décimales à virgule française, années lues comme cardinaux, devises
€ / $ (singulier/pluriel, centimes/cents), pourcentages, dates
(`12 mars 2026` → `douze mars deux mille vingt-six`, `1er mars` →
`premier mars`), ordinaux 1er–10e+ (règle générique au-delà), sigles
épelés lettre par lettre (ONU, UE, OTAN, CNRS, SNCF, RATP, AFP, RSA).
19 tests (`src/lib/frenchTtsNormalizer.test.ts`), 19/19 hors-ligne (tsx,
Node 24). Zéro SSML, zéro anglais.

**Non branché — délibéré :** le module n'est PAS câblé sur
`cleanTextForTts` ni sur aucune étape TTS. Le brancher changerait le
texte réellement prononcé sans changer les sous-titres ni les timings
d'alignement — divergence texte parlé / texte affiché, le même risque que
celui documenté pour `prosodyShaper.ts` (P5). Le câblage éventuel est une
décision de milestone ultérieure, à accompagner d'une mise à jour
conjointe de l'alignement et des sous-titres. Les sigles ne sont pas
développés en noms complets pour la même raison d'alignement.

## 4. PRNG à graine (commit `8b2f29f4`)

**Choix :** `src/lib/seededRandom.ts` — mulberry32 + hachage cyrb53
(bits bas 32). cyrb53 préféré à FNV-1a pour sa meilleure avalanche sur
les chaînes courtes et similaires (ids de segments/scènes).
API : `hashSeed(str)`, `createSeededRandom(seed: number | string)` →
`next()`, `nextInt(min, max)`, `nextRange(min, max)`, `pick(items)`.
Précision documentée : une graine numérique est réduite par `>>> 0`, donc
`createSeededRandom(42)` ≠ `createSeededRandom("42")` ; l'équivalence
garantie est `createSeededRandom(n)` ≡
`createSeededRandom(hashSeed(s))` quand `n === hashSeed(s)`.
13 tests, 13/13 hors-ligne (tsx, Node 24). Zéro import, zéro
`Math.random` / `Date.now` / `crypto`.

**Non branché — délibéré :** aucun renderer n'utilise encore la feuille ;
le câblage (remplacement de `Math.random` dans les chemins de rendu,
Milestone 2) est une étape séparée, avec re-baseline des frames dorées.

**Cohérence des imports de tests :** le test PRNG importait
`./seededRandom.js` ; ramené à `./seededRandom` (sans extension) pour
s'aligner sur la convention des autres tests du dépôt
(`broadcastCraftAudit.test.ts`, `audioCues.test.ts`) — tsx résout les
deux formes, la forme sans extension est celle du dépôt. Re-vérifié
13/13 après le changement.

## 5. Commits Milestone 1 (parent `bce718a1`)

| SHA (court) | Message | Fichiers |
|---|---|---|
| `381249de` | feat(qa): export QA measurement script and staged line-ending guard | `scripts/qa-export.mjs`, `scripts/check-staged-line-endings.mjs` (LF) |
| `9ac5695c` | chore(hooks): gitattributes, lefthook and lint-staged pre-commit gate | `.gitattributes`, `.lefthook.yml`, `lint-staged.config.mjs` (LF) |
| `a477476f` | feat(security): block AFP Factuel and Le Monde from automated ingestion | `server/safeFetch.ts` (+41, CRLF), `server/handlers/scrapingHandler.ts` (+8, CRLF), `server/safeFetch.test.ts` (LF, 7 tests) |
| `607cbde3` | chore(deps): lefthook 2.3.3 and lint-staged 17.7.1 dev dependencies | `package.json` (+3, LF ; lockfiles intouchés) |
| `50813fc0` | fix(sources): disable lemonde-une default RSS source (automated ingestion prohibited) | `server/handlers/scrapingHandler.ts` (1 ligne, CRLF) |
| `66fe80eb` | feat(tts): deterministic French TTS normalizer leaf (unwired) | `src/lib/frenchTtsNormalizer.ts`, `.test.ts` (LF, 19 tests) |
| `8b2f29f4` | feat(render): seeded PRNG leaf for deterministic rendering (unwired) | `src/lib/seededRandom.ts`, `.test.ts` (LF, 13 tests) |
| `5462d8dc` | feat(audit): optional audio QC gating in broadcast craft audit | `src/lib/scriptEngine/broadcastCraftAudit.ts` (+51, LF), `.test.ts` (+89, LF, 9 tests) |

## 6. Câblage audio QC (commit `5462d8dc`)

Ajout additif uniquement dans `broadcastCraftAudit.ts` : constantes
`AUDIO_QC_TARGET_LUFS = -14`, `AUDIO_QC_LUFS_TOLERANCE = 1`,
`AUDIO_QC_MAX_TRUE_PEAK_DBTP = -1` ; champ optionnel
`audioQc?: { integratedLufs?; truePeakDbtp?; lra? }` sur
`AuditBroadcastCraftInput` ; consignes françaises non bloquantes
(catégorie `realisation`, sévérité `warning`) quand le LUFS intégré sort
de −14 ± 1 ou quand la crête vraie dépasse −1 dBTP. `lra` est accepté
mais ignoré pour l'instant (un futur seuil pourra en faire un critère).
Champs absents ou `NaN` : silencieux. Aucun changement de comportement
quand `audioQc` est absent (23/23 tests hors-ligne : 14 préexistants +
9 nouveaux). Le branchement réel (alimenter `audioQc` depuis
`scripts/qa-export.mjs` au moment de l'export) reste à faire — il
demande le point d'appel export, pas seulement le type.

## 7. Table de traçabilité — Reference | Flaw Replaced | Cohesion & Verification

| Upgrade | Reference / inspiration | Flaw replaced | Cohesion & verification |
|---|---|---|---|
| `qa-export.mjs` | Audit 2, Top 5 #1 ; filtres FFmpeg 8.1 intégrés (`ebur128`, `loudnorm`, `silencedetect`, `blackdetect`, `freezedetect`) | Export jugé à l'aveugle : aucun contrôle loudness/silence/noir/figé sur le fichier fini | Mesure seule, zéro dépendance, mêmes cibles que P6 (−14 LUFS, −1 dBTP, LRA 11, 48 kHz). VERIFIED hors-ligne (FFmpeg 9.1 Linux) ; PENDING LOCAL VERIFICATION sur FFmpeg 8.1.1 Windows |
| Pre-commit gate | Audit 2, Top 5 #2 ; `lefthook@2.3.3` + `lint-staged@17.7.1` (MIT) | Régressions CRLF/LF ayant déjà coûté deux commits de réparation (`1d1d779f`, P1 écrase P8) | Dev-only, zéro impact runtime ; `.gitattributes * -text` préserve le mélange existant. VERIFIED (YAML valide, config chargeable, garde CRLF testée en dépôt scratch) ; install + hook réel PENDING LOCAL VERIFICATION |
| Blocklist ingestion | Audit 2 — ToS AFP Factuel / Le Monde (vérifié) | Ingestion automatisée de sources qui l'interdisent ; `isUrlForbidden` ne couvrait que le SSRF | Un seul point de passage (`validateUrlSyntaxAndHost`), couvre redirections. 7/7 tests VERIFIED hors-ligne (Node 24) ; `npx tsx --test server/safeFetch.test.ts` PENDING LOCAL VERIFICATION |
| `lemonde-une` off | Même ToS ; suite logique de la blocklist | Source par défaut en échec 403 bruyant à chaque récupération | Entrée conservée, `enabled: false` + commentaire. VERIFIED (fichier relu sur `main` après push) |
| Normalisateur TTS | P5 (`prosodyShaper.ts`) — même prudence d'alignement ; règles françaises standard | Nombres/dates/devises lus tels quels par Edge TTS (ex. « 2026 » lu chiffre par chiffre) | Feuille pure, non branchée, alignement préservé. 19/19 VERIFIED hors-ligne ; branchement différé (Milestone 2+) |
| PRNG à graine | P0-C déterminisme ; `motion-canvas` (horloge virtuelle, MIT) comme référence de principe — aucun code repris | `Math.random()` potentiel dans les chemins de rendu (non-déterminisme image par image) | Feuille pure, non branchée, re-baseline des frames dorées prévue au câblage. 13/13 VERIFIED hors-ligne |
| Audio QC dans l'audit | Audit 2, Top 5 #1 (suite) ; `scripts/qa-export.mjs` | L'audit de réalisation ignorait la qualité audio de l'export fini | Additif, non bloquant, sans effet sans `audioQc`. 23/23 VERIFIED hors-ligne ; branchement export PENDING (Milestone 2) |

## 8. Vérification Milestone 1 (hors-ligne, observée)

- `npx tsx --test` (Node 24, hors-ligne) : normalizer 19/19, PRNG 13/13,
  broadcastCraftAudit 23/23 (14 préexistants + 9 nouveaux).
- `safeFetch` 7/7 : vérifié pendant le round safe-now (Node 24 + `ipaddr.js`
  en scratch, hors dépôt), NON relancé en Milestone 1 — le fichier poussé
  en `a477476f` est byte-identique au fichier vérifié alors (relecture
  post-push sur `main`) ; `npx tsx --test server/safeFetch.test.ts` reste
  PENDING LOCAL VERIFICATION.
- `npx oxlint@1.99.0` sur les 6 fichiers nouveaux/modifiés de cette milestone : 0 avertissement, 0 erreur.
- `node --check` : `qa-export.mjs`, `check-staged-line-endings.mjs`, `lint-staged.config.mjs` — syntaxe OK. `.lefthook.yml` — YAML valide. `lint-staged.config.mjs` — chargeable.
- `qa-export.mjs` end-to-end (FFmpeg 9.1 Linux) : fichier propre PASS (−14 LUFS, 5 portes OK) ; silence intérieur 2 s → FAIL porte silence ; noir 2 s → FAIL porte noir (segment 2,00 s détecté exactement) ; fichier manquant → sortie 2.
- Après chaque push : `list_commits` + relecture du fichier sur `main`, contenu byte-identique au stagé, fins de ligne préservées (CRLF 853 / 3401 sur `safeFetch.ts` / `scrapingHandler.ts`, 0 LF parasite ; LF partout ailleurs).

## 9. PENDING LOCAL VERIFICATION (poste Windows de jacobe)

- `npx tsc --noEmit`, `npm run lint:oxlint`, `npm run build`, `npm run smoke`, `npm run test:e2e` — jamais affirmés ici.
- `npx tsx --test src/lib/*.test.ts` et `npx tsx --test server/safeFetch.test.ts` (suite complète du dépôt).
- `npm install` (régénération des lockfiles après `607cbde3`) puis `npx lefthook install`.
- `node scripts/qa-export.mjs <export MP4 réel>` sur FFmpeg 8.1.1 Windows (confirmer la disponibilité des 5 filtres et la sémantique `freezedetect n=0.001:d=0.5`).
- Rendu visuel des frames (Milestone 2) pour valider le glyphe `U+202F` dans les polices OFL embarquées.

## 10. Différé vers Milestone 2 (non commencé)

Décomposition de `mediaHandler.ts` (~6 460 lignes) ; cache adressable par
contenu des segments ; graphe de dépendances anti-obsolescence
(`PREVIEW = EXPORT`) ; file de rendus résumable et sérialisée ;
câblage du normalisateur TTS et du PRNG dans les renderers ; moteur
typographique français (application de la règle §1, wrapping équilibré,
anti-orphelines) ; `bezier-easing` et grain/vignette déterministes ;
audit de rythme visuel (segments plats > 5–6 s) ; enrichissement P11
(ClaimReview JSON-LD, IPTC Digital Source Type) ; nettoyage des fichiers
morts (avec vérification de références et file d'attente de confirmation
Windows) ; cockpit frontend.
