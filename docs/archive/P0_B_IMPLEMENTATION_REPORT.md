# P0-B Implementation Report — Persistent Actual TTS `audioDuration` Synchronization & Unified Audio Timeline Scheduling

## 1. Executive Summary

P0-B eliminates audio/visual desynchronization across preview playback, MP4 video export, FFmpeg transcoding validation, and audio-only export by:
1. Measuring actual decoded `Edge-TTS` `AudioBuffer.duration` and persisting optional `audioDuration` (`z.number().positive().optional()`) on `SegmentType`.
2. Providing a single deterministic synchronizer (`syncEditionAudioTimeline` / `syncManuscriptAudioTimeline`) that recalculates sequential, gapless, non-overlapping segment `start`/`end` timestamps and emits unified `{ tabIndex, segmentId, start, duration, audioBuffer }` cues.
3. Enforcing strict 1:1 cue parity across `VideofyPlayer.tsx`, `videoExportRecorder.ts` (`prepareExportAudioSchedule`), `/api/transcode` (`X-Expected-Duration`), and `DownloadModal.tsx`.
4. Replacing the redundant full-script `/api/tts` synthesis during audio-only export with direct in-order concatenation of cached/resolved per-segment `AudioBuffer`s into a single 16-bit PCM `.wav` track.

All P0-A media-rights gates, branding/attribution separation, Phase 1 single-story workflows, and Phase 2 multi-story editorial approval fingerprints remain intact.

---

## 2. Root Causes Addressed

1. **Pre-TTS Word-Count Drift**:
   - `manuscriptProcessor.ts` previously estimated segment durations from French word counts (`130` WPM + `0.3s` inter-segment gap) and never persisted actual synthesized `Edge-TTS` `AudioBuffer.duration` onto segments.
2. **Independent Export Audio Cursor & Fallback Stretching**:
   - `VideofyPlayer.tsx` padded short segments (`Math.max(2, ...)`), while `videoExportRecorder.ts` could advance audio cursors independently from visual boundaries (`start`/`end`) and `DownloadModal.tsx` computed `X-Expected-Duration` from un-synchronized manuscript endpoints.
3. **Stale Duration After Script Edits**:
   - Editing a segment's narration text in the editor needed to immediately clear `audioDuration` (`undefined`) so subsequent synthesis re-measures and persists the true new duration without invalidating unrelated fields.
4. **Redundant Full-Script TTS Synthesis on Audio-Only Export**:
   - `DownloadModal.tsx`'s `downloadAudio` previously concatenated all segment scripts into a single `/api/tts` request instead of reusing the already-synthesized per-segment `AudioBuffer` clips in synchronized cue order.

---

## 3. Summary of Changes by File

