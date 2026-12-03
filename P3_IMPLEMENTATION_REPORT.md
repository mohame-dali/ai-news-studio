# P3 Implementation Report — GDELT Context, Local Kokoro/ComfyUI Engines & Retention Controls

## 1. Executive Summary
Milestone **P3** has been implemented on top of completed **P0-A**, **P0-B**, **P0-C**, **P1**, and **P2** milestones. All local service configuration (`KOKORO_TTS_URL`, `KOKORO_PYTHON_PATH`, `COMFYUI_BASE_URL` defaulting to `http://127.0.0.1:8188`) stays strictly server-side in `process.env`, AI reconstructions are explicitly separated from documentary photography, and retention/pacing controls integrate directly into the existing Canvas & storyboard pipeline.

All prior P0–P2 guarantees (`evaluateEditionMediaRights`, `rightsAudit`, `/brand-logo.svg`, bottom-left attribution placement, `audioDuration`, `effectiveDuration`, `.wav` audio-only sync, `RenderSpec`, `TimelineSpec`, `renderFrameAtTime`, IndexedDB persistence, standalone `server.ts`, and P2 news/media providers) remain preserved with zero npm dependencies added and zero Git commands executed.

---

## 2. Implemented P3 Deliverables

### 2.1 Environment Placeholders & Shared Schemas
- **`.env.example`**: Added `KOKORO_TTS_URL`, `KOKORO_PYTHON_PATH`, and `COMFYUI_BASE_URL=http://127.0.0.1:8188`.
- **`src/types/index.ts`**:
  - Extended `mediaProviderIdEnum` with `'generated'` and `provenance` metadata on `MediaAsset`, `imageSchema`, and `videoSchema`.
  - Added `sceneCalloutSchema` (`{ term, definition }`) on `d3-chart` and `whiteboard` scenes.
  - Added `hookVariants?: string[]` on `SegmentType` / `segmentSchema`, `voice?: string` on `Tab` and `manuscript.meta`, and `GdeltContextPoint` / `GdeltCoverageContext` interfaces.

### 2.2 GDELT DOC 2.0 Media-Coverage Context
- **`server/handlers/scrapingHandler.ts`**: Added `fetchGdeltCoverageContext`, `resetGdeltCacheForTesting`, and `GET /api/news/gdelt-context` enforcing a 60-minute in-memory cache, `>= 5.2s` minimum inter-request spacing, and graceful degradation when GDELT rate-limits or errors.
- **`src/services/gdeltService.ts`**: Added client helpers and `buildGdeltD3ChartScene(...)` mapping GDELT series to a `d3-chart` (`PUBLIC_DATA`) labeled `"Couverture médiatique mondiale — GDELT"` with explicit query/window provenance notes.
- **`src/components/EditPage/SceneConfigPanel.tsx` & `EditorialWorkspace.tsx`**: Added 1-click GDELT chart insertion (`"Graphique GDELT"` / `"Couverture médiatique mondiale — GDELT"`) with query, timespan (`7d`/`30d`), and mode (`timelinevol`/`timelinetone`) controls plus non-blocking degraded warnings.

### 2.3 Optional Local Kokoro-82M French TTS (`ff_siwis`) & Voice Routing
- **`server/handlers/ttsHandler.ts`**:
  - Added `probeKokoroAvailability`, `synthesizeSpeechServer` (HTTP POST to `/v1/audio/speech` or Python subprocess via `KOKORO_PYTHON_PATH` with `lang_code: 'f'`, WAV RIFF duration parsing via `parseWavDurationSeconds`, and word timings via `estimateWordTimings`), `isKokoroVoiceId`, `resetTtsCacheForTesting`, `GET /api/tts/health`, and `GET /api/tts/voices`.
  - Automatic graceful fallback to `msedge-tts` (`fr-FR-DeniseNeural`) whenever Kokoro is unconfigured or offline, with internal URLs/paths stripped from errors and responses (`sanitizeLocalServiceError`).
