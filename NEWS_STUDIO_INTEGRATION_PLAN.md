# News Production Studio Integration Plan (`NEWS_STUDIO_INTEGRATION_PLAN.md`)

**Document Type:** Strictly Read-Only Technical Audit & Integration Plan  
**Target Objective:** Evolve the existing AI News Studio (`mohame-dali/ai-news-studio`) into a personal **French Daily News Production Studio** for vertical 9:16 TikTok briefings (~5 stories per daily edition, France 24 / TF1 editorial rigor).  
**Repository Audited:** `/app/applet`  
**Date:** 2026-11-30  

---

## 1. Executive Summary

### What This Repository Actually Is Today
The codebase contains an already-functional, French-localized **Active Vite + React Studio** (`/src` + `/plugins`) alongside an unmounted **Legacy Upstream Monorepo** (`/cms`, `/player`, `/types`, `/api`, `/fetchers`) and orphan scaffolding (`/drizzle`, `/supabase`).

The active studio already solves several difficult prerequisites for a French daily news studio:
- **SSRF-hardened news scraping & RSS aggregation** (`/api/scrape-url`, `/api/fetch-rss`, `/api/news/trending`) with Readability + Cheerio extraction and French stopword deduplication.
- **Anti-hallucination two-stage French script generation** (`extractFactsWithOllama` -> section writer fed *only* extracted facts, never raw article text), plus strict TikTok metadata grounding (`assertMetadataGrounded`).
- **Editorial verification & RGPD/rights gating** (`EditorialWorkspace.tsx`, `editorialVerifier.ts`, `scriptFingerprint.ts`, `DownloadModal.tsx`) enforcing human visa approval, source comparison, blur regions, and rights logs.
- **French Neural TTS (`msedge-tts`) with word boundaries** (`viteTtsPlugin.ts`) and **H.264/AAC + EBU R128 MP4 transcoding** (`viteTranscodePlugin.ts`).

### Where the Gap Lies
Today, the active studio operates primarily as a **single-article news-to-clip tool**, not a **multi-story daily edition newsroom**:
1. **Newsroom Curation Is Too Narrow:** Only 3 regional categories (`france`, `europe`, `monde`) exist; `Economy`, `Technology`, and `Society` are missing; `StartPage.tsx` truncates trending stories to 5 cards and launches **1 story per project**; duplicate clustering discards the alternate articles' URLs/headlines/timestamps needed for multi-source verification; event date (`eventDate`) is not tracked separately from publication date (`pubDate`).
2. **Multi-Story Daily Edition Flow Is Incomplete:** Although `EditPage` supports multiple tabs (`SortableTabs`, `AddFetchedArticle`), there is no **Daily Edition Builder (~5 stories)**, no consistent edition **Intro / Story Transitions / Conclusion**, no explicit UI separation between **Verified Facts** and **Analysis / Impact**, and **a critical approval bug**: `PreviewOutput.tsx` and `DownloadModal.tsx` only check `tabs[0].editorialStatus`, bypassing approval checks on stories 2–5.
3. **Video Production Bypasses Remotion:** `@videofy/player` (`4.0.433`) and `cms/src/lib/remotionRender.ts` already exist with `<Intro>`, `<Outro>`, `<Wipe>`, Ken Burns, MapLibre maps, and server-side MP4 rendering, but are disconnected from Vite and contain specific bugs (`cssStringToReactStyle`, `MapComponent`, `VideoAsset`, monolithic audio assumption). Meanwhile, the active `videoExportRecorder.ts` duplicates rendering onto an HTML5 `<canvas>` in real time, renders maps as radar placeholders, ignores custom mic recordings (`customAudio`), and hardcodes one Edge-TTS voice (`fr-FR-DeniseNeural`).

### Core Strategic Recommendation
**Evolve incrementally—do not rewrite.** Preserve the working Vite + Node plugin runtime, anti-hallucination Ollama pipeline, Edge-TTS word-boundary sync, and FFmpeg EBU R128 normalization. Upgrade the front-of-funnel into a **Daily Edition Newsroom & Fact-Verification Desk**, fix the multi-tab approval bypass, incrementally repair and reconnect `@videofy/player` + server-side `@remotion/renderer` for TV-grade visuals (wipes, maps, charts, selective whiteboard explanations), and keep the Canvas + FFmpeg exporter as an instant fallback.

---

## 2. Current Architecture

### Dual-Stack Overview
1. **Active Runtime Stack (Port `3000` — Vite 8.3.5 + React 19.3.1)**
   - **Frontend SPA:** `/src/main.tsx`, `/src/App.tsx` (custom `history.pushState` routing across `/` and `/:generationId`, Ant Design 6, Tailwind CSS v4, Zustand `/src/state/globalState.ts`).
   - **Persistence:** Browser `localStorage` via `/src/lib/storage.ts` (`videofy_generations`, `videofy_projects`).
   - **Backend Middleware (`/plugins/*.ts` mounted in `/vite.config.ts` `configureServer`):**
     - `viteScrapingPlugin.ts`: `/api/scrape-url`, `/api/fetch-rss`, `/api/news/sources`, `/api/news/trending`
     - `viteTtsPlugin.ts`: `/api/tts`, `/api/tts/voices`, `/api/tts/health` (`msedge-tts`)
     - `viteMediaPlugin.ts`: `/api/media/openverse`, `/api/media/wikimedia`
     - `viteTranscodePlugin.ts`: `/api/transcode` (FFmpeg 4.4.2 + `ffprobe`)
     - Vite HTTP Proxy: `/api/ollama/*` -> `OLLAMA_BASE_URL || http://127.0.0.1:11434`

2. **Legacy / Disconnected Subsystems (Present in Repo, Not Wired to Vite Port `3000`)**
   - `/player` (`@videofy/player`): Complete Remotion `4.0.433` compositions (`RemotionRoot`, `Player`, `ArticlesSeries`, `ExternalDisplayArticle`, `ImageAnimation`, `VideoAsset`, `MapComponent`, `Intro`, `Outro`, `Wipe`, `Logo`, `BackgroundMusic`). Neither installed nor linked in root `/package.json`.
   - `/types` (`@videofy/types`): Zod contracts for manuscripts/configs; schema drifted from `/src/types/index.ts`.
   - `/cms`: Legacy Next.js 16 studio containing `src/lib/remotionRender.ts` (`@remotion/bundler` + `@remotion/renderer`) and `src/app/api/render/local/route.ts`.
   - `/api` & `/fetchers`: Python FastAPI (`:8001`, OpenAI + ElevenLabs + DETR hotspot worker) and Python CLI fetchers (`ap`, `reuters`, `web`). Per `AGENTS.md`, Python services are **not** bundled into the JS runtime.
   - `/drizzle/schema.ts` & `/supabase/`: Unused/empty database scaffolding. Also note `src/lib/ollama.server.ts` and `src/ai-gateway.types.ts` exist for hosted SSR/TanStack compatibility while active client calls hit `/api/ollama/*`.