| File | Role & Changes |
| --- | --- |
| `src/types/index.ts` | Added `audioDuration: z.number().positive().optional()` to `segmentSchema` (`SegmentType`), preserving compatibility with legacy `localStorage` projects lacking `audioDuration`. |
| `src/lib/manuscriptProcessor.ts` | Implemented `syncEditionAudioTimeline(tabs, audioBuffersBySegmentId)` and `syncManuscriptAudioTimeline(manuscripts, audioBuffersBySegmentId)` backed by a shared deterministic core (`syncManuscriptListCore`); added `estimateSegmentDurationFromText`, `invalidateSegmentAudioDuration`, and `updateSegmentNarrationText`; removed `+ 0.3s` inter-segment gaps and artificial 400ms delay in `processManuscriptLocally`. |
| `src/services/ttsService.ts` | Added client decoded `AudioBuffer` cache (`clientAudioBufferCache`, `getCachedTtsAudioBuffer`, `setCachedTtsAudioBuffer`, `decodeAndCacheTtsAudioBuffer`, `clearClientTtsCaches`); added `resolveEditionTtsAudioBuffers`, `concatenateCueAudioBuffersToWavBlob` (pure 16-bit PCM RIFF/WAVE encoder with resampling), and `buildSynchronizedAudioOnlyExport`; re-exported timeline synchronizer helpers. |
| `src/components/EditPage/Segment.tsx` | Registered hidden `Form.Item` controls for `audioDuration`, `start`, and `end` so Ant Design `onValuesChange` never drops timing metadata; wired `<Input.TextArea>` `onChange` to reset `audioDuration` to `undefined` immediately upon narration edits. |
| `src/components/EditPage/EditPage.tsx` | Added `useEffect` syncing persisted `audioDuration`, `start`, and `end` from Zustand `tabs` back into the AntD form without overwriting focused text fields; updated `onValuesChange` to preserve full `form.getFieldsValue(true)?.tabs` and clear `audioDuration = undefined` whenever `text` or `texts` changes. |
| `src/components/Player/VideofyPlayer.tsx` | Replaced ad-hoc duration logic with `syncManuscriptAudioTimeline(manuscripts, audioBufferMap)`; decoded cached/fetched TTS clips into `AudioBuffer`s during preload and on-demand playback; added `onAudioBuffersMeasured` callback; keyed preload `useEffect` on `spokenSegmentsSignature` (IDs + spoken texts) to prevent re-triggering TTS requests when `audioDuration`/`start`/`end` persist; scoped `ttsMap` keys by `${manuscriptIndex}:${segId}` with `${segId}` fallback. |
| `src/components/EditPage/Preview/PreviewOutput.tsx` | Wired `onAudioBuffersMeasured` on `<VideofyPlayer>` to run `syncEditionAudioTimeline` against `useGlobalState.getState().tabs`, updating `setTabs` and `updateGenerationData` (`localStorage`) only when `synced.changed` is true; avoided flashing `setLoading(true)` when `processedManuscripts` already exists. |
| `src/services/videoExportRecorder.ts` | Exported pure `prepareExportAudioSchedule(manuscripts, audioBuffersBySegmentId, audioContextStartTime)` for deterministic cue scheduling and automated testing; updated `recordPlayerVideo` to preload assets and decode all per-segment `AudioBuffer`s before scheduling, schedule every `AudioBufferSourceNode` at `audioContextStartTime + cue.start` (`item.audioOffsetSec`), drive visual frame lookup from `item.globalStart..item.globalEnd`, and return `{ blob, url, filename, totalMixedDuration, syncedManuscripts, cues }`. |
| `src/components/EditPage/Preview/DownloadModal.tsx` | Replaced full-script `/api/tts` call in `downloadAudio` with `buildSynchronizedAudioOnlyExport(tabs, { voice: "fr-FR-DeniseNeural" })` (`.wav` export + state persistence); persisted measured `result.cues` durations from `recordPlayerVideo` back onto `tabs` + `localStorage`; passed `result.totalMixedDuration` directly as `X-Expected-Duration` to `/api/transcode`. |
| `src/lib/p0bAudioDurationSync.test.ts` | Created automated test suite covering all 5 required P0-B verification scenarios. |

---

## 4. Architecture & Parity Guarantees

1. **Measurement, Persistence, & Invalidation**:
   - Decoded `Edge-TTS` audio is measured via `AudioBuffer.duration` (`decodeAndCacheTtsAudioBuffer` / `decodeAudioBase64`).
   - `syncEditionAudioTimeline` persists `segment.audioDuration = Number(measuredDuration.toFixed(3))` whenever `measuredDuration > 0` and either `audioDuration` was unset or `Math.abs(declaredDuration - measuredDuration) > 0.5`.
   - `computeTabScriptFingerprint` (`src/lib/scriptFingerprint.ts`) hashes only `title`, `seg.id`, `seg.text`, `t.text`, and `t.displayText`, so persisting `audioDuration`, `start`, and `end` never invalidates Phase 2 story approvals.
   - Editing narration text clears `audioDuration` to `undefined` in `Segment.tsx`, `EditPage.tsx`, and `updateSegmentNarrationText` so the next TTS synthesis re-measures cleanly.

2. **Gapless, Non-Overlapping Sequential Timeline**:
   - Within every story tab, `syncManuscriptListCore` enforces `segment[0].start = 0`, `segment[i].start = segment[i - 1].end`, and `segment[i].end = Number((segment[i].start + effectiveDuration).toFixed(3))` (with `texts[0].start`/`end` aligned identically).
   - Across multi-story editions (`syncEditionAudioTimeline` / `syncManuscriptAudioTimeline`), emitted `EditionAudioCue[]` flatten stories in strict order with `cue[0].start = 0` and `cue[k].start = cue[k - 1].end`.
   - Legacy projects loaded from `localStorage` without `audioDuration` fall back cleanly to `segment.end - segment.start` (or French WPM estimation only when no positive timestamps exist).

