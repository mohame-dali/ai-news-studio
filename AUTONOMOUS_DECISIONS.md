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

---

## Milestone 2 — Partie A : 5 problèmes vérifiés du poste Windows (2026-12-26)

Parent : `a599ef0a`. Commits : `8acfe99b` (problème 1), `37b7a19d`
(problème 2), `b226845a` (problème 3). Problème 4 : correctif vérifié
hors-ligne, **push en attente** — l'approbation d'envoi a expiré le
2026-12-26 (aucune écriture effectuée ; à re-pousser sur demande).
Problème 5a : vérifié hors-ligne (voir ci-dessous). Toute vérification
Windows reste « Pending local verification ».

### 1. Bypass World News `/extract-news` — `8acfe99b`

Cause racine : le blocage d'ingestion (`BLOCKED_INGESTION_HOST`,
`safeFetch.ts`) n'existait que sur le chemin de fetch direct. Les deux
sites d'appel `/extract-news` dans `handleScrapingRequest`
(`scrapingHandler.ts`, routes `/api/scrape-url` et `/api/scrape`) ne le
vérifiaient pas : un 402/403/451 ou un contenu trop court déclenchait
l'extraction World News, qui envoyait l'URL cible sans validation et
brûlait du quota (402 observé = quota World News épuisé). Précision :
une erreur `BLOCKED_INGESTION_HOST` *levée* ne tombait pas dans le
fallback (le catch externe renvoyait 403) ; le 402 venait d'une réponse
402/403/451 ou d'un fetch trop court.

Correctif : garde au point d'étranglement dans
`extractArticleWithWorldNews` (retour `{ ok: false }`), garde d'entrée
dans `/api/scrape-url` (403 immédiat, message safeFetch exact), et
garde aux deux sites de fallback (site A : `canFallback &&
!isBlockedIngestionUrl(targetUrl)` ; site B : même garde + passage par
les stubs injectés `deps.canUseWorldNewsExtractFn` /
`deps.worldNewsExtractFn`). Aucun nouvel import. Test :
`server/scrapingHandler.extract-guard.test.ts` (6 tests, 6/6 hors-ligne).

| Référence | Défaut remplacé | Cohésion et vérification |
|---|---|---|
| `safeFetch.ts` — blocage au point d'étranglement unique | Blocage présent seulement sur le fetch direct, absent des fallbacks | Même garde réutilisée aux 3 points ; CRLF préservé (3 401 → 3 428 lignes) ; 6/6 tests hors-ligne (Node 24, tsx) ; oxlint 0 erreur |

### 2. Erreur d'analyse vite:oxc — `<Select<BroadcastFinishPresetId>>` — `37b7a19d`

Cause racine : le tagger Dyad (`@dyad-sh/react-vite-component-tagger`,
dev uniquement) insère `data-dyad-id` / `data-dyad-name` à la fin du nom
du nœud JSX en ignorant `node.typeParameters`, ce qui émet du TSX
invalide. Vérification des 34 fichiers `.tsx` sous `src/` : aucun autre
site `<Composant<Générique>` JSX ; les 10 autres `<X<…>` sont des
positions de type (sûres) ; les 38 autres `<Select` sont simples.

**Correctif rejeté (prouvé faux hors-ligne) :** retirer le générique et
laisser l'inférence faire — la version sans générique échoue à
l'analyse avec oxlint 1.99.0 ET TypeScript 5.9.3 `transpileModule`
(« JSX element 'Select' has no corresponding closing tag »). Tout
générique (`<string>`, `<any>`, `<unknown>`) s'analyse ; sans générique,
échec — dans le contexte exact de ce fichier (le déclencheur précis du
parser n'a pas été isolé malgré une bissection poussée ; ne pas
réessayer de retirer le générique ici).

Correctif appliqué : objet props typé passé par spread —
`finishPresetSelectProps: SelectProps<BroadcastFinishPresetId>` avant le
`return`, JSX `<Select {...finishPresetSelectProps}
data-testid="broadcast-finish-preset-select" />`. L'insertion du tagger
après le nom `Select` produit alors du JSX valide. Vérifié hors-ligne :
tsc 5.9.3 transpile 0 erreur ; oxlint 1.99.0 (113 règles) 0 avertissement
0 erreur. Le `tsc` complet du dépôt reste « Pending local verification ».

| Référence | Défaut remplacé | Cohésion et vérification |
|---|---|---|
| `src/components/EditPage/LocalEnginesSettingsModal.tsx` — spread de props typées | Générique JSX inline, incompatible avec la transformation du tagger Dyad | Aucun changement de comportement ; config du tagger intacte ; 281 lignes LF ; vérifié hors-ligne (tsc transpile + oxlint) |

### 3. Timeout Edge TTS + disjoncteur — `b226845a`

Cause racine — **correction de l'hypothèse de l'utilisateur** :
(a) Deux budgets coexistaient et le plus petit enveloppait le plus
grand : `runWithTimeout` (15 s, `EDGE_TTS_TIMEOUT_DEFAULT_MS`) entourait
tout `edgeFn` — `setMetadata`, `toStream` et le `Promise.all` de
drainage — alors que msedge-tts autorisait 30 s de synthèse
(`synthesisTimeoutMs: Math.max(timeoutMs, 30_000)`). Le 15 s gagnait
toujours ; toute synthèse lente mais saine était tuée à 15 s. Le
`metadataStream` du `Promise.all` (lignes 2375–2387) n'a pas de timeout
propre — le 15 s en était aussi le garde-fou de facto.
(b) **Le compteur est innocent** : les timeouts comptent bien
(`classifyEdgeTtsError` → `'timeout'`, `recordEdgeTtsFailure` incrémente
inconditionnellement, seuil 2 — prouvé par le test 3 existant). Le vrai
défaut est côté réinitialisation : `recordEdgeTtsSuccess()` remettait
le compteur à zéro à *chaque* succès, et un succès en vol entré avant
l'ouverture du circuit pouvait refermer un circuit déjà ouvert
(concurrence max 2). Trois timeouts observés avec `circuitOpen=false`
s'expliquent par un succès intercalé ou un succès en vol tardif (ou un
redémarrage du serveur de dev — état en mémoire uniquement).

Correctif : nouvelle constante `EDGE_TTS_SYNTHESIS_TIMEOUT_MS =
30_000` ; `runWithTimeout` applique désormais le budget de synthèse
`max(timeoutMs, 30 s)` (le 15 s reste le timeout de *connexion*) ;
`recordEdgeTtsSuccess(now)` ne fait rien tant que le circuit est ouvert
(la récupération normale après les 60 s de cooldown est inchangée) ;
les deux lignes de log portent `failures=N/2` ; log explicite de succès
du repli Kokoro-82M (français, préfixe `[TTS Handler]`). Tests 7–10
ajoutés à `src/lib/ttsCircuitBreakerFallback.test.ts` (10/10 hors-ligne,
voir §5a).