### Active Data & Execution Flow
```text
[RSS Feeds / URL / Manual Text]
   └─► plugins/viteScrapingPlugin.ts (SSRF guard, Readability, JSDOM, French token dedupe)
   └─► StartPage.tsx -> rankNewsWithOllama (top 40 {id,title}) -> auto-sliced to 5 cards
   └─► Single-article start -> extractFactsWithOllama -> 4-section writer (facts-only prompt)
   └─► storage.ts (localStorage) -> EditPage.tsx (tabs[], segments[], media, blurRegions)
   └─► EditorialWorkspace.tsx (source split-view, editorialVerifier, scriptFingerprint, human visa)
   └─► VideofyPlayer.tsx (DOM/CSS + Edge-TTS + AudioContext ducking)
   └─► DownloadModal.tsx -> videoExportRecorder.ts (30fps Canvas + MediaRecorder) -> /api/transcode (FFmpeg H.264/AAC + loudnorm)
```

---

## 3. Existing Functionality Assessment

| Capability | Status | Key Files | Evidence & Actual Behavior |
|---|---|---|---|
| **URL & RSS Scraping + SSRF Security** | **Working** | `plugins/viteScrapingPlugin.ts`, `src/config/newsSources.json`, `src/lib/newsroom.ts` | Validates HTTPS, blocks private IPs (`ipaddr.js`), checks redirects, parses via Readability + JSDOM + Cheerio fallback. Note: `france24-fr` RSS frequently returns HTTP 403 from datacenter IPs; `customSources` in `viteScrapingPlugin.ts` are in-memory only and lost on server restart. |
| **Duplicate Story Grouping** | **Partial** | `plugins/viteScrapingPlugin.ts:95-145`, `src/lib/newsroom.ts:138-181` | Two separate token-overlap implementations exist (`0.40` threshold in Vite plugin vs `0.65` in `newsroom.ts`). `viteScrapingPlugin.ts` retains only `relatedSources: string[]` (publisher names) and discards the duplicate articles' URLs, headlines, and `pubDate`s. |
| **AI News Ranking** | **Working (with Ollama) / Broken Offline Fallback** | `src/services/ollamaClient.ts:261-376`, `src/components/StartPage/StartPage.tsx:167-214` | Sends only `{ id, title }` for top 40 stories, validates IDs (`ignoreUnknownRankingIds`), boosts multi-source stories, caps 2 per category (`france`, `europe`, `monde`), caps total at 5. **Bug:** `rankNewsWithOllama` calls `assertOllamaRunning()` and throws before `fallbackRanking()` in `ollamaClient.ts` can run, though `StartPage.tsx` catches and degrades to raw trending slice. |
| **Two-Stage Anti-Hallucination Script Engine** | **Working (needs Ollama) / Incomplete Section Wiring** | `src/lib/articleGenerator.ts`, `src/services/ollamaClient.ts`, `src/lib/sectionedScript.ts`, `src/lib/editorialRules.ts` | Stage 1 extracts 5–8 structured facts (`fact`, `who`, `where`, `when`, `number`); Stage 2 writes sections strictly from `facts[]` (never raw article text), enforcing <=12 words/sentence and `validateHookCandidate`. **Gap:** `articleGenerator.ts:315-320` hardcodes 4 sections (`accroche`, `faits_cles`, `impact`, `suite`), ignoring `sectionedScript.ts`'s 5th `contexte` section and ignoring `durationOption` (`court`/`standard`/`long`). Extracted `facts[]` are discarded after script creation instead of stored for fact-checking. |
| **Multi-Story Tabs (`tabs[]`)** | **Partial** | `src/components/EditPage/EditPage.tsx`, `SortableTabs.tsx`, `AddFetchedArticle.tsx` | Users can manually append extra scraped stories as tabs inside `EditPage`, drag-reorder tabs, and edit segments per tab. However, `StartPage` only creates single-tab projects, and there is no Edition Intro, inter-story transition/wipe, or Edition Outro. |
| **Editorial Fact Verification & Human Approval** | **Working (Single Tab) / Broken (Multi-Tab)** | `src/components/EditPage/EditorialWorkspace.tsx`, `src/lib/editorialVerifier.ts`, `src/lib/scriptFingerprint.ts`, `PreviewOutput.tsx`, `DownloadModal.tsx` | Split-screen read-only source dispatch + search, heuristic number/date/quote verifier, revision history, and fingerprint invalidation on edits (`EditPage.tsx:106-116`). **Critical Bug:** `PreviewOutput.tsx:34` and `DownloadModal.tsx:134` read `tabs[0]?.editorialStatus` only—tabs `1..N` can be unapproved (`imported`) and still export! |
| **Media Search, Upload & RGPD Rights** | **Partial** | `plugins/viteMediaPlugin.ts`, `src/services/mediaService.ts`, `EditImage.tsx`, `EditConfig.tsx`, `DownloadModal.tsx` | Openverse + Wikimedia search preserves author/license/URL. `EditImage` supports face/plate `blurRegions`. `DownloadModal` enforces `licenseValidated` and exports an audit JSON. **Bugs:** `EditConfig.tsx:107-117` image upload only displays a placeholder toast (`return false`); `AudioRecorder.tsx` saves `blob:` URLs that break across reloads and computes `length` in kilobytes (`size / 1000`), not seconds. |
| **French TTS & Narration** | **Working (Hardcoded Voice)** | `plugins/viteTtsPlugin.ts`, `src/services/ttsService.ts`, `VideofyPlayer.tsx`, `videoExportRecorder.ts` | `msedge-tts` provides 4 French voices (`Denise`, `Henri`, `Eloise`, `Remy`) + word-level timestamps (`WordBoundary`). **Gaps:** All callers hardcode `"fr-FR-DeniseNeural"`; `customAudio` from `AudioRecorder` is ignored by active player/exporter; `manuscriptProcessor.ts` pre-guesses durations (`words * 0.42`) before real TTS audio length is known; `constants.ts` claims `"piper"` default even though Piper/Kokoro do not exist. |
| **Preview & Video Export** | **Working (Canvas Fallback) / Remotion Disconnected** | `VideofyPlayer.tsx`, `videoExportRecorder.ts`, `plugins/viteTranscodePlugin.ts`, `player/`, `cms/src/lib/remotionRender.ts` | Active Canvas + `MediaRecorder` + FFmpeg (`loudnorm=I=-14:LRA=7:TP=-1`) produces valid 9:16 H.264/AAC MP4s, **except** OSM maps export as radar circles, real-time capture breaks if browser tab is backgrounded, and there are no wipes/charts/whiteboards. `@videofy/player` + `remotionRender.ts` are ready to repair and integrate. |
| **Legacy Stack (`cms/`, `api/`, `fetchers/`)** | **Disconnected / Legacy** | `cms/`, `api/`, `fetchers/` | Python FastAPI (`:8001`), Next.js `cms/`, and Python fetchers are unused by active Vite port `3000`. |

---

## 4. Newsroom Gap Analysis

Evaluating the existing system directly against the 8 required French daily newsroom capabilities:

