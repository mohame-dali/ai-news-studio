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