| Référence | Défaut remplacé | Cohésion et vérification |
|---|---|---|
| `server/handlers/ttsHandler.ts` — budget de synthèse unique, garde de succès | Budget de synthèse de 30 s inatteignable ; succès en vol refermant le circuit | Aucun changement de sémantique du `Promise.all` (borné à 30 s au lieu de 15 s) ; CRLF préservé (2 895 → 2 916 lignes ; test 451 → 614) ; 10/10 tests hors-ligne ; oxlint 0 erreur |

### 4. Openverse 429 — correctif vérifié, push en attente

Cause racine : `fetchOpenverseQueued()` (`mediaHandler.ts:448`)
appelait `activateOpenverseCooldown()` qui posait aveuglément
`now + 60_000` sans jamais lire `retry-after`, alors que
`SafeFetchResponse.headers` (WHATWG `Headers`) était disponible. Avec
un quota anonyme de 10/jour et `retry-after: 84208` (≈ 23,4 h), le
serveur brûlait un appel amont toutes les 60 s pendant ~23 h. Le cache
positif existait déjà (15 min TTL / 30 s négatif) mais la `Map` était
non bornée et la chaîne client « mode dégradé 60 s » était codée en dur.

Correctif (6 hunks, `mediaHandler.ts` seul, CRLF) : nouveau helper
exporté pur `parseOpenverseRetryAfterMs` (secondes — entières/décimales
— ou date HTTP, plafonné à 24 h, `null` si absent/invalide/passé) ;
`activateOpenverseCooldown(reason, waitMs)` avec règle de
non-raccourcissement (`Math.max` sur `openverseCooldownUntil`, une 5xx
ne lève pas un ban 429 de 23 h) et log dynamique en secondes ;
branche 429 lisant `response.headers.get('retry-after')`, repli 60 s
si `null` ; **aucun sleep synchrone** (les appels suivants fast-fail
sur le timestamp enregistré) ; `MAX_PROVIDER_CACHE_ENTRIES = 256` avec
éviction FIFO (même motif que le cache négatif de scrapingHandler) ;
chaîne client dynamique via `getOpenverseCooldownRemainingSec()`.
`retry-after: 0` honoré (plancher de pacing 1 200 ms toujours actif).
Test : `src/lib/openverseRetryAfter.test.ts` (CRLF, 11 tests, 11/11
hors-ligne : parser, 429 + 84 208 s sans second appel amont, date HTTP,
repli 60 s, hit/miss, TTL 15 min / 30 s).

| Référence | Défaut remplacé | Cohésion et vérification |
|---|---|---|
| `server/handlers/mediaHandler.ts` — `Retry-After` RFC 9110 §10.2.3 | Cooldown fixe de 60 s ignorant l'en-tête, cache non borné | Appelants existants du cooldown (timeout, erreur réseau) inchangés (paramètre par défaut) ; CRLF préservé (6 460 → 6 511 lignes) ; 11/11 tests hors-ligne ; oxlint 0 erreur |