1. **RSS and News Source Collection**
   - *Exists:* `viteScrapingPlugin.ts` parses RSS 2.0 & Atom (`fast-xml-parser`) and scrapes full articles via Readability/JSDOM. `newsSources.json` ships 6 French feeds (`Le Monde`, `BFMTV`, `Google News FR`, `Toute l'Europe`, `Le Monde International`, `France 24`).
   - *Missing:* Persistent storage for user-added RSS sources (currently `customSources` vanishes on Vite restart); reliable feeds covering **Economy**, **Technology**, and **Society** (e.g., *Les Échos*, *La Tribune*, *INSEE/Banque de France* feeds, *Numerama*/*Next*/*CNIL*, *Vie-publique.fr*/*AFP/Franceinfo Société*); replacement/mirror handling for `france24-fr` 403 errors; feed health status indicators (last fetched timestamp, HTTP failure state).

2. **News Categorization (`France`, `Europe`, `International`, `Économie`, `Technologie`, `Société`)**
   - *Exists:* `NewsItem.category` and `rankNewsWithOllama` strictly enforce 3 values: `"france" | "europe" | "monde"`. `newsSources.json` maps feeds only to those 3 keys.
   - *Missing:* Support for the full 6-category French taxonomy (`france`, `europe`, `international`, `economie`, `technologie`, `societe`), multi-tag / primary-category assignment (e.g., a French tech regulation story tagged primary `technologie` + geographic scope `france`/`europe`), and category filter tabs in the Newsroom Curation Desk.

3. **Duplicate Detection & Multi-Source Clustering**
   - *Exists:* `groupSimilarNews` (`viteScrapingPlugin.ts`) and `groupNews` (`newsroom.ts`) cluster articles with overlapping French-normalized headline tokens and compute `sourceCount`.
   - *Missing:* Retaining the **cluster members** (`clusterArticles: { title, url, source, pubDate, snippet }[]`) instead of collapsing them to `source names only`. French TF/TF-IDF or bigram + named-entity weighting (plus `0.40` vs `0.65` threshold unification) so two stories sharing generic words ("France", "gouvernement", "nouveau") do not falsely merge while identical stories with paraphrased headlines do.

4. **News Ranking and Prioritization (Relevant to French Citizens)**
   - *Exists:* Ollama ranks `{ id, title }` 1–10 with a brief reason; multi-source bonus `(sourceCount - 1) * 0.75`; deterministic fallback by `sourceCount` + recency.
   - *Missing:* Configurable **French citizen editorial rubric** in ranking prompts (purchasing power/economy, public services/laws, European decisions affecting France, major tech/AI/cyber risks, international crises with French/EU stakes); recency decay (e.g., <24h vs >48h); ability for the human editor to override AI scores, pin stories, or exclude irrelevant items.

5. **Original Source Tracking & Multi-Source Corroboration**
   - *Exists:* `ArticleSourceData` stores `url`, `publisher`, `author`, `pubdate`, `importedAt`, `fetcherId`, and full `content`.
   - *Missing:* Aggregator unwrapping (resolving `news.google.com/rss/articles/...` links cleanly when possible or flagging aggregator origin vs primary publisher), storing **secondary corroborating URLs** from duplicate clusters inside `ArticleSourceData` (`corroboratingSources[]`), and displaying clickable source links + publisher metadata side-by-side during verification.

6. **Publication Date (`pubDate`) and Event Date (`eventDate`) Tracking**
   - *Exists:* `pubdate` is captured by `scrape-url` and `fetch-rss`.
   - *Missing:* Extraction and explicit display of **`eventDate`** (when the actual event occurred or enters into force, e.g., *"Adopté le 28 novembre"*, *"Entrée en vigueur le 1er janvier"*) distinct from article `pubDate`, preventing old recycled articles or historical anniversaries from masquerading as breaking news. Freshness warnings if `pubDate` > 36 hours old or `eventDate` differs significantly from `pubDate`.

7. **Manual News Selection & Daily Edition Assembly**
   - *Exists:* Single-card click on `StartPage` creates a 1-story project; `AddFetchedArticle` allows appending another URL inside `EditPage`.
   - *Missing:* A **Newsroom Curation Queue** showing all 20–40 deduplicated stories across the 6 categories with checkboxes/selection tray ("Sélection du jour : 3/5 sujets"), category balance indicator, drag-ordering of story priority (#1 Headline -> #5 Closing story), and one-click **"Créer l'édition du jour"** generating all selected stories into one multi-tab edition project.

8. **Editorial Review and Approval**
   - *Exists:* `EditorialWorkspace.tsx` + `editorialVerifier.ts` + `scriptFingerprint.ts` implement strong single-story review, change tracking, and export lock.
   - *Missing:* **Edition-level status rollup** (every story tab `0..N-1` plus the edition Intro/Outro must be `approved` before export), explicit **Fact vs Analysis/Impact** verification cards showing which extracted `facts[]` anchor each script segment, and **post-render final video approval** ("Bon à diffuser TikTok") before marking an edition ready to publish.

---

## 5. Editorial Workflow Design

The studio should guide a single operator cleanly from morning news scan to an approved 9:16 daily briefing (`~60–120 seconds`, ~5 stories) without sacrificing journalistic verification.

### End-to-End 7-Stage Daily Briefing Workflow

```text
[1. Collecte & Tri] ──► [2. Sélection Édition (~5 sujets)] ──► [3. Rédaction Factuelle]
                                                                       │
[7. Validation Vidéo] ◄── [6. Production Visuelle & Voix] ◄── [4. Révision Humaine & Visa]
                                                                       ▲
                                              (Toute modification invalide le visa)
```

#### Stage 1: Daily Collection & Deduplication (Newsroom Desk)
- Operator opens `/` (**Salle de Rédaction**), triggering `/api/news/trending` across curated French RSS feeds across all 6 categories (`France`, `Europe`, `International`, `Économie`, `Technologie`, `Société`).
- Duplicate stories are clustered cleanly, retaining **all source URLs, titles, and timestamps** in each cluster (`clusterArticles[]`), showing a multi-source badge (e.g., *Corroboré par 3 médias : Le Monde, BFMTV, Franceinfo*).
- Each item displays **two dates clearly**: `Publié le` (`pubDate`) and `Fait daté du` (`eventDate` if detected, or flagged `"À confirmer"`).

#### Stage 2: Human News Selection & Edition Assembly (~5 Stories)
- AI ranking suggests top candidates using the French citizen priority rubric, **but never auto-locks the edition**.
- Operator filters by the 6 categories, inspects multi-source links/snippets, and checks ~5 stories (recommended 4–6) into the **Édition du jour** tray, ordering them (Story 1 = *À la une*, Stories 2–5 = *France / Europe / Éco / Tech / Société / Monde*).
- Operator configures **Edition Metadata**: Edition Date, Anchor Greeting/Intro preset, Edition Conclusion preset, Target Tone (*Factuel JT*), and Narration Voice.

#### Stage 3: Source Extraction & Structured French Script Generation
For each selected story:
1. Full article text is scraped (or pasted if paywalled) and **saved verbatim** in `tab.sourceArticle`.
2. **Stage 1 AI (`extractFactsWithOllama`)** extracts `5–8` verifiable atomic facts (`fact`, `who`, `where`, `when`, `number`, `isUncertain`, `sourceQuote`) **and attempts to extract `eventDate`**. Extracted facts are **persisted** on `tab.extractedFacts` (currently discarded!).
3. **Stage 2 AI (`sectionedScript` / `articleGenerator`)** drafts strictly from `extractedFacts` using a natural, spoken French broadcast cadence (short sentences <= 12 words, France 24 / TF1 clarity):
   - **Accroche** (`accroche` — category: `headline`): Factual hook naming the concrete stake without clickbait.
   - **Faits vérifiés** (`faits_cles` — category: `fact`): What happened, who, where, when, exact verified figures.
   - **Contexte / Impact citoyen** (`contexte` / `impact` — category: `analysis`): Clearly labeled as *Analyse & Impact* rather than raw fact, still grounded in extracted evidence.
4. **Edition Bookends (Consistent Structure):**
   - **Intro d'édition (`introTab` / `editionIntro`)**: Standard daily greeting + top headlines tease (*"Bonjour, voici l'essentiel de l'actualité de ce [date] : [sujet 1], [sujet 2]..."*).
   - **Inter-story Transition (`Wipe` + Title Card)**: Short visual bumper + lower-third category badge (*ÉCONOMIE*, *EUROPE*, etc.).
   - **Conclusion d'édition (`editionOutro`)**: Neutral sign-off (*"C'était votre point d'actualité du jour. Retrouvez les sources vérifiées en description."*).

#### Stage 4: Editorial Review, Fact/Analysis Separation & Attribution
Inside `EditorialWorkspace.tsx` (upgraded for multi-story editions):
- Left pane: Read-only `sourceArticle` + clickable **original URL** + **corroborating cluster URLs** + `pubDate` / `eventDate` verification + **Extracted Facts Checklist** (`who`, `when`, `where`, `number`).
- Right pane: Story tabs (`Intro`, `1..5`, `Outro`), each segment tagged explicitly with an editorial badge:
  - `FAIT VÉRIFIÉ` (requires direct grounding in `sourceArticle` / `extractedFacts`)
  - `ANALYSE / IMPACT` (contextual explanation / citizen stake, visually & editorially distinguished)
  - `HABILLAGE` (edition intro/outro/transition)
- Mandatory attribution (`tab.attributionLine`, e.g., *"Source : Le Monde / AFP — [pubDate]"*) compiled automatically into both on-screen credit (`PhotoCredits` / lower-third) and TikTok caption description.
- **Strict Multi-Tab Approval Gate:** Every story tab `0..N-1` (and edition intro/outro) must pass `verifyScriptAgainstSource` and receive explicit human approval (`editorialStatus === "approved"`). Any text edit on *any* tab invalidates that tab's approval fingerprint immediately.

#### Stage 5: Voice, Visuals & Subtitles Production
- Operator selects French Edge-TTS voice (`Denise`, `Henri`, `Éloïse`, `Rémy`) or uploads/records custom narration (`customAudio` with fixed duration calculation).
- Visuals per segment support:
  - **Photos / Videos** (Openverse, Wikimedia, or persisted local upload) with Ken Burns presets + `hotspot` + **RGPD `blurRegions`** + `licenseValidated` confirmation.
  - **Maps** (`OpenStreetMap` / MapLibre coordinates with zoom/bearing).
  - **Data / Charts / Statistics** (`graphicMode` evolved into structured data cards / animated charts).
  - **Selective Whiteboard Explainers** (optional segment template for complex mechanisms like inflation, European directives, or energy policy).
- Pre-synthesize TTS **before** timeline finalization so `segment.start` / `segment.end` match **exact audio duration** rather than `words * 0.42` guesses—eliminating audio clipping or awkward silence.

#### Stage 6 & 7: Rendering & Pre-Publish Final Video Review
- Export renders a **single continuous vertical 9:16 (1080×1920) MP4** containing Intro -> Story 1 -> Wipe -> Story 2 -> ... -> Story 5 -> Outro, with EBU R128 loudness normalization (`-14 LUFS`) and dynamic music ducking.
- **New Pre-Publish Video Review Step (`videoApproval`):** Inside `DownloadModal` (or a dedicated Review tab), the operator watches the actual rendered MP4 inside an HTML `<video controls>` player, checks audio sync, subtitle legibility in TikTok safe zones (avoiding bottom 20% caption zone & right-side like/comment icons), and clicks **"Approuver la vidéo finale pour TikTok"** before final download / export package (`.mp4` + TikTok description with sources + legal rights JSON).

---

## 6. Video Production Integration

### Concrete Assessment of Existing Remotion Code vs Active Vite Player
The repository already holds a well-structured Remotion 4.0.433 package (`/player`) and server render logic (`/cms/src/lib/remotionRender.ts`), while `/src` runs a custom DOM player (`VideofyPlayer.tsx`) and real-time Canvas recorder (`videoExportRecorder.ts`).

| Feature | Active Vite (`VideofyPlayer` + `videoExportRecorder`) | Legacy `@videofy/player` + `remotionRender.ts` | Target Integration Strategy |
|---|---|---|---|
| **Vertical 9:16 TikTok Composition** | CSS `aspect-ratio` + `1080×1920` canvas | `<Composition id="ArticlesSeries" width={1080} height={1920}>` | **Adopt `@videofy/player`** (`ArticlesSeries`) as canonical timeline composition. |
| **Intro / Outro / Inter-Story Wipes** | **Missing** | **Implemented** (`Intro.tsx`, `Outro.tsx`, `Wipe.tsx`, negative `<Series.Sequence offset>`) + `.webm` assets in `/public/intro_outro_wipes/` | **Repair asset paths** (point `brands/french-news.json` directly to `/intro_outro_wipes/*.webm` served by Vite `/public/`) and wire into daily editions. |
| **Headlines & Word-Highlight Subtitles** | **Working** (`wordHighlight.ts` + Edge-TTS `wordBoundaries`, `#FFE500` karaoke) | Basic static multi-line `<Text>` only (no word highlight or `[phonetic]` strip) | **Port `wordHighlight.ts` + `parsePronunciationText` into `@videofy/player`'s `Text.tsx`**, adding TikTok safe-zone padding and category lower-thirds (*FRANCE*, *EUROPE*, *ÉCONOMIE*). |
| **Ken Burns + Focal Point + RGPD Blur** | Ken Burns + `blurRegions` + `hotspot` | `ImageAnimation.tsx` (`makeTransform`) + `getHotspot.ts` (**missing `blurRegions` & `x_norm` fallback**) | **Keep `ImageAnimation`**, add `blurRegions` overlay + `x_norm`/`y_norm` fallback + fix `ExternalDisplayArticle.tsx:185` duration prop. |
| **Video Clips** | HTML `<video>` + canvas draw | `VideoAsset.tsx` (**buggy `volume={100}`, uses `<Video>` not `<OffthreadVideo>`**) | **Repair `VideoAsset.tsx`** (`volume={hasText ? 0 : 1}`, use `<OffthreadVideo>` for frame-accurate headless renders, clamp `startFrom`/`endAt`, add `blurRegions`). |
| **Animated Maps** | **Broken in Export** (OSM `<iframe>` cannot draw to `<canvas>`; exports radar circle) | `MapComponent.tsx` (`maplibre-gl`, **high timeout risk**: per-frame `delayRender` + `stillFrames===0` crash + `demotiles.maplibre.org` dependency) | **Stabilize `MapComponent.tsx`**: throttle/guard `delayRender`, add `extrapolateLeft: "clamp"`, read `config.colors.map.marker`, and provide a clean static vector/OSM-tile SVG fallback if WebGL is unavailable in headless Chromium. |
| **Charts, Infographics & Whiteboard** | Inline `graphicMode` (`number`/`quote` KPI card only) | **Missing** (single media dispatcher only) | **Add a `SceneTemplate` dispatcher** inside `ExternalDisplayArticle.tsx`: `"media"` (default), `"stat_card"`, `"chart"` (bar/line/comparison via declarative SVG + `interpolate`), `"timeline"`, and `"whiteboard"` (selective `@remotion/paths` `evolvePath` stroke-reveal). |
| **Audio, Ducking & Voice Selection** | Edge-TTS per segment + WebAudio ducking (`audioDucking.ts`), voice hardcoded `Denise`, ignores `customAudio` | Monolithic `meta.audio.src` OR `customAudio` (`ExternalDisplayArticle.tsx:203`), flat `<BackgroundMusic>` (no ducking), `getAssetUrl` breaks `blob:` | **Create an adapter** injecting Edge-TTS `data:audio/mp3;base64,...` (or fixed `customAudio`) per segment with true measured duration, add frame-based `volume={(f) => ...}` ducking on `<BackgroundMusic>`, fix `getAssetUrl` for `blob:`, and expose a **French Voice Selector**. |
| **Rendering Pipeline** | Real-time Browser Canvas `MediaRecorder` -> `/api/transcode` (FFmpeg H.264 + `loudnorm`) | Server-side `@remotion/bundler` + `@remotion/renderer` (`renderMedia` MP4) in `cms/src/lib/remotionRender.ts` | **Port `remotionRender.ts`** to a Vite/Node endpoint (`/api/render/remotion`) producing deterministic 1080×1920 MP4 + FFmpeg `loudnorm` post-pass; **keep Canvas+FFmpeg as fallback** if Chromium/WebGL is missing on a host machine. |

### Known Bugs in `/player` & `/types` That Must Be Fixed During Integration
1. `player/src/utils/cssStringToReactStyle.ts`: `rule.split(":")` breaks URLs with `https://`; dead ternary `value.endsWith("px") ? numericValue : numericValue` turns `"15%"` into `15` (`15px`).
2. `player/src/RemotionRoot.tsx`: `initialTotalDuration = 0` causes static validation error if `durationInFrames` is `< 1`.
3. `player/src/Player.tsx`: `Props` omits `backgroundMusic` and `disabledLogo`.
4. `player/src/Sequence/ExternalDisplayArticle.tsx`: `volume={hasText ? 0 : 100}` (Remotion expects `0..1`), `durationInFrames` on `ImageAnimation` ignores `segmentDurationSeconds`, and expects single `meta.audio.src`.
5. `player/src/Components/Map/MapComponent.tsx`: Per-frame `delayRender` + `"idle"` listener hangs headless renders; `stillFrames` interpolation lacks clamp; missing `maplibre-gl` in `player/package.json`.
6. `player/src/utils/getAssetUrl.ts`: Prepends `baseUrl/` onto `blob:` URLs.
7. `types/package.json` & `types/src/*.ts`: Incorrect runtime deps (`@remotion/bundler`, `sharp`, `axios`) and strict Zod `.url()` / `id: number` checks incompatible with active `src/types/index.ts`.

---

## 7. Recommended Architecture

To keep the studio maintainable for a single developer while delivering TV-grade daily TikTok briefings, adopt a **Single-Host Vite + Node Middleware Architecture** with a **Unified Composition Layer**:

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                   ACTIVE REACT + VITE FRONTEND (Port 3000)                 │
│                                                                            │
│  1. NewsroomDesk (/)            2. DailyEditionEditor (/:id)               │
│     • 6-Category RSS Filter        • Story Tabs: Intro + 1..5 + Outro      │
│     • Cluster / Multi-Source       • Fact vs Analysis Segment Tags         │
│     • pubDate vs eventDate         • Extracted Facts + Multi-Source Check  │
│     • Edition Selection Tray       • French Voice Selector + Audio/Media   │
│                                    • Multi-Tab Approval Lock + Safe Zones  │
│                                                                            │
│  3. Unified Preview & Review                                               │
│     • @videofy/player <Player> (with VideofyPlayer fallback switch)        │
│     • Pre-Publish Final MP4 Video Review Gate                              │
└───────────────┬────────────────────────────────────────┬───────────────────┘
                │ HTTP (/api/*)                          │ IndexedDB / JSON
                ▼                                        ▼
┌─────────────────────────────────────────┐   ┌──────────────────────────────┐
│     NODE / VITE API LAYER (plugins/)    │   │   LOCAL PERSISTENCE LAYER    │
│                                         │   │                              │
│ • viteScrapingPlugin.ts (RSS + Scrape)  │   │ • Project & Edition Metadata │
│   + JSON persistent custom feeds        │   │   (localStorage + IndexedDB  │
│ • viteTtsPlugin.ts (Edge-TTS + voices)  │   │    for base64 audio/images)  │
│ • viteMediaPlugin.ts (Openverse/Wiki    │   └──────────────────────────────┘
│   + /api/uploadAsset local persistence) │
│ • /api/ollama/* (Local Ollama / Gateway)│
│ • viteRenderPlugin.ts (New)             │
│   └─ @remotion/bundler + renderer       │
│      targeting player/src/studio-index  │
│ • viteTranscodePlugin.ts (FFmpeg H.264  │
│   + EBU R128 loudnorm, kept as fallback)│
└─────────────────────────────────────────┘
```

### Key Architectural Decisions
1. **No Python Runtime & No Dual Next.js Server:** Keep everything in TypeScript under Vite + Node plugins (matching `AGENTS.md` guidance against bundling Python services). Legacy `/cms`, `/api`, and `/fetchers` remain untouched reference code until removed later if desired.
2. **One Canonical Schema Adapter (`remotionAdapter.ts`):** Do not rewrite `src/state/globalState.ts` around legacy `@videofy/types`. Keep `src/types/index.ts` as the UI/Edition state model and map cleanly from `GenerationRecord` -> `@videofy/player` `inputProps` via a pure adapter function.
3. **Move Large Binary Media Out of `localStorage`:** Multi-story editions (5 stories × ~4 segments + uploaded images + audio recordings/TTS) will exceed browser `localStorage`'s ~5–10 MB limit. Store JSON project/edition structure in `localStorage` (or filesystem `/projects/` via Node plugin / IndexedDB) and persist uploaded images/audio via a small local `/api/uploadAsset` plugin or IndexedDB blob store.
4. **Dual-Engine Video Export Safety:** Make `@remotion/renderer` (with FFmpeg `loudnorm` post-processing) the primary high-quality exporter for TV wipes, maps, charts, and whiteboard scenes, while preserving `videoExportRecorder.ts` + `/api/transcode` as a toggleable fallback if headless Chromium fails in restricted environments.

---

## 8. File-Level Implementation Plan

### A. Keep Unchanged (Preserve Working Behavior)
- `plugins/viteMediaPlugin.ts` (Openverse/Wikimedia search proxies)
- `plugins/viteTranscodePlugin.ts` (FFmpeg H.264/AAC + `loudnorm` pipeline, used for fallback & final loudness pass)
- `src/lib/editorialRules.ts` (hook validation & sensitive topic rules)
- `src/lib/audioDucking.ts` & `src/lib/wordHighlight.ts` (reuse logic directly inside Remotion components)
- `src/services/videoExportRecorder.ts` (keep as fallback exporter)
- `player/src/utils/calculateCameraMovement.ts`, `player/src/Components/ArticleProgress.tsx`, `player/src/Sequence/Assets/{Intro,Outro,Wipe,ReporterVideo}.tsx` (already complete)

### B. Extend / Repair (Existing Files)
- **`src/types/index.ts`**: Add `NewsCategory` (`"france" | "europe" | "international" | "economie" | "technologie" | "societe"`), `ClusterArticle`, `eventDate`, `ExtractedFact`, `SegmentEditorialRole` (`"headline" | "fact" | "analysis" | "transition" | "intro" | "outro"`), `EditionMetadata` (date, intro/outro presets, voiceId, `finalVideoApproved`), `SceneTemplateType` (`"media" | "stat_card" | "chart" | "timeline" | "whiteboard"`), and optional `whiteboard` / `chart` payloads.
- **`src/config/newsSources.json`**: Add curated French feeds across `economie`, `technologie`, and `societe`; mark/replace flaky `france24-fr` 403 feeds cleanly.
- **`plugins/viteScrapingPlugin.ts` & `src/lib/newsroom.ts`**:
  - Unify deduplication threshold/scoring and preserve `clusterArticles[]` (URL, title, publisher, `pubDate`) on grouped `NewsItem`s.
  - Persist `customSources` to a local JSON file (e.g., `data/custom-sources.json` or `.newsroom-sources.json`) instead of ephemeral memory.
  - Support category mapping across all 6 categories and basic `eventDate` extraction from article metadata / French date patterns.
- **`src/services/ollamaClient.ts`**:
  - Update `rankNewsWithOllama` to support all 6 categories, include French citizen relevance criteria, and smoothly fall back to `fallbackRanking()` when Ollama is offline rather than failing early.
  - Extend `extractFactsWithOllama` to return `eventDate` and uncertainty flags; expose a new `buildEditionIntroOutro(stories)` prompt strictly grounded on approved story headlines/facts.
- **`src/lib/articleGenerator.ts` & `src/lib/sectionedScript.ts`**:
  - Unify `articleGenerator.ts` and `sectionedScript.ts` so `accroche` (`headline`), `contexte` (`analysis`), `faits_cles` (`fact`), `impact` (`analysis`), and `suite` (`fact`/`analysis`) honor `DURATION_PRESETS` and **persist `extractedFacts`** on each `Tab`.
- **`src/lib/manuscriptProcessor.ts`**:
  - Compute TTS timing using actual `/api/tts` audio duration before locking `segment.start`/`segment.end` so narration never clips; integrate Edition Intro & Outro segments cleanly.
- **`src/lib/storage.ts` & `src/state/globalState.ts`**:
  - Fix `getGeneration(unknownId)` bug (currently returns `all[keys[0]]` instead of `null`!).
  - Support creating multi-tab `DailyEdition` generations from `StartPage` selections.
- **`src/components/StartPage/StartPage.tsx`**:
  - Evolve from single-click card launcher into a **Newsroom Curation Desk**: 6 category filter pills/tabs, full feed view (not sliced to 5), multi-source cluster drawer, `pubDate` + `eventDate` badges, multi-story checkbox selection (~5 stories), priority ordering, and **"Générer l'édition du jour"**.
- **`src/components/EditPage/EditorialWorkspace.tsx`, `EditPage.tsx`, `Segment.tsx`, `PreviewOutput.tsx`, `DownloadModal.tsx`**:
  - Fix multi-tab approval bypass (`tabs.every(t => t.editorialStatus === "approved")`).
  - Display persisted `extractedFacts`, secondary cluster URLs, `pubDate` vs `eventDate`, and `FAIT VÉRIFIÉ` vs `ANALYSE / IMPACT` role badges per segment.
  - Add French Voice Selector (`Denise`, `Henri`, `Éloïse`, `Rémy`) and TikTok safe-zone guide toggle.
  - Fix `EditConfig.tsx` local file upload and `AudioRecorder.tsx` duration calculation (`seconds`, not `KB`) + wire `customAudio` into playback/export.
  - Add final rendered MP4 review player & **"Approuver la vidéo finale"** gate in `DownloadModal.tsx`.
- **`player/src/*` & `types/src/*`**:
  - Fix bugs in `cssStringToReactStyle.ts`, `RemotionRoot.tsx`, `Player.tsx`, `ExternalDisplayArticle.tsx`, `VideoAsset.tsx`, `MapComponent.tsx`, `getAssetUrl.ts`, `BackgroundMusic.tsx` (add ducking), `Text.tsx` (add karaoke word highlight & category badge), and `ImageAnimation.tsx` (add `blurRegions` + `x_norm` fallback).
  - Clean up `types/package.json` and align `types/src/*.ts` with active schema extensions.
- **`brands/french-news.json`**:
  - Update intro/outro/wipe URLs from `/api/brand-assets/...` to `/intro_outro_wipes/...` served directly by Vite `/public/`.

### C. Create New Modules
- **`src/components/StartPage/NewsroomQueue.tsx` & `EditionTray.tsx`**: Clean UI components so `StartPage.tsx` does not become monolithic—handles 6-category filtering, duplicate cluster inspection modal, and ~5-story edition assembly.
- **`src/lib/remotionAdapter.ts`**: Converts active `GenerationRecord` (`tabs[]`, Edge-TTS audio + word boundaries, `blurRegions`, edition intro/outro, scene templates) into `ArticlesSeries` `inputProps`.
- **`src/components/Player/RemotionPreviewPlayer.tsx`**: Wraps `@videofy/player`'s `<Player>` with interactive TikTok safe-zone overlay toggle and fallback option to `VideofyPlayer.tsx`.
- **`player/src/Components/Scenes/{StatCardScene,ChartScene,TimelineScene,WhiteboardScene}.tsx`**: Reusable declarative Remotion scene templates dispatched by `ExternalDisplayArticle.tsx`.
- **`plugins/viteRenderPlugin.ts`** (and optional `/api/upload-asset` route): Node/Vite middleware porting `cms/src/lib/remotionRender.ts` (`@remotion/bundler` + `@remotion/renderer` + job progress polling + FFmpeg `loudnorm` post-pass) + local asset upload storage under `/public/uploads/` or temp workspace directory.

---

## 9. Phased Development Roadmap

The roadmap prioritizes **a working end-to-end daily French news briefing first**, adding advanced Remotion rendering and visual motion graphics incrementally without breaking existing exports.

---

### Phase 1: Newsroom Taxonomy, Multi-Source Tracking & Daily Edition Assembly
- **Objective:** Transform `StartPage` and `storage` from a single-article launcher into a 6-category French newsroom desk where the user inspects deduplicated clusters, checks `pubDate`/`eventDate`, selects ~5 stories, and generates one coherent multi-tab daily edition.
- **Existing Files Involved:** `src/types/index.ts`, `src/config/newsSources.json`, `plugins/viteScrapingPlugin.ts`, `src/lib/newsroom.ts`, `src/services/ollamaClient.ts`, `src/lib/storage.ts`, `src/state/globalState.ts`, `src/components/StartPage/StartPage.tsx`.
- **New Files Required:** `src/components/StartPage/NewsroomQueue.tsx`, `src/components/StartPage/EditionTray.tsx`, `data/custom-sources.json` (created at runtime).
- **Dependencies:** None (zero new npm packages).
- **Expected Result:**
  - All 6 categories (`France`, `Europe`, `International`, `Économie`, `Technologie`, `Société`) populated by verified RSS feeds.
  - Custom RSS sources persist across server restarts.
  - Clustered stories preserve all corroborating source URLs, titles, and `pubDate`s; `eventDate` extracted or flagged.
  - User can manually browse 20–40+ stories, select ~5, order them, and generate a 5-tab edition (plus consistent Edition Intro & Conclusion tabs/bookends).
  - `storage.getGeneration(missingId)` returns `null` safely.
- **Risks:** Rate-limiting or 403s on new French RSS feeds (especially *Les Échos* / *France 24*); Google News redirect URLs obscuring canonical publishers.
- **Testing & Acceptance Criteria:**
  1. Fetch `/api/news/trending` and verify items return across all 6 categories with `clusterArticles.length >= 1`.
  2. Add a custom RSS feed, restart Vite dev server, and confirm the feed remains persisted.
  3. Select 5 stories from different categories, click "Créer l'édition du jour", and confirm `EditPage` opens with all 5 story tabs + Edition Intro/Outro without falling back to demo stories.
  4. Verify `rankNewsWithOllama` degrades cleanly to `fallbackRanking()` when Ollama (`:11434`) is stopped.

---

### Phase 2: Editorial Rigor, Fact/Analysis Separation & Multi-Tab Approval Lock
- **Objective:** Close all journalistic integrity gaps: persist extracted facts, enforce strict `FAIT VÉRIFIÉ` vs `ANALYSE / IMPACT` separation, fix multi-tab approval bypasses, and verify real `msedge-tts` durations + voice selection.
- **Existing Files Involved:** `src/lib/articleGenerator.ts`, `src/lib/sectionedScript.ts`, `src/lib/editorialVerifier.ts`, `src/lib/manuscriptProcessor.ts`, `src/components/EditPage/{EditPage,EditorialWorkspace,Segment,EditConfig}.tsx`, `src/components/AudioRecorder/AudioRecorder.tsx`, `src/components/EditPage/Preview/{PreviewOutput,DownloadModal}.tsx`, `src/components/Player/VideofyPlayer.tsx`, `src/services/videoExportRecorder.ts`.
- **New Files Required:** None (optional local `plugins/viteAssetPlugin.ts` or `/api/upload-asset` route inside existing media plugin for persisted image/mic uploads).
- **Dependencies:** None.
- **Expected Result:**
  - `tab.extractedFacts[]` stored and displayed alongside `sourceArticle` and corroborating URLs inside `EditorialWorkspace`.
  - `articleGenerator.ts` unified with `sectionedScript.ts` (including `contexte` and honoring `DURATION_PRESETS`), tagging every segment as `headline`, `fact`, `analysis`, `intro`, or `outro`.
  - `PreviewOutput` and `DownloadModal` block export unless **every** tab (`tabs.every(...)`) is `approved` and unchanged (`scriptFingerprint`).
  - Voice selector (`Denise`, `Henri`, `Éloïse`, `Rémy`) wired to TTS preview and export; `AudioRecorder` computes seconds accurately (`audio.duration`) and works in preview/export; `manuscriptProcessor` syncs segment duration to actual synthesized TTS duration (zero audio clipping).
  - Pre-publish HTML `<video>` review + `"Approuver la vidéo finale"` confirmation step added before final download.
- **Risks:** `localStorage` 5–10 MB quota saturation if 5 stories include large base64 images or recorded audio. (Mitigate early via server `/api/upload-asset` or IndexedDB binary cache.)
- **Testing & Acceptance Criteria:**
  1. Create a 5-tab edition, approve Tab 1 only, leave Tab 2 as `imported`, and verify export stays locked with an explicit warning naming Tab 2.
  2. Edit one word in an approved tab and verify its `editorialStatus` resets to `under_review` immediately.
  3. Switch narrator voice to `Henri` (`fr-FR-HenriNeural`) and confirm both preview playback and exported MP4 use Henri's voice with accurate subtitle sync.
  4. Record a 5-second mic clip via `AudioRecorder`, reload page (if persisted via `/api/upload-asset`), and hear it in preview & export.

---

### Phase 3: Remotion `@videofy/player` Integration, Bug Fixes & Server MP4 Rendering
- **Objective:** Replace fragile Canvas real-time capture with deterministic Remotion preview & headless 9:16 MP4 rendering—unlocking real intro/outro/wipe `.webm` transitions, accurate Ken Burns + `blurRegions`, real maps, and karaoke subtitles while preserving Canvas export as fallback.
- **Existing Files Involved:** `package.json`, `vite.config.ts`, `brands/french-news.json`, `player/src/*` (`RemotionRoot`, `Player`, `ArticlesSeries`, `ExternalDisplayArticle`, `ImageAnimation`, `VideoAsset`, `MapComponent`, `Text`, `BackgroundMusic`, `cssStringToReactStyle`, `getAssetUrl`, `getHotspot`, `timestamps`), `types/package.json`, `types/src/*.ts`, `PreviewOutput.tsx`, `DownloadModal.tsx`.
- **New Files Required:** `src/lib/remotionAdapter.ts`, `src/components/Player/RemotionPreviewPlayer.tsx`, `plugins/viteRenderPlugin.ts`.
- **Dependencies:** Link local `@videofy/player` & `@videofy/types`; install matching `remotion@4.0.433`, `@remotion/player@4.0.433`, `@remotion/bundler@4.0.433`, `@remotion/renderer@4.0.433`, `@remotion/animation-utils@4.0.433`, `maplibre-gl` (and confirm headless Chromium binary availability).
- **Expected Result:**
  - `RemotionPreviewPlayer` renders all 5 stories with French newsroom Intro, inter-story Wipes, Outro, category badges, TikTok safe-zone guide, RGPD `blurRegions`, Edge-TTS karaoke subtitles, and voice-ducked music.
  - `POST /api/render/remotion` bundles `player/src/studio-index.ts`, renders deterministic 1080×1920 MP4 via `renderMedia` with progress updates, and runs FFmpeg `loudnorm=I=-14:LRA=7:TP=-1`.
  - Fallback toggle allows switching back to `VideofyPlayer` + Canvas `videoExportRecorder` anytime.
- **Risks:** React 19 / Vite 8 / Remotion `4.0.433` peer dependency or bundler conflicts; headless Chromium WebGL crashes on `MapLibre` (requiring `--gl=angle`/`swiftshader` + SVG fallback); memory overhead of `@remotion/bundler` on low-RAM containers.
- **Testing & Acceptance Criteria:**
  1. Preview a 5-story edition with Intro, Wipes, Outro, 1 Map segment, 1 blurred image, and 1 video clip inside `RemotionPreviewPlayer` at 25/30 FPS without console errors.
  2. Render via `/api/render/remotion` even when the browser tab is minimized/backgrounded, verifying final MP4 is `1080×1920`, H.264/AAC, `-14 LUFS`, with audible ducking and intact wipes.
  3. Force-disable MapLibre WebGL / network tiles and verify `MapComponent` renders its static pin fallback instead of hanging `delayRender`.

---

### Phase 4: Visual Journalism Motion Graphics (Charts, Timelines & Selective Whiteboard)
- **Objective:** Upgrade visual storytelling beyond stock photos by adding reusable data journalism templates (statistics, bar/line charts, timelines) and selective SVG whiteboard explanations inside `@videofy/player`.
- **Existing Files Involved:** `player/src/Sequence/ExternalDisplayArticle.tsx`, `src/components/EditPage/Segment.tsx`, `src/lib/remotionAdapter.ts`, `src/types/index.ts`.
- **New Files Required:** `player/src/Components/Scenes/SceneDispatcher.tsx`, `StatCardScene.tsx`, `ChartScene.tsx`, `TimelineScene.tsx`, `WhiteboardScene.tsx`, `src/components/EditPage/EditSceneData.tsx`.
- **Dependencies:** `@remotion/paths` (`4.0.433`, matching Remotion pin) for SVG stroke path tracing in `WhiteboardScene`.
- **Expected Result:**
  - Operators can set a segment's visual template to `media`, `stat_card` (animated numbers/comparisons), `chart` (animated bars/lines from verified figures), `timeline` (chronological dates using `eventDate` / facts), or `whiteboard` (clean curated SVG diagram + progressive stroke reveal for complex explainers).
  - Visual templates derive numbers strictly from verified facts and match between `<Player>` preview and `renderMedia` export.
- **Risks:** Complex chart/whiteboard UI cluttering the editor; unverified numbers creeping into charts if not tied to `editorialVerifier`.
- **Testing & Acceptance Criteria:**
  1. Render an Economy story segment using `chart` (e.g., inflation/budget comparison) and verify bars animate smoothly and values match `editorialVerifier`.
  2. Render an explainer segment using `whiteboard` (`evolvePath`) and confirm clean SVG stroke reveal in both preview and exported MP4.

---

## 10. Risks and Compatibility Issues

1. **Multi-Tab Approval Bypass (Existing Security/Editorial Risk):** Currently `PreviewOutput.tsx:34` and `DownloadModal.tsx:134` check only `tabs[0]?.editorialStatus`. In a 5-story edition, stories 2–5 could be exported completely unreviewed unless fixed in Phase 2.
2. **React 19.3.1 / Vite 8 / TS vs Remotion 4.0.433 Version Drift:** Root uses React `19.3.1` + Vite `8.3.5`, while `/player` pins `4.0.433` and `/cms` had `4.0.277`. Aligning all `@remotion/*` packages to an exact single version (`4.0.433` or latest 4.0.x supporting React 19 cleanly) in root `package.json` is essential before wiring `@remotion/bundler`.
3. **Browser `localStorage` Quota Exhaustion:** A 5-story edition (~20–30 segments) containing base64 Edge-TTS audio (`audioBase64`), uploaded images, or mic recordings will quickly breach browser `localStorage`'s ~5–10 MB cap, throwing `QuotaExceededError`. Moving binary assets to `/api/upload-asset` (filesystem) or IndexedDB is mandatory before heavy daily multi-story usage.
4. **Headless Chromium & MapLibre `delayRender` Hangs:** `player/src/Components/Map/MapComponent.tsx` waits on `mapInstance.once("idle")` every frame and fetches external vector tiles (`demotiles.maplibre.org`). In container/cloud environments without GPU/WebGL or with flaky tiles, `renderMedia` will time out after 30s unless guarded with timeouts, `--gl=angle`, and an SVG/static-tile fallback.
5. **Local Ollama Availability & Timeout Risk:** Daily multi-story drafting (ranking + 5× fact extraction + 5× multi-section generation + intro/outro + TikTok metadata = ~15–30 sequential LLM calls) can take several minutes on CPU or fail if Ollama (`127.0.0.1:11434`) is asleep. Calls must run per-story with clear progress, retry-per-section, and graceful deterministic fallback rather than dropping partial results (consistent with `AGENTS.md`).
6. **RSS Source Availability & Aggregator Redirects:** Feeds like `france24-fr` already return 403 on datacenter IPs (`newsSources.json`), and `Google News FR` URLs wrap publisher links. The newsroom must gracefully handle failed feeds individually (`Promise.allSettled` already exists in `viteScrapingPlugin.ts`) and distinguish aggregator links from verified primary sources.
7. **Production Static Preview vs Vite Dev Plugins:** Remember `/plugins/*.ts` currently attach via Vite `configureServer` (`npm run dev`). If deploying as a production build (`npm run build`), the middleware routes must be mounted in a lightweight Node/Express server entry (`server.ts`) so `/api/*` routes remain live.

---

## 11. First Implementation Phase

**Recommended Immediate Next Step: Execute Phase 1 (Newsroom Taxonomy, Multi-Source Tracking & Daily Edition Assembly)**

### Why Start Here
Phase 1 requires **zero dependency installs** (`remotion` is deferred cleanly to Phase 3), introduces **zero risk to existing video playback/transcoding**, and immediately transforms the studio from a single-article demo into a genuine **French Daily News Selection & Edition Builder**.

### Concrete Phase 1 Implementation Checklist
1. **Fix Data Foundations (`src/types/index.ts`, `src/lib/storage.ts`, `src/state/globalState.ts`)**
   - Expand `NewsCategory` to `"france" | "europe" | "international" | "economie" | "technologie" | "societe"`.
   - Add `ClusterArticle` (`url`, `title`, `source`, `pubDate`), `eventDate`, and `EditionMetadata` fields cleanly as optional extensions (backward-compatible with saved projects).
   - Fix `storage.getGeneration(id)` so unknown IDs return `null` instead of `all[keys[0]]`.
2. **Upgrade RSS Sources & Deduplication (`src/config/newsSources.json`, `plugins/viteScrapingPlugin.ts`, `src/lib/newsroom.ts`)**
   - Add working French RSS feeds for `economie`, `technologie`, and `societe`.
   - Persist `customSources` to a local JSON file (`data/custom-sources.json`) inside `viteScrapingPlugin.ts`.
   - Update `groupSimilarNews` to attach `clusterArticles[]` (preserving every duplicate article's URL, headline, source, and `pubDate`) instead of discarding URLs.
   - Surface basic `eventDate` hints and clear `pubDate` age warnings.
3. **Update AI News Ranking (`src/services/ollamaClient.ts`)**
   - Extend `rankNewsWithOllama` prompt and validation to classify across all 6 categories using French citizen impact criteria, and ensure clean fallback to `fallbackRanking()` when Ollama is unreachable.
4. **Build the Daily Edition Curation UI (`src/components/StartPage/{StartPage,NewsroomQueue,EditionTray}.tsx`)**
   - Display full deduplicated trending feed (no silent 5-item cap) filterable by the 6 categories + search.
   - Let user open a cluster popover to inspect and open all corroborating source URLs.
   - Add multi-select checkboxes + priority reordering tray (**"Édition du jour — 0/5 sujets"**) with consistent Edition Intro & Conclusion configuration and one-click multi-tab generation (`tabs[0..N-1]`).

---
*End of Audit & Integration Plan. No existing project files were modified during this audit.*
