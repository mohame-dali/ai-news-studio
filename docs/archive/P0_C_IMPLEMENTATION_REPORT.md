# P0-C Implementation Report — Shared `RenderSpec`/`TimelineSpec` Contract, `renderFrameAtTime`, & Deterministic `/api/transcode` Frame-Sequence Muxing

## 1. Executive Summary

P0-C establishes deterministic, pixel-identical visual parity between live preview playback (`VideofyPlayer.tsx`) and video export (`videoExportRecorder.ts` -> `/api/transcode`):
1. Defined the shared `Hotspot`, `RenderSpec`, `SegmentTimeline`, `AudioCue`, and `TimelineSpec` contracts in `src/types/index.ts` and `src/scenes/renderSpec.ts`.
2. Implemented the single shared deterministic Canvas 2D frame renderer `renderFrameAtTime` in `src/scenes/renderFrameAtTime.ts`, unifying Ken Burns transforms + focal `hotspot`, RGPD blur regions, procedural scenes, broadcast TV chrome, mandatory `"Reconstitution visuelle"` badges, kinetic word-highlighted subtitles, 10-frame transitions, progress bars, brand logos, and bottom-left legal attributions.
3. Replaced wall-clock `MediaRecorder` stream capture in `videoExportRecorder.ts` with deterministic `fps = 30` frame-by-frame rendering + sample-accurate PCM WAV generation (`concatenateCueAudioBuffersToWavBlob` / `OfflineAudioContext` music ducking) packaged into a streaming `ANFS` (`application/x-ainews-frame-sequence`) bundle and muxed server-side by `/api/transcode` (`plugins/viteTranscodePlugin.ts`) into verified H.264/AAC MP4.

All P0-A (`evaluateEditionMediaRights`, `rightsAudit`, `/brand-logo.svg`, bottom-left attribution), P0-B (`audioDuration`, `effectiveDuration`, synchronized `AudioBuffer` cues, `.wav` audio-only export, legacy `localStorage` compatibility), and Phase 1 / Phase 2 editorial workflows remain intact.

---

## 2. Summary of Changes by File

| File | Role & Changes |
| --- | --- |
| `src/types/index.ts` | Added `renderHotspotSchema` (`Hotspot`), `renderSpecSchema` (`RenderSpec`), `audioCueSchema` (`AudioCue`), `segmentTimelineSchema` (`SegmentTimeline`), `timelineSpecSchema` (`TimelineSpec`), and optional `renderSpec` on `segmentSchema`. |
| `src/lib/manuscriptProcessor.ts` | Added explicit `effectiveDuration` property onto `EditionAudioCue` while preserving P0-B timeline sync logic. |
| `src/scenes/renderSpec.ts` | Exported `Hotspot`, `RenderSpec`, `SegmentTimeline`, `TimelineSpec`, `AudioCue`, `DEFAULT_RENDER_FPS`, `DEFAULT_HOTSPOT`, `resolveSegmentHotspot`, `buildSegmentRenderSpec`, `buildTimelineSpecFromCues`, `buildTimelineSpecFromManuscripts`, and `buildTimelineSpecFromTabs`. |
| `src/scenes/kineticTypography.ts` | Allowed `computeSegmentTransitionState` to accept `renderSpec.transitionDuration` while defaulting to `motionConfig.transitionDurationSeconds`. |
| `src/scenes/renderFrameAtTime.ts` | Implemented shared deterministic `renderFrameAtTime(ctx, options)` used identically by preview playback and offline export rendering. |
| `src/components/Player/VideofyPlayer.tsx` | Unified preview rendering around a single `<canvas>` stage driven by `buildTimelineSpecFromManuscripts` + `renderFrameAtTime`, eliminating DOM vs Canvas subtitle/transform/attribution divergence while keeping all P0-B audio sync, preload, ducking, and scrubbing controls intact. |
| `src/services/videoExportRecorder.ts` | Replaced `MediaRecorder` real-time capture with deterministic `fps = 30` frame-sequence rendering via `renderFrameAtTime`, deterministic WAV audio mixing/concatenation, and `encodeFrameSequenceBundle` (`ANFS` container). Preserved `prepareExportAudioSchedule` for P0-B. |
| `src/components/EditPage/Preview/DownloadModal.tsx` | Updated `POST /api/transcode` progress messaging and default `Content-Type` (`application/x-ainews-frame-sequence`) while preserving all P0-A rights gates and P0-B `.wav` / `audioDuration` persistence. |
| `plugins/viteTranscodePlugin.ts` | Upgraded `POST /api/transcode` with streaming `ANFS` binary parser (`parseFrameSequenceStreamToWorkDir`), JSON frame-sequence support (`writeJsonFrameSequenceToWorkDir`), isolated `mkdtemp` path-confined work directories, `muxFrameSequenceToMp4` (`libx264`, `yuv420p`, `aac`, `loudnorm`, `+faststart`), `ffprobe` codec + duration verification, and legacy WebM fallback. |
| `src/lib/p0cRenderParity.test.ts` | Added automated test suite covering contracts, preview/export draw-call parity, real FFmpeg `ANFS` -> MP4 muxing, header validation, and P0-A/P0-B/Phase 2 preservation. |

---

## 3. Verification Results

- **`src/lib/p0cRenderParity.test.ts` (`4/4` passing, `0` failed)**:
  1. Validates `Hotspot`, `RenderSpec`, `SegmentTimeline`, `AudioCue`, and `TimelineSpec` contracts + legacy pixel-box hotspot derivation and P0-B `audioDuration`/`effectiveDuration` preservation. **PASS**
  2. Verifies exact Canvas 2D draw-call and metadata parity across `renderFrameAtTime` preview vs export invocations (including photo hotspot + RGPD blur + bottom-left attribution, `story-wipe` transition, and `AI_RECONSTRUCTION` `"Reconstitution visuelle"` disclosure badge). **PASS**
  3. Streams an `ANFS` frame-sequence + 24 kHz WAV bundle through `parseFrameSequenceStreamToWorkDir` and muxes it with system FFmpeg (`muxFrameSequenceToMp4`) into a `ffprobe`-verified H.264/AAC MP4 matching `expectedDuration`. **PASS**
  4. Verifies malformed header/path rejection (`validateFrameSequenceHeader`) and zero regression across P0-A (`evaluateEditionMediaRights`, `validateExportExecution`), P0-B (`audioDuration`, `effectiveDuration`), and Phase 2 approvals (`computeTabScriptFingerprint`, `isTabApprovalValid`). **PASS**
- **`src/lib/p0bAudioDurationSync.test.ts` (`5/5` passing, `0` failed)** — **PASS**
- **`src/lib/p0aMediaRightsAndBranding.test.ts` (`12/12` passing, `0` failed)** — **PASS**
- **`npm run lint` (`tsc --noEmit`)**: **Exited 0**
- **`npm run build` (`tsc && vite build`)**: **Exited 0** (3,613 modules built cleanly)

### Environment Limitation Note
- Automated tests ran via Node v22.23.5 + `jiti` (with real system FFmpeg 4.4.2 + `ffprobe` for `ANFS` -> MP4 muxing) and a recording Canvas 2D context for `renderFrameAtTime`; interactive browser DOM `<canvas>` painting via `VideofyPlayer` was not visually inspected in a headless browser.