**Statut du push :** le push du correctif + test (fichiers prêts,
vérifiés) a été tenté le 2026-12-26 ; l'approbation d'envoi a expiré
sans réponse (≈ 30 min d'attente) et l'action n'a pas été effectuée.
À re-pousser sur demande de l'utilisateur — ne pas réessayer sans son
accord explicite.

### 5. Fermeture des lacunes de tests du Milestone 1

#### 5a. Sorties exactes (hors-ligne, `npx -y tsx --test`, Node v24.22.1)

- `src/lib/frenchTtsNormalizer.test.ts` : **19 tests, 19 pass, 0 fail**
  (6 suites), code de sortie 0, ~1,1 s.
- `src/lib/seededRandom.test.ts` : **13 tests, 13 pass, 0 fail**
  (2 suites), code de sortie 0.
- Total combiné : **32/32 pass, 0 fail, exit 0.** Aucune correction
  nécessaire.
- Nouveaux tests du Milestone 2 Partie A (même méthode) :
  `ttsCircuitBreakerFallback.test.ts` **10/10 pass, 0 fail, exit 0**
  (durée 8,5 s ; les tests 7–8 prennent ~4 s et ~3 s de temps réel —
  délibéré, ils prouvent une frontière temporelle) ;
  `openverseRetryAfter.test.ts` **11/11 pass, 0 fail, exit 0**
  (durée 2,4 s ; le test « miss » prend 1,2 s — plancher de pacing
  Openverse, attendu).

#### 5b. QA gate : manuel jusqu'à la vérification Windows de FFmpeg 8.1.1

Décision du 2026-12-26 : `scripts/qa-export.mjs` reste un **outil
manuel** ; il n'est pas câblé comme porte d'export dans ce jalon.
Raison : le chemin d'export n'a pas de point de complétion unique —
`server/handlers/transcodeHandler.ts` (2 950 lignes) compte au moins
quatre points de sortie (single-pass, batch finalize, draft finalize,
export MP3), donc le câblage toucherait 3+ sites d'un handler critique ;
et le script lui-même n'est vérifié que sur FFmpeg 9.1 Linux, pas sur
le FFmpeg 8.1.1 du poste Windows (la classe de bogue « étiquette
dBFS vs dBTP » d'ebur128 a déjà mordu une fois hors-ligne). Câbler
maintenant un spawn `node` par export, avec parsing JSON et timeout,
dans un handler sans point d'extension post-export, serait du
bricolage — pas une porte.

Commande locale exacte (à lancer après chaque export, jusqu'à
vérification) :

```powershell
node scripts/qa-export.mjs <un MP4 exporté>
```

Plan de câblage (Milestone 2 core) : une seule étape consultative
(non bloquante) aux points de complétion single-pass + batch finalize,
enregistrant `qa: { status: 'pass' | 'fail' | 'unavailable', reasons: [] }`
dans le résultat d'export sans modifier la sortie encodée, après que
FFmpeg 8.1.1 aura passé localement les cinq filtres QC
(`ebur128`, `loudnorm`, `silencedetect`, `blackdetect`,
`freezedetect`).

#### 5c. Typographie — salle blanche confirmée

Aucun texte ni tableau du *Lexique de l'Imprimerie nationale* n'a été
copié nulle part dans ce jalon (ni dans le code, ni dans la
documentation). La règle U+202F avant `;!?` et U+00A0 avant `:` et dans
`« »` provient de la spécification polytypo 1.33.1 et de la pratique
typographique française générale. Aucune table typographique ajoutée.

## Milestone 2 — Part B (2026-12-26)

Parent `80509563`. Commits : `135746fe` (Item 1, TTS), `887a5742` (Items 2a/2b/2c,
tests), `69836d38` (Items 2d/2e, rendu), `4a489470` (Item 3b, grain),
`644a9815` (Item 3c, extraction Openverse), `41505add` (Item 3d, typographie),
plus cette mise à jour. Travail strictement depuis GitHub `main` (le commit
local `28f86ce` n'existe pas sur `main` : ignoré).

### Item 1 — Re-vérification de `ttsHandler.ts` (`b226845a`)

(a) `metadataStream` dans `Promise.all` — pas de blocage pour l'appelant
( budget externe 30 s + destruction des flux au timeout), mais la moitié
métadonnées n'a aucun timeout propre : elle repose entièrement sur le budget
externe. Défaut latent réel corrigé (`135746fe`, hunk A1) : la promesse audio
n'écoutait que `end`/`error`, jamais `close` — or `Readable.destroy()` émet
`close`, donc après un timeout la promesse `edgeFn` orpheline ne se résolvait
jamais. Correctif d'une ligne : `audioStream.on('close', resolve)`, sans
effet sur le chemin nominal. Pas de couverture hors-ligne possible
(`synthesizeWithEdgeTts` non exportée, flux Edge réel requis).
(b) 3 timeouts avec `circuitOpen=false` malgré le seuil 2 — le correctif
`b226845a` ne fermait que le cas post-ouverture. Trou restant confirmé et
reproduit hors-ligne : un succès lent démarré avant les échecs remettait
`consecutiveFailures` à zéro tant que le circuit était fermé (concurrence
max 2), donc des timeouts répétés n'ouvraient jamais le circuit. Correctif
(`135746fe`) : ordonnancement causal par numéro de séquence monotone
(`attemptSeq`, `lastFailureSeq`) — un succès dont `attemptSeq <=
lastFailureSeq` est ignoré ; la garde post-ouverture existante est conservée.
Une v1 par horodatage a été abandonnée (elle cassait le test 3 existant sous
horloge figée). Test 11 ajouté : 11/11 hors-ligne. Un horodatage périmé ne
peut pas passer par le site d'appel live (horodatage toujours frais).
(c) Repli Kokoro-82M : succès journalisé explicitement, `ttsHandler.ts`
lignes 2661–2663 : `[TTS Handler] Repli local Kokoro-82M réussi après échec
Edge TTS (circuitOpen=…, durée=… s).` Test 10 l'assert. Asymétrie notée
(hors scope) : le repli inverse Kokoro → Edge n'a pas de log de succès.

| Référence | Défaut remplacé | Cohésion et vérification |
|---|---|---|
| Circuit breaker (séquence monotone) | Succès périmé cassant la série d'échecs avant le seuil | Même disjoncteur, même API ; test 11, 11/11 VERIFIED hors-ligne (Node 24) ; PENDING LOCAL VERIFICATION sur Windows |
| `on('close')` audio | Promesse `edgeFn` orpheline après timeout | Une ligne, no-op nominal ; sans couverture hors-ligne, à relire contre `msedge-tts` réel |

Suivi ouvert (non corrigé ici) : `recordKokoroSuccess` (l. 686–692)
réinitialise le circuit Kokoro inconditionnellement — même classe de défaut
que (b), autre disjoncteur.

### Item 2 — Cinq échecs de tests Windows : causes et correctifs

| Échec | Cause racine | Correctif |
|---|---|---|
| `piper.test.ts:323` | Bug du TEST : `written.includes(out2)` cherche des `\` simples alors que le flux JSON-lines contient `\\` (chemins Windows `C:\…`) ; le writer (`piperTts.ts:770`, `JSON.stringify` + `\n`) est correct | Test : parse de la dernière ligne JSON, égalité exacte des champs décodés (`887a5742`) ; 12/12 hors-ligne |
| `p39:490` `amix=inputs=3` | P6 : room tone activé par défaut (`transcodeHandler.ts:538`) ajoute `[room_tone]` au mix ; les tests pré-P6 comptent sans lui. Source conforme à la décision P6 | Tests : `roomToneEnabled: false` sur les appels historiques + assertions explicites du comportement par défaut (`amix=inputs=4`) (`887a5742`) ; 3/3 hors-ligne, mux FFmpeg réel OK |
| `p43:558` `amix=inputs=4` | Même cause unique (room tone P6) | Idem (`amix=inputs=5` par défaut) (`887a5742`) ; 5/5 hors-ligne |
| `p41:617` sous-titres `[1590.2..1728]` | `resolveSegmentLayoutMode` (P8, `renderFrameAtTime.ts:508-524`) forçait tout segment `map`/`quote_card`/`data_chart`/`kinetic_typography`/`vector_scene` vers `classic-bottom`, même en `broadcast-split` — le rendu partagé (grille `905..1035`) n'était jamais atteint ; la grille elle-même était correcte | La mise en page de l'édition est désormais autoritaire pour tous les `visualType` (`69836d38`) ; p41 5/5 hors-ligne |
| `p42:523` `2,75 %` avec `keyStatCardRender alpha: 0` | Double défaut : (1) même bascule P8 que (d) ; (2) en `classic-bottom`, le compteur Vox (`drawVoxChart`, kind `counter`) est une seconde présentation de la même valeur que la `keyStatCard` — il dessinait `2,75 %` sans fenêtre et `!classicChartRendered` supprimait ensuite la flashcard en permanence | (1) bascule supprimée (même commit) ; (2) compteur borné à la fenêtre de la flashcard (`69836d38`) ; p42 4/4 hors-ligne |

Non-régression (d)/(e) hors-ligne : 167 tests ciblés, 161 passés, 6 échecs
tous préexistants et identifiés (dont `resolveVoxGraphicProgress` non importé
— voir suivi ouvert). Suite complète non terminée hors-ligne (journal perdu,
processus bloqué sur `topicTracker.test.ts`) : à relancer sur Windows.

Suivis ouverts (non corrigés ici) : `resolveVoxGraphicProgress` jamais
importé dans `renderFrameAtTime.ts:81` mais appelé en `:1074-1076`
(`ReferenceError` sur presets Vox, `tsc` TS2552, cause de
`voxExplainer.test.ts:161`) — correctif d'une ligne, hors périmètre 2d/2e ;
`resolveBeatLayoutMode` (`broadcastCraftAudit.ts:404-418`) conserve
l'ancienne bascule P8 et diverge désormais du moteur — lot dédié requis
(redéfinir la « variété de mise en page » de l'audit) ; autres assertions
`amix=inputs` périmées par la P6 possiblement présentes ailleurs
(`grep -rn "amix=inputs" src server` à lancer sur Windows).

### Item 3a — Normaliseur TTS : NO-GO (documenté, non branché)

Aucun point de branchement sûr : une seule variable `cleanText` partagée par
les trois moteurs, le cache et tous les alignements
(`ttsHandler.ts:2460`) ; les sous-titres/timings sont dérivés de l'entrée de
synthèse dans la même fonction — il n'existe pas de point « après que
l'alignement est figé ». Preuve hors-ligne : normaliser seulement la chaîne
moteur fait rejeter les timings Edge réels par
`isTimedWordsCompatibleWithText` (`renderFrameAtTime.ts:1203-1206`) et
décale les estimations Piper/Kokoro (5 segments parlés contre 3 affichés
pour « 12 mars 2026 »). La voie homologuée existe (`parsePronunciationText`
+ `alignTimedWordsToDisplay`, carte affiché → parlé) mais exige que le
normaliseur émette la carte — chantier distinct. Le leaf reste non branché ;
aucun patch `ttsHandler` préparé.

### Item 3b — PRNG : pilote additif en option (grain déterministe)

Fait : aucun `Math.random()` / `Date.now()` à remplacer dans le rendu
(0 occurrence dans le code de `src/scenes/`, 4 en commentaires) — le rendu
est déjà déterministe par formules fermées. Pilote (`4a489470`) :
`drawSeededFilmGrain(ctx, width, height, seed)` dans `voxTextures.ts`
(+58 lignes, LF), `drawVoxPaperBackground(…, { grainSeed?: string })`,
désactivé par défaut, jamais dans le cache partagé ; 7 tests de
déterminisme (`src/lib/voxTextures.seededGrain.test.ts`), 15/15 hors-ligne
avec la preuve 3a. Activation ultérieure (une ligne par site d'appel,
`grainSeed: segmentId`) : décision créative, non appliquée.

### Item 3c — `mediaHandler.ts` : plan de découpe + 1re extraction

Plan (6 511 lignes, numérotation d'origine) consigné dans le rapport
d'investigation (`~/workspace/agents/m2b/item3cd/REPORT.md`) : client
Openverse (ordre 1, fait), types + cache générique + helpers (ordre 2),
Wikimedia/NASA/Archive/EU/Pexels/Pixabay/Unsplash/Europeana (ordre 4),
ComfyUI + fournisseurs IA (ordres 5–6), route `handleMediaRequest` et
répartiteur IA (ordre 7, derniers). Extraction (`644a9815`) :
`server/lib/openverseClient.ts` (260 lignes, LF) — constantes, état,
`parseOpenverseRetryAfterMs`, cooldown, file + déduplication — avec
ré-exports depuis `mediaHandler.ts` (6 511 → 6 317 lignes, CRLF) pour
préserver les importateurs existants ; `resetOpenverseClientForTesting()`
remplace le corps de `resetMediaProviderCachesForTesting()`. Preuve
d'absence de cycle : `openverseClient.test.ts` 9/9 sans aucun
`mediaHandler.ts`. Tests hors-ligne : 42/42 (9 + 22 + 11). Une seule erreur
`tsc` hors-ligne, préexistante, dans un fichier de test exclu
(`openverseRetryAfter.test.ts:169`, `HeadersInit`).

### Item 3d — Moteur typographique français (salle blanche, non branché)

`src/lib/frenchTypography.ts` (248 lignes, LF) + 22 tests (`41505add`) :
`applyFrenchSpacing` (U+202F devant `; ! ?`, U+00A0 devant `:` et dans
`« »`, idempotent, gardes heures/URL/séparateurs), `stripFrenchSpacing`,
`balanceLines` / `wrapBalancedHeadline` (moindres carrés, dernière ligne
libre), `preventOrphan` / `fixOrphanLines`, `opticalPaddingFor` /
`opticalEdgeAdjustments`. Règles issues de la spécification polytypo 1.33.1
et de la pratique française générale — **aucune table ni texte du Lexique
de l'Imprimerie nationale** (vérifié). Caractères en échappement explicite
uniquement (`'\u202F'` / `'\u00A0'`) : un incident de transmission
(U+202F littéral devenu U+2028) a été détecté par scan et corrigé — 0
caractère littéral U+2028/U+202F/U+00A0 restant. Non branché : plan de
câblage consigné (`kineticTypography.ts:69` `wrapCanvasLines` doit d'abord
découper sur U+0020 uniquement, sinon le joint NBSP est recoupé ; puis
`applyFrenchSpacing` avant mesure/découpe, `wrapBalancedHeadline` au
headline stage, marges optiques, tests de non-régression canvas stub).

### Vérification (hors-ligne, Node 24 + tsx, FFmpeg 9.1 Linux)

| Commande | Verdict | Sortie observée |
|---|---|---|
| `ttsCircuitBreakerFallback.test.ts` (patché) | VERIFIED | 11/11 pass ; test 11 échoue sur le handler d'origine (compteur 0 au lieu de 1) — défaut reproduit |
| `piper.test.ts` / `p39…` / `p43…` (patchés) | VERIFIED | 12/12, 3/3, 5/5 pass ; échecs reproduits avant correctif |
| `p41…` / `p42…` (patchés) | VERIFIED | 5/5, 4/4 pass ; échecs reproduits avant correctif (`[1590.2..1728]`, `2,75 %`) |
| `voxTextures.seededGrain.test.ts` + preuve 3a | VERIFIED | 15/15 pass (7 grain + 8 preuve) ; référentiels 32/32 |
| `openverseClient.test.ts` + `frenchTypography.test.ts` + `openverseRetryAfter.test.ts` | VERIFIED | 9/9, 22/22, 11/11 pass — total 42/42 |
| Sous-ensembles de non-régression (d)/(e) | VERIFIED | 167 tests, 161 passés, 6 échecs préexistants identifiés |
| Suite complète `src/lib/*.test.ts` | PENDING LOCAL VERIFICATION | Non terminée hors-ligne (journal perdu, blocage `topicTracker.test.ts`) — relancer sur Windows |
| `npx tsc --noEmit`, `oxlint`, `npm run build`, `npm install`, `qa-export.mjs` FFmpeg 8.1.1 | PENDING LOCAL VERIFICATION | Windows uniquement (`D:\AI-News-Studio\videofy_minimal`, Node v25.4.0) |

## Milestone 2 Part C — périmètre restant (2026-12-26)

Parent : `b82fc58f`. Poussés et vérifiés live :
`1a05617d` (audit), `7effe3aa` (typographie), `179bf4b4` (cockpit),
`b7ad41ee` (provenance 1e), puis `182709ce` (2a), `b39a9b24` (T8),
`202d6475` (1f), `6994d677` (T3), `657d6945` (T2), `0ab27ddc`
(T2-collision), `e91cfc31` / `fdd13606` / `a1ee38c9` / `63adabea` (T6),
`599e65ea` (T10) — séquençage : 1f → T3 → T2-collision → T6 → T10
(après T2), puis ce fichier. Tous les lots de la Partie C sont sur `main`.

### Décisions

| Sujet | Décision | Rationnel |
|---|---|---|
| Alignement `broadcastCraftAudit` / `69836d38` (`1a05617d`) | **(B)** — le contrôle P8 devient un contrôle de variété de famille de mise en scène (`graphique` vs `documentaire`) ; l'audit ne prédit plus aucune mise en page. `editionLayoutMode` supprimé de l'entrée (aucun appelant production ne le passait). | (A) — recopier le rendu exactement — rendait les deux contrôles constamment faux positifs (chaque plan partage la mise en page de l'édition) : c'était une suppression déguisée, qui perdait le signal de variété au niveau des familles. Le remède reste actionnable (alterner supports graphiques et plans documentaires). |
| Câblage typographie (`7effe3aa`) | Prérequis `wrapCanvasLines` sur U+0020 uniquement ; pilote = couverture (`coverFrame.ts`), pas le titre vidéo. | `drawHookTitleCard` n'existe pas sur `main` (vérifié : aucune occurrence de `hook` dans `kineticTypography.ts`). La couverture est la plus petite consommatrice contenue (feuille 495 lignes, zéro import). Changement voulu et visible : `Bravo\u202F!`, cap 5 mots sur mots réels (`Paris` survit). La feuille se re-coupait elle-même (`preventOrphan` / `wrapBalancedHeadline` / `fixOrphanLines` sur `/\s+/u`) — corrigé aux 4 sites. |
| Cockpit (`179bf4b4`) | Tranche additive opt-in (« Mode cockpit », défaut désactivé, session seule) : stepper Script → Sources → Accroche → Aperçu → File d'attente, pellicule QC, badges « À actualiser », cadre de recadrage croisé. | La zone sûre existait déjà (`PreviewOutput` + `getSafeZoneRect`) — étendue, non dupliquée. Aucun contrat de fraîcheur n'existait : `StaleInfo` défini ici, dérivation locale de secours en attendant le graphe. `VideofyPlayer` garde `currentTime` interne sans `onTimeUpdate` : pellicule statique + clic-défilement, pas de tête de lecture live. |
| Cache de segments + graphe (T2, `657d6945`) | Clé SHA-256 sur JSON canonique à clés triées ; LRU 64, persistance disque optionnelle désactivée par défaut ; graphe côté client (`src/lib/staleGraph.ts`, FNV-1a via `contentHash.ts`). Pilote : lot d'export segmenté (`videoExportRecorder.ts` — vérification avant rendu, `recordSegmentInputs` après remise). | Le serveur ne voit pas la voix par story (figée dans l'audio TTS) : approximation documentée, couverte côté serveur par l'empreinte d'approbation. TTS et single-pass écartés et justifiés. |
| File de lots reprise après crash (T3, `6994d677`) | Un fichier JSON par lot sous `<cwd>/data/batch-queue` (écriture temp + fsync + renommage) ; `running` ⇒ `queued` à la reprise, `done` jamais relancé (fichier vérifié sur disque), `failed` retenté si `attempts < 3`. Tous les appels journal best-effort (jamais d'échec d'export). | Le seul chemin de lot est l'export vidéo segmenté ; `TranscodeBatchSession` n'existait qu'en mémoire (TTL 15 min) et toute erreur détruisait la session. Suivi client (`batchId` persisté, `resumeBatchId`, `missingIndices`) = suivi ouvert. Préexistant : une erreur de segment détruit la session (reprise impossible après échec de segment). |
| P11 ClaimReview / IPTC (`b7ad41ee`) | `claimReviews` (schema.org, échelle 5 points + libellés français) + `iptc` (Media Topics + Digital Source Type, Hub 1.7) ; schéma v1 → v2 ; `c2paSigned: false` inchangé. | Additif, rétrocompatible. Aucune source de `claims`/`mediaTopics` branchée — champs optionnels, vides par défaut, jamais inventés. Dérivation par segment : IA → `trainedAlgorithmicMedia`, carte/graphique → `algorithmicMedia`, archive → `null` (jamais deviné). |
| `provenance.json` auto-joint (2a, `182709ce`) | Côté client (`DownloadModal.tsx`), pas côté serveur. | Le serveur ne voit jamais le manifeste (construit côté client) et le MP4 est diffusé depuis un répertoire temporaire supprimé après envoi : une écriture serveur serait du code mort. `downloadProvenanceSidecar()` ne lève jamais ; branché aux deux fins MP4 (certifié + brouillon). |
| Porte consultative `qa-export` (1f, `202d6475`) | `server/lib/exportQaGate.ts` (processus enfant `node scripts/qa-export.mjs`, délai 60 s) aux points CP-A (passe unique) et CP-B (finalisation multi-lots, brouillons inclus) ; résultat en en-têtes `X-Qa-Status` / `X-Qa-Reasons` + journal `[QA Export]` ; tout échec → `skipped`, export jamais bloqué. | Les routes MP4 n'ont pas de corps JSON : les en-têtes portent le verdict. `qa-export.mjs` appelle `main()` + `process.exit()` à l'import : non importable, d'où le processus enfant. CP-C (segment intermédiaire) et CP-D (MP3) hors périmètre. |
| Câblage normaliseur (T8, `b39a9b24`) | **GO** par la voie homologuée : `normalizeFrenchForTtsWithMap` émet la carte affichage → parlé ; `synthesizeSpeechServer` envoie `spokenText` aux 3 moteurs et ré-exprime les timings sur les jetons affichés (`realignSpokenTimingsToDisplay`, repli estimé sur l'affiché). Clé de cache inchangée (texte affiché). | Le câblage direct reste NO-GO (Part B). `ttsHandler.ts` n'appelle jamais `parsePronunciationText`/`alignTimedWordsToDisplay` (0 occurrence live) : le seul point de câblage est `synthesizeSpeechServer`. Le réalignement est un miroir local documenté : le serveur tourne sous `node` brut, alias `@/` irrésolu, donc `captionTextProcessor.ts` n'est pas importable. Divergence documentée : jeton mal formé `€3e` (ancien `trois eurose`, nouveau `€troisième` — les deux sans sens, aucun texte réel concerné). Branche Piper non exercée hors-ligne (même code de réalignement final que Kokoro, testé). |
| Fichiers morts (T6, `e91cfc31` / `fdd13606` / `a1ee38c9` / `63adabea`) | Supprimés, 4 fichiers : `src/lib/scriptEngine/frenchScriptDetox.ts`, `scripts/compare-export-duration.js`, `scripts/start-dev.js`, `eslint.config.js` (zéro référence vérifiée sur le miroir 367 fichiers + nouveaux fichiers Part C ; existence confirmée sur `main` avant suppression, absence confirmée après). | `api/` et `plugins/` **non supprimables** sur cette preuve (AGENTS.md l'interdit ; un test affirme leur existence ; le Dockerfile racine fait `COPY plugins`). `newsroom.ts` / `entityVaultProvenance.ts` gardés (importés par des tests). |
| Intégration cockpit ↔ graphe (T10, `599e65ea`) | Adaptateur `staleInfoFromGraph()` côté UI (`script` → `text`, ms → ISO, `null` conservé) ; `StaleInputKind` étendu (`sources`, `preset` + libellés « Sources », « Format ») ; graphe préféré aux deux sites d'appel, repli local sinon. | Les deux `StaleInfo` étaient incompatibles (vocabulaire + type d'horodatage). L'adaptateur vit côté UI : le vocabulaire d'affichage est une préoccupation UI, le graphe reste agnostique (`import type` uniquement, effacé à la compilation). `buildSegmentInputs` reproduit **exactement** l'approximation voix de l'enregistreur (`defaultVoice ?? meta.voice`) pour comparer à l'identique — à changer en tandem si l'enregistreur change. |
| Séquençage `transcodeHandler.ts` | 1f (+33) → T3 (+155, 14 hunks) → T2-collision (+83, import réinséré à la main : hunk #1 rejeté après 1f+T3, hunks #2/#3 appliqués). Total 2950 → 3221 CRLF, esbuild OK. | Trois pistes touchent le même fichier ; l'ordre est imposé par les contextes de patch. Le hunk #13 de T3 a appliqué avec fuzz 2 (bloc QA 1f adjacent) — contenu vérifié à la main, correct. |

### Incidents d'approbation (2026-12-26)

- 2a (~15:30 WAT) puis T8 (~16:20 WAT) : cartes d'approbation d'egress restées ~30 min sans réponse → `approval_expired`, action non effectuée. Relance-1 (~16:52 WAT, feu vert de l'utilisateur, présent) : 2a, T8 et 1f ont atterri (`182709ce`, `b39a9b24`, `202d6475`) ; la carte T3 a expiré (~30 min sans réponse). Relance-2 (~17:34 WAT) : la carte T3 a expiré une troisième fois, 0 lot sur 6. Troisième tentative (~18:09 WAT, utilisateur présent, poussée directe par l'agent principal) : T3 a atterri (`6994d677`), puis T2 (`657d6945`), T2-collision (`0ab27ddc`), T6 (4 suppressions : `e91cfc31`, `fdd13606`, `a1ee38c9`, `63adabea`) et T10 (`599e65ea`) dans la même session. Leçon : les cartes expirent quand l'utilisateur n'est pas en train de regarder ; pousser directement pendant qu'il est présent fonctionne.
- T10 dépendait de T2 sur `main` (`staleGraph.ts` absent sinon — les sites d'appel ne compilent pas) : séquençage respecté, T2 (`657d6945`) avant T10 (`599e65ea`).

### Suivis ouverts après Part C

- `resolveVoxGraphicProgress` : import manquant (`renderFrameAtTime.ts:81` vs appel `:1074–1076`, `ReferenceError` sur presets Vox) — non corrigé ici (hors périmètre des lots ; une ligne, à vérifier hors-ligne avant de pousser).
- `recordKokoroSuccess` : même défaut de succès périmé que le circuit Edge (Part B) — non corrigé.
- `broadcastCraftAudit.test.ts` legacy, test 1 (« zero directives ») déjà rouge sur `b82fc58f` (3 consignes émises, 0 attendues) — préexistant, non touché.
- `preventOrphan` non idempotent (appliquer une seule fois, au rendu) ; cas limite théorique de paire finale trop large (retour `false` de `renderCoverFrame`).
- Piste sous-titres / titre vidéo non câblée (typographie) : `lineTokens` (`kineticTypography` :278/:485/:692), compteurs de fenêtre, jetons du titre (:2016), `getSubtitleTokens` (`wordHighlight:33`) + contrainte d'ordre (`applyFrenchSpacing` **après** `parsePronunciationText`).
- Reprise client des lots (`batchId` persisté, `resumeBatchId`, `missingIndices`) ; conservation de session après erreur transitoire FFmpeg ; `onScreenHook` adaptateur beats → segments ; expéditeur `audioCueEvents` ; flux `chartData` P4 ; auto-attache `provenance.json` serveur impossible (voir 2a).
- `src/lib/broadcastCraftAudit.test.ts` test 1 rouge (voir ci-dessus) ; commentaire périmé `renderFrameAtTime.ts:1157–1159` corrigé dans `1a05617d`.

### Vérification Part C (hors-ligne, Node 24 + tsx, FFmpeg 9.1 Linux)

| Commande | Verdict | Sortie observée |
|---|---|---|
| Audit patché (`broadcastCraftAudit.test.ts`) | VERIFIED | 25/25 pass (coordinateur) |
| Typographie patchée (3 fichiers) | VERIFIED | 49/49 pass (coordinateur, sur ses copies patchées) |
| Cockpit (`cockpitStale.test.ts` + esbuild 12 fichiers) | VERIFIED | 24/24 pass ; 12/12 transpilent (coordinateur) |
| Provenance 1e (`provenanceManifest.test.ts`) | VERIFIED | 18/18 pass (coordinateur, fermeture live `aiActDisclosure.ts`) |
| Porte QA (`exportQaGate.test.ts`) + exécutions réelles `qa-export.mjs` | VERIFIED | 12/12 pass ; fixture FAIL (−21,8 LUFS) / PASS (−14 LUFS) ; pilote `fail`/`pass`/`skipped` corrects (coordinateur) |
| File de lots (`batchQueue.test.ts`) | VERIFIED | 21/21 pass (`node --test` et tsx) (coordinateur) |
| Cache + graphe (`segmentCache` / `staleGraph`, fermeture `contentHash.ts` live) | VERIFIED | 30/30 pass (17 + 13) (coordinateur) — ferme la réserve de la piste T2 (doublon de test) |
| Normaliseur (4 fichiers, copies patchées du coordinateur) | VERIFIED | 44/45 pass (37 normaliseur + 7 câblage) ; seul `p1cWordAlignment.test.ts` ne charge pas hors-ligne (résolution ESM `@/` du miroir `type: module` — limite du harnais, jamais exécuté hors-ligne par la piste non plus) |
| Intégration cockpit ↔ graphe (38 tests, fermeture `contentHash.ts` live) | VERIFIED | 51/51 pass (24 existants + 14 intégration + 13 graphe) (coordinateur) |
| `transcodeHandler.ts` combiné (1f + T3 + T2-collision) | VERIFIED | 2950 → 3221 CRLF, esbuild OK (coordinateur) |
| Suppressions T6 (re-vérification coordinateur sur miroir 367 fichiers) | VERIFIED | 4 fichiers : références nulles hors d'eux-mêmes ; 0 référence dans les nouveaux fichiers Part C |
| Suite complète `src/lib/*.test.ts` | PENDING LOCAL VERIFICATION | Non terminée hors-ligne (blocage `topicTracker.test.ts`) — relancer sur Windows |
| `npx tsc --noEmit`, `oxlint`, `npm run build`, `npm install`, `qa-export.mjs` FFmpeg 8.1.1, smoke cockpit navigateur, double-téléchargement 2a | PENDING LOCAL VERIFICATION | Windows uniquement (`D:\AI-News-Studio\videofy_minimal`, Node v25.4.0) |

## Milestone 2 Part D — erreurs TypeScript + suivis ouverts (2026-12-26)

Parent : `7d5a5e62`. 9 commits, poussés un par un et vérifiés live par le
coordinateur (diff d'un hunk par fichier, fins de ligne préservées) :
`ad2ad080` (piperTts), `0727914a` (scrapingHandler), `62f704a9`
(DownloadModal), `2caae0c0` (renderFrameAtTime), `00b40582`
(aiActDisclosure), `aa59bb51` (prosodyShaper), `73ae14f6` (topicTracker),
`9ecb38b5` (circuit Kokoro + test 12), `54636916` (`preventOrphan`
idempotent + 4 tests), puis ce fichier. Les 8 erreurs signalées par
l'utilisateur (`tsc --noEmit` / `npm run build` sur Windows) ont été
re-vérifiées à leur emplacement live avant chaque correctif — les numéros
de ligne du signalement avaient bougé depuis le HEAD de l'utilisateur.

### Les 8 erreurs TypeScript — emplacement live + correctif

| Erreur | Emplacement live | Cause réelle | Correctif (SHA) |
|---|---|---|---|
| TS2345 `PiperTtsError` | `piperTts.ts:516` (live :513–517) | Arguments inversés : `(message, 'PIPER_PROCESS_FAILED')` alors que le constructeur est `(code, message, statusCode = 503)` (:27–37). Les 24 autres sites d'appel ont le bon ordre. | Inversion des deux arguments (`ad2ad080`) |
| TS2741 `worldNewsQuotaState` | `scrapingHandler.ts:2018` (live :2020–2026) | Le littéral de réinitialisation dans `resetNewsDiscoveryCachesForTesting()` omet `exhaustedAt: number \| null` (type :742–749) — seul littéral incomplet. Effet réel en plus du type : un reset laissait un `exhaustedAt` périmé, faussant le contrôle de cooldown. | Ajout `exhaustedAt: null,` (`0727914a`) |
| TS2339 `fact.date` | `DownloadModal.tsx:419` (live :419) | `ExtractedFact` (`z.infer`, `ollamaClient.ts:703–715`) n'a que `fact/who/where/when/number` — pas de `date`. | Suppression de `|| fact.date` (`62f704a9`). Sans changement de comportement : `resolveTikTokMetadataFacts` replie déjà tout `item.date` persisté dans `when`. |
| TS7006 `segment` | `aiActDisclosure.ts:53` (live :53) | L'union `|| []` casse le typage contextuel du `.some()` : `segment` perd son type inféré. | Annotation `(segment: ProcessedManuscript["segments"][number])` (`00b40582`) |
| TS7006 `d` | `prosodyShaper.ts:157` (live :157) | Le callback de `replace(RegExp)` type ses paramètres après le premier en `...args: any[]`, donc `decPart` est `any` et `.map((d) => …)` ne type pas `d`. | Annotation `(d: string)` (`aa59bb51`) |
| TS2339 `episodeNumber` | `topicTracker.ts:426,428` | Cause **différente de l'hypothèse** : le narrowing fonctionne ; c'est le type déclaré (`Partial<TrackerItem>`, `episodeNumber?: number`) qui rend la branche chaîne morte (`never`). La branche est un comportement voulu (lignes importées JSON/CSV portant `"3"`), pas du code mort. | Élargissement du type d'entrée : `Omit<Partial<TrackerItem>, "episodeNumber"> & { title: string; episodeNumber?: number \| string }` — `Omit` nécessaire, sinon l'intersection se réduit à `number` (`73ae14f6`). Corps inchangé. |
| TS2552 `resolveVoxGraphicProgress` | `renderFrameAtTime.ts:1076` (live :1076) | Hypothèse **corrigée** : la fonction **existe** et est exportée (`voxTokens.ts:129–139`, signature identique à l'appel) — seul l'import manquait. Aucune implémentation créée (pas de doublon). | Ajout à l'import `voxTokens` existant, en position alphabétique (`2caae0c0`) |

Note de méthode : la recherche de code GitHub retourne 0 résultat pour ce
dépôt même pour des identifiants prouvés existants par lecture directe
(`resolveVoxGraphicProgress`, `batchId`, `hookVariants`) — index vide ou
périmé. L'existence a été établie par lecture directe du fichier, pas par
la recherche.

### Circuit Kokoro — ordonnancement causal (`9ecb38b5`)

Même défaut que le circuit Edge (Part B, `135746fe`), même forme de
correctif : `lastFailureSeq` + `kokoroAttemptSeq` dans l'état du circuit ;
`recordKokoroSuccess(now, attemptSeq)` ignore un succès en vol si le
circuit est ouvert ou si `attemptSeq <= lastFailureSeq` ; `recordKokoroFailure`
enregistre la séquence ; les 4 sites d'appel passent `nowFn(), attemptSeq`.
Applicable confirmé : la branche HTTP de `synthesizeWithKokoro` n'est pas
sérialisée par mutex (seule la branche Python l'est), donc un succès Kokoro
lent en vol pouvait remettre le compteur à zéro. Test 12 ajouté
(`ttsCircuitBreakerFallback.test.ts`), miroir du test 11 Edge : contrôle
négatif — le test 12 échoue sur le handler non patché (compteur 0 au lieu
de 1). Vérification par la piste : 12/12 pass (tsc 7.1.2 + tsx, Node 24,
hors-ligne).

### `preventOrphan` idempotent (`54636916`)

Garde ajoutée : si le dernier mot contient déjà U+00A0 (application
précédente, ou espacement français déjà présent — « Titre : », « 12 300 »),
la fonction renvoie les mots renormalisés sans recoller — sinon chaque
application mangeait un espace de plus vers la gauche
(« Le grand voyage » → « Le grand\u00A0voyage » → « Le\u00A0grand\u00A0voyage »).
Alternative rejetée : découper sur U+00A0 corrompt l'espacement français
(« Titre\u00A0: » → « Titre : »). 4 tests d'idempotence ajoutés (dont texte
déjà espacé U+202F/U+00A0 et dernier mot contenant déjà U+00A0).
Vérification par la piste : 29/29 pass (25 de base + 4 nouveaux).

### Suivis ouverts après Part C — statut vérifié live sur `main` @ `7d5a5e62` (Part D)

Vérification lecture seule (28 fichiers lus live) : les cinq suivis sont
**tous encore ouverts**. Un seul côté serveur existe déjà (reprise de lots).

| Suivi | Statut | Preuve (live `7d5a5e62`) |
|---|---|---|
| Typographie des sous-titres (U+202F/U+00A0 + anti-veuve) | Ouvert — moteur prêt, câblage absent | `frenchTypography.ts:41` (`applyFrenchSpacing`) n'a qu'un seul appelant production, la couverture (`coverFrame.ts:31`, `:120`, `:124`, `:289`). Zéro occurrence dans `kineticTypography.ts`, `renderFrameAtTime.ts`, `wordHighlight.ts`, `captionTextProcessor.ts`, `subtitleSidecar.ts`, `captionChunker.ts`. Prérequis en place (`wrapCanvasLines` découpe sur U+0020 uniquement, `kineticTypography.ts:73-83`). |
| Reprise client des lots (`batchId` persisté, `resumeBatchId`, `missingIndices`) | Ouvert côté client — serveur prêt | Serveur complet : `batchQueue.ts:548` `resumeJob`, `transcodeHandler.ts:1978` `restoreBatchSessionFromJournal`, `:2106` `resumeBatchId?`, `:2344-2351` réponse `{ batchId, resumed, receivedIndices, missingIndices }`. Client : `batchId` en `useRef` mémoire seule (`DownloadModal.tsx:211`, `:1086-1087`, `:1427-1428`), zéro `localStorage` / `sessionStorage`, zéro `resumeBatchId` / `missingIndices` envoyé ou lu. |
| `onScreenHook` adaptateur beats → segments | Ouvert — rendu prêt, persistance absente | Les beats portent `onScreenHook` (`pass2BroadcastScript.ts:16`, `:98` ; `schemas.ts:39`). `resolveHookTitleText` le lit en priorité 1 (`voxTokens.ts:109-122`) et la carte P1 est branchée (`renderFrameAtTime.ts:2295`, `:2891`). Mais `segmentSchema` n'a pas de champ `onScreenHook` (`types/index.ts:1440-1487` ; seul `hookVariants` y figure, `:1473`) et aucun code lu n'écrit `hookVariants`. L'adaptateur beats → segments lui-même n'a été localisé dans aucun fichier lu — à identifier avant d'écrire le correctif. |
| Expéditeur `audioCueEvents` côté éditeur | Ouvert — serveur prêt, envoi absent | Types et filtres prêts (`audioCues.ts:97`, `:134`, `:155`, `:183`) ; serveur consommateur complet (`transcodeHandler.ts:1036-1076`, `:550`, `:618`). Zéro occurrence de `audioCueEvents` dans tout le code client lu. `ExportAudioMixMetadata` (`videoExportRecorder.ts:207-212`) ne prévoit pas le champ, alors que les repères de transition voisins sont bien envoyés (`:1303`, `:1705-1715`). |
| Flux `chartData` P4 (barres / frise structurées) | Ouvert — rendu prêt, source absente | Les trois modèles sont dessinés (`voxChart.ts:566` barres, `:622` compteur, `:642` frise) mais l'adaptateur ne retourne que `kind: "counter"` (`:366-415`). Aucun champ `chartData` sur le segment ; `simple_chart` ne porte aucun nombre (`schemas.ts:30-36`) ; les nombres du ledger Pass 1 (`schemas.ts:13-17`) n'atteignent pas le rendu. Repli honnête confirmé : retour sur `keyStatCard` (P8), jamais de graphique inventé. |

Prochaines étapes (une ligne par suivi, sans implémentation) :

- **Typographie sous-titres :** dans `drawKineticSubtitles` (`kineticTypography.ts:105`), appliquer `applyFrenchSpacing` après `parsePronunciationText` (`:121`) et avant mesure/découpe, et passer les découpes `line.split(/\s+/u)` (`:278`, `:485`, `:692`, `:2016`) et `getSubtitleTokens` (`wordHighlight.ts:32`) sur U+0020 uniquement ; étendre ensuite `serializeSrt` / `serializeVtt` (`subtitleSidecar.ts:178` / `:197`).
- **Reprise client des lots :** persister `batchId` (+ `totalBatches`, `expectedTotalDuration`, `isDraft`) en `localStorage` dès la réponse de démarrage (`DownloadModal.tsx:1086`, `:1427`), envoyer `resumeBatchId` au démarrage, et ne rendre / renvoyer que `missingIndices` — ce qui exige une entrée « indices à rendre » dans `renderPreparedBatchesSequentially` (`videoExportRecorder.ts`, qui ne connaît aujourd'hui aucun `batchId`).
- **`onScreenHook` :** ajouter `onScreenHook: z.string().max(45).optional()` à `segmentSchema` (`types/index.ts:1473`), puis copier le `onScreenHook` du beat `HOOK` vers le premier segment et alimenter `hookVariants` depuis `script.hooks[].text` — dans l'adaptateur beats → segments, à localiser avant d'écrire le correctif (aucun fichier lu ne contient cette construction).
- **`audioCueEvents` :** ajouter le champ à `ExportAudioMixMetadata` (`videoExportRecorder.ts:207-212`, avec rebasage par lot comme `batchTransitionCues` en `:1705-1707`), puis ajouter la saisie des événements dans l'éditeur (`EditVideo.tsx` ou panneau de segment). Côté serveur, rien à changer.
- **`chartData` P4 :** étendre `pass2EvidenceBlockSchema` (`schemas.ts:30-36`) et `BroadcastScriptResult` (`pass2BroadcastScript.ts:27-33`) avec un `chartData` structuré optionnel (barres / points datés, chacun lié à un `claimId`, source et date obligatoires), le persister sur le segment, et l'accepter dans `VoxChartDirectorCueInput` (`voxChart.ts:341-349`) via `resolveVerifiedChartData` (`:166`). Le rendu n'a pas besoin de changer.

### Vérification Part D (hors-ligne, Node 24, tsc 7.1.2 + tsx)

| Commande | Verdict | Sortie observée |
|---|---|---|
| `ttsCircuitBreakerFallback.test.ts` (piste, copies patchées) | VERIFIED (piste) | 12/12 pass, dont test 12 (Kokoro) ; contrôle négatif : test 12 échoue sur le handler non patché |
| `frenchTypography.test.ts` (piste, copies patchées) | VERIFIED (piste) | 29/29 pass (25 de base + 4 idempotence) |
| `oxlint` sur les 7 fichiers touchés (piste) | VERIFIED (piste) | 0 avertissement / erreur |
| `tsc` sur les fermetures de handlers touchés (piste) | VERIFIED (piste) | 0 erreur ; seule erreur restante vue : `piperTts.ts:516` TS2345, autre item Part D, corrigé ensuite en `ad2ad080` |
| `npx tsc --noEmit` repo entier, hors-ligne | **NOT RUN — bloqué** | Le contenu du dépôt a échoué à un contrôle de risque d'exécution (scripts npm / hooks lefthook exécutables) : miroir non construit, `npm install` / `tsc` / `oxlint` / tests / `build` non exécutés hors-ligne sans feu vert explicite de l'utilisateur en mots simples (voir `~/workspace/agents/m2d/verify/BASELINE.md` §1). La liste complète des erreurs au-delà des 8 signalées est donc inconnue hors-ligne. |
| `npm run lint:oxlint` repo entier, hors-ligne | **NOT RUN — bloqué** | Même blocage (voir ci-dessus) |
| `npm run build`, hors-ligne | **NOT ATTEMPTED** | Même blocage ; exige de toute façon miroir complet + `node_modules` |
| Suites ciblées `tsx --test` (piper, p39, p41, p42, p43, openverseClient, batchQueue, exportQaGate, segmentCache, staleGraph, cockpitStaleGraph, ttsNormalizerWiring), hors-ligne | **NOT RUN — bloqué** | Même blocage ; fichiers de test confirmés présents à `7d5a5e62` (liste en BASELINE.md §4) |
| `npx tsc --noEmit`, `npm run lint:oxlint`, `npm run build`, suites ciblées, `qa-export.mjs` FFmpeg 8.1.1 | PENDING LOCAL VERIFICATION | Windows uniquement (`D:\AI-News-Studio\videofy_minimal`, Node v25.4.0) — c'est la seule confirmation complète des 8 correctifs |

Question en mots simples à poser à jacobe avant toute vérification hors-ligne
du dépôt (voir BASELINE.md §1) : le dépôt contient du code qui s'exécute à
l'installation / au build (scripts npm, hooks lefthook) ; la vérification
hors-ligne exige de le copier dans un dossier sandbox puis d'exécuter
`npm install`, `tsc`, `oxlint`, les suites de tests et le build — faut-il
aller de l'avant ?