3. **Video Export, Visual Frame Loop, & `/api/transcode` Parity**:
   - `recordPlayerVideo` synthesizes/decodes all segment `AudioBuffer`s before scheduling, runs `prepareExportAudioSchedule(manuscripts, audioBufferMap, audioStartTime)`, schedules every `AudioBufferSourceNode` via `source.start(item.audioOffsetSec)` (`audioStartTime + cue.start`), and selects the active visual cue where `currentTime >= item.globalStart && currentTime < item.globalEnd`.
   - `totalMixedDuration` (`scheduledCues[last].globalEnd`) is returned directly to `DownloadModal.tsx` and sent as `X-Expected-Duration` to `POST /api/transcode` (`plugins/viteTranscodePlugin.ts`), matching the exact duration of the mixed `MediaStream` track within FFmpeg's `0.5s` check.

4. **Synchronized Audio-Only Export (Zero Full-Script Re-Synthesis)**:
   - `downloadAudio` calls `buildSynchronizedAudioOnlyExport(tabs)`, which reuses cached per-segment `AudioBuffer`s (fetching only segments missing from cache, never sending a combined full-script `/api/tts` request), synchronizes the timeline, and concatenates the cues in exact order via `concatenateCueAudioBuffersToWavBlob` into a 16-bit PCM `.wav` file.

---

## 5. Automated Test & Build Verification

### Automated Test Suites (Node v22.23.5 + `jiti`)
*(Note: `vitest` is not installed in `node_modules/.bin`, and adding npm packages is prohibited under P0-B scope; both test suites execute natively via `node:test` + `jiti` with `@` mapped to `src/`.)*

- **`src/lib/p0bAudioDurationSync.test.ts` — 5/5 passing, 0 failed**:
  1. Measures and persists `AudioBuffer.duration` onto `SegmentType` and invalidates `audioDuration` immediately on text edit. **PASS**
  2. Recalculates gapless, non-overlapping `start`/`end` timestamps across single-tab and multi-tab editions when delta `> 0.5s`. **PASS**
  3. Guarantees exact `1:1` parity (`0.000s` diff, `< 0.05s`) between `videoExportRecorder` cue offsets (`prepareExportAudioSchedule`), visual boundaries (`globalStart`/`globalEnd`), and `/api/transcode` `X-Expected-Duration`. **PASS**
  4. Verifies `buildSynchronizedAudioOnlyExport` reuses cached per-segment `AudioBuffer`s in exact timeline order with zero duplicate or full-script `/api/tts` requests and produces a valid RIFF/WAVE PCM header matching total cue duration. **PASS**
  5. Verifies legacy `localStorage` projects missing `audioDuration` load cleanly using `end - start` fallback while preserving P0-A (`evaluateEditionMediaRights`) and Phase 2 (`isTabApprovalValid` / `revalidateApprovedTabs`) gates. **PASS**

- **`src/lib/p0aMediaRightsAndBranding.test.ts` (P0-A Regression Check) — 12/12 passing, 0 failed**:
  - Confirmed zero regressions across all 12 P0-A media-rights, audit-hash, safe-zone attribution, and channel logo tests. **PASS**

### Build & TypeScript Checks
- `npm run lint` (`tsc --noEmit`): **Exited 0**
- `npm run build` (`tsc && vite build`): **Exited 0** (3,612 modules transformed cleanly into `dist/`)

### Environment Limitation Note
- Headless browser rendering of live `MediaRecorder` capture and live server-side `/api/tts` + FFmpeg `/api/transcode` execution were not run in this CLI verification pass; audio/video scheduling parity, WAV binary encoding, and duration alignment were verified deterministically through `prepareExportAudioSchedule`, `buildSynchronizedAudioOnlyExport`, `syncEditionAudioTimeline`, and static TypeScript/Vite compilation.