- **`src/services/ttsService.ts`, `EditConfig.tsx`, `EditorialWorkspace.tsx`, `EditPage.tsx`**:
  - Added `resolveEffectiveVoice`, `fetchAvailableTtsVoices`, and voice selectors (`config.people.default.voice` globally and `tab.voice` per story), routed consistently across preview playback, video export, and WAV audio-only export, clearing non-custom `audioDuration` when voice changes.

### 2.4 Optional Local ComfyUI Visual Reconstruction (`Reconstitution visuelle`)
- **`server/handlers/mediaHandler.ts`**:
  - Added `validateLocalComfyUiUrl` (strictly `127.0.0.1`, `localhost`, or `::1`), `checkComfyUiHealthServer`, `generateComfyUiImageServer`, `GET /api/media/comfyui/health`, `POST /api/media/comfyui/generate`, and path-confined `GET /api/media/generated/:filename` (`X-Content-Type-Options: nosniff`).
  - Tagged generated assets with `provider: 'generated'`, `provenance: 'AI_RECONSTRUCTION'`, `license: 'AI Reconstruction (Local ComfyUI)'`, and `attribution: 'ⓘ Reconstitution visuelle · IA locale ComfyUI'`.
- **`src/lib/renderedMedia.ts`, `src/scenes/renderFrameAtTime.ts`, `src/components/EditPage/ReplaceMedia.tsx`**:
  - Strictly prohibited documentary certification on AI-generated assets (`isDocumentaryPhotoCertificationAllowed` / `applySegmentLicenseCertification`), hard-blocked spoofed generated assets missing `provenance: 'AI_RECONSTRUCTION'`, and enforced the mandatory Canvas `"Reconstitution visuelle"` badge during rendering.

### 2.5 Knowledge-Retention Storyboard Controls & Canvas Chrome
- **`src/lib/articleGenerator.ts`, `EditorialWorkspace.tsx`, `EditPage.tsx`**: Added `buildDeterministicHookVariants` and attached 3 distinct `0–3s` `hookVariants` to `segments[0]` with a 1-click A/B switcher that resets stale TTS `audioDuration` on selection.
- **`src/scenes/templates/D3ChartScene.ts`, `WhiteboardScene.ts`, `SceneConfigPanel.tsx`**: Added `callout` (`term` / `definition`) Canvas rendering inside `safeZone` (including `callout` in geometry `cacheKey`s `d3-chart-v3` and `whiteboard-v3`) plus UI editors.
- **`src/scenes/kineticTypography.ts`, `src/scenes/registry.ts`, `src/scenes/renderFrameAtTime.ts`, `src/scenes/types.ts`**: Added `computeStoryProgressIndicatorLayout` and `drawStoryProgressIndicator` rendering segmented story indicators (`01`–`05`) in Row 1 inside `safeZone` clear of logo, broadcast tag, and subtitles.

---

## 3. Verification Summary
- **Lint & Production Build (`npm run lint && npm run build`)**: Passed (`tsc --noEmit` + `tsc && vite build`, exit code `0`, `dist/` built cleanly).
- **Bundle Secret Scan (`dist/assets/*.js`)**: Verified zero references to `KOKORO_TTS_URL`, `KOKORO_PYTHON_PATH`, `COMFYUI_BASE_URL`, or `127.0.0.1:8188`.
- **Full P0–P3 Regression Test Run (Node + `jiti`)**:
  - `src/lib/p0aMediaRightsAndBranding.test.ts`: **12/12 passed**
  - `src/lib/p0bAudioDurationSync.test.ts`: **5/5 passed**
  - `src/lib/p0cRenderParity.test.ts`: **4/4 passed**
  - `src/lib/p1PersistenceAndAudio.test.ts`: **4/4 passed**
  - `src/lib/p2ProvidersAndNormalization.test.ts`: **4/4 passed**
  - `src/lib/p3ContextLocalEnginesAndRetention.test.ts`: **4/4 passed**
  - **Total: 6 suites / 33 tests passed, 0 failed**.
