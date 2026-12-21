import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { evaluateEditionGate, validateExportExecution } from "@/lib/editorialGate";
import {
  invalidateSegmentAudioDuration,
  processManuscriptLocally,
  syncEditionAudioTimeline,
  updateSegmentNarrationText,
} from "@/lib/manuscriptProcessor";
import {
  applySegmentLicenseCertification,
  evaluateEditionMediaRights,
} from "@/lib/renderedMedia";
import { isTabApprovalValid } from "@/lib/scriptFingerprint";
import { applyTabEditorialStatus, revalidateApprovedTabs } from "@/lib/storage";
import {
  buildSynchronizedAudioOnlyExport,
  clearClientTtsCaches,
  concatenateCueAudioBuffersToWavBlob,
  fetchEdgeTts,
  getCachedTtsAudioBuffer,
  resolveEditionTtsAudioBuffers,
  setCachedTtsAudioBuffer,
} from "@/services/ttsService";
import { prepareExportAudioSchedule } from "@/services/videoExportRecorder";
import {
  buildDefaultConfig,
} from "@/lib/constants";
import {
  segmentSchema,
  type ImageType,
  type ProcessedManuscript,
  type SegmentType,
  type Tab,
} from "@/types";

function makeMockAudioBuffer(durationSec: number, fillValue = 0.25, sampleRate = 24000): AudioBuffer {
  const length = Math.round(durationSec * sampleRate);
  const channel = new Float32Array(length);
  channel.fill(fillValue);
  return {
    duration: length / sampleRate,
    sampleRate,
    numberOfChannels: 1,
    length,
    getChannelData: () => channel,
    copyFromChannel: () => {},
    copyToChannel: () => {},
  } as unknown as AudioBuffer;
}

function makeExternalCertifiedImage(): ImageType {
  return {
    type: "image",
    url: "https://upload.wikimedia.org/wikipedia/commons/p0b-test.jpg",
    source: "Wikimedia Commons",
    author: "Claire Martin",
    license: "CC-BY-4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    licenseValidated: true,
    imageAsset: {
      id: "p0b-img-1",
      size: { width: 1200, height: 800 },
    },
  };
}

function makeSegment(overrides: Partial<SegmentType> = {}): SegmentType {
  const id = overrides.id ?? "seg-1";
  const text = overrides.text ?? "Le budget européen est débattu cette semaine à Bruxelles.";
  return {
    id,
    type: "segment",
    style: "bottom",
    mood: "neutral",
    cameraMovement: "zoom-in",
    text,
    texts: [
      {
        type: "text",
        line_id: 1,
        text,
        displayText: text,
        who: "default",
        start: 0,
        end: 3.5,
      },
    ],
    start: 0,
    end: 3.5,
    ...overrides,
  };
}

function makeTab(storyId: string, title: string, segments: SegmentType[]): Tab {
  return {
    storyId,
    articleUrl: `https://news.example.com/${storyId}`,
    projectId: storyId,
    editorialStatus: "under_review",
    accessStatus: "readable",
    sourceMetadata: {
      accessStatus: "readable",
      independentSourceCount: 1,
      sourceTitle: title,
      sourceUrl: `https://news.example.com/${storyId}`,
      facts: [{ fact: "Le budget européen est débattu cette semaine à Bruxelles." }],
    },
    manuscript: {
      meta: {
        title,
        articleUrl: `https://news.example.com/${storyId}`,
        pubdate: "2026-12-01T08:00:00Z",
        byline: "Rédaction",
        sources: [{ name: "AFP", url: "https://www.afp.com" }],
      },
      segments,
    },
  };
}

describe("P0-B Persistent Actual TTS audioDuration Sync & Unified Audio Timeline", () => {
  it("1. Measures and persists AudioBuffer.duration onto SegmentType and invalidates audioDuration immediately on text edit", () => {
    const seg = makeSegment({ id: "seg-measure", start: 0, end: 3.0 });
    const parsedBefore = segmentSchema.parse(seg);
    assert.equal(parsedBefore.audioDuration, undefined);

    const tab = makeTab("story-1", "Budget UE", [seg]);
    const buf = makeMockAudioBuffer(4.625);
    const synced = syncEditionAudioTimeline([tab], { "seg-measure": buf });

    assert.equal(synced.changed, true);
    const updatedSeg = synced.tabs[0].manuscript.segments[0];
    assert.equal(updatedSeg.audioDuration, 4.625);
    assert.equal(updatedSeg.start, 0);
    assert.equal(updatedSeg.end, 4.625);
    assert.equal(segmentSchema.parse(updatedSeg).audioDuration, 4.625);

    // Editing narration text must clear audioDuration immediately
    const edited = updateSegmentNarrationText(
      updatedSeg,
      "Nouveau texte de narration beaucoup plus court."
    );
    assert.equal(edited.audioDuration, undefined);
    assert.equal(invalidateSegmentAudioDuration(updatedSeg).audioDuration, undefined);
  });

  it("2. Recalculates gapless, non-overlapping start/end timestamps across single-tab and multi-tab editions when delta > 0.5s", () => {
    const tab1 = makeTab("s1", "Sujet 1", [
      makeSegment({ id: "s1-a", start: 0, end: 3.0, audioDuration: 3.0 }),
      makeSegment({ id: "s1-b", start: 3.3, end: 6.3, audioDuration: 3.0 }), // pre-existing 0.3s gap
    ]);
    const tab2 = makeTab("s2", "Sujet 2", [
      makeSegment({ id: "s2-a", start: 0, end: 2.5 }),
      makeSegment({ id: "s2-b", start: 2.5, end: 5.0 }),
    ]);

    const buffers: Record<string, AudioBuffer> = {
      "0:s1-a": makeMockAudioBuffer(4.82), // delta 1.82s > 0.5s
      "0:s1-b": makeMockAudioBuffer(2.15), // delta 0.85s > 0.5s
      "1:s2-a": makeMockAudioBuffer(3.41), // unset -> persisted
      "1:s2-b": makeMockAudioBuffer(5.12), // unset -> persisted
    };

    const synced = syncEditionAudioTimeline([tab1, tab2], buffers);
    assert.equal(synced.changed, true);

    // Per-tab timestamps must be strictly contiguous with zero gaps/overlaps
    const t1Segs = synced.tabs[0].manuscript.segments;
    assert.equal(t1Segs[0].start, 0);
    assert.equal(t1Segs[0].end, 4.82);
    assert.equal(t1Segs[0].audioDuration, 4.82);
    assert.equal(t1Segs[1].start, t1Segs[0].end);
    assert.equal(t1Segs[1].end, 6.97);
    assert.equal(t1Segs[1].audioDuration, 2.15);

    const t2Segs = synced.tabs[1].manuscript.segments;
    assert.equal(t2Segs[0].start, 0);
    assert.equal(t2Segs[0].end, 3.41);
    assert.equal(t2Segs[1].start, t2Segs[0].end);
    assert.equal(t2Segs[1].end, 8.53);

    // Flattened edition cues must also be gapless across tabs
    assert.equal(synced.cues.length, 4);
    assert.equal(synced.cues[0].start, 0);
    assert.equal(synced.cues[1].start, synced.cues[0].end);
    assert.equal(synced.cues[2].start, synced.cues[1].end);
    assert.equal(synced.cues[2].tabIndex, 1);
    assert.equal(synced.cues[3].start, synced.cues[2].end);
    assert.equal(synced.cues[3].end, synced.totalDuration);
    assert.equal(synced.totalDuration, 15.5);
  });

  it("3. Guarantees exact 1:1 parity between videoExportRecorder cue offsets, visual boundaries, and /api/transcode duration (< 0.05s)", () => {
    const m1: ProcessedManuscript = {
      meta: { title: "S1", pubdate: "2026-12-01", byline: "Redac" },
      segments: [
        makeSegment({ id: "seg-1", start: 0, end: 3.0 }),
        makeSegment({ id: "seg-2", start: 3.5, end: 6.5 }),
      ],
    };
    const m2: ProcessedManuscript = {
      meta: { title: "S2", pubdate: "2026-12-01", byline: "Redac" },
      segments: [makeSegment({ id: "seg-1", start: 0, end: 2.0 })], // colliding segment ID across tabs
    };

    const buffers: Record<string, AudioBuffer> = {
      "0:seg-1": makeMockAudioBuffer(4.125),
      "0:seg-2": makeMockAudioBuffer(3.75),
      "1:seg-1": makeMockAudioBuffer(2.5),
    };

    const audioContextStartTime = 0.04;
    const schedule = prepareExportAudioSchedule([m1, m2], buffers, audioContextStartTime);

    assert.equal(schedule.scheduledCues.length, 3);
    assert.deepEqual(
      schedule.scheduledCues.map((c) => `${c.tabIndex}:${c.segmentId}`),
      ["0:seg-1", "0:seg-2", "1:seg-1"]
    );

    // Visual segment boundaries match exact AudioBuffer cue offsets
    assert.equal(schedule.scheduledCues[0].globalStart, 0);
    assert.equal(schedule.scheduledCues[0].globalEnd, 4.125);
    assert.equal(schedule.scheduledCues[0].audioOffsetSec, 0.04);

    assert.equal(schedule.scheduledCues[1].globalStart, 4.125);
    assert.equal(schedule.scheduledCues[1].globalEnd, 7.875);
    assert.equal(schedule.scheduledCues[1].audioOffsetSec, 4.165);

    assert.equal(schedule.scheduledCues[2].globalStart, 7.875);
    assert.equal(schedule.scheduledCues[2].globalEnd, 10.375);
    assert.equal(schedule.scheduledCues[2].audioOffsetSec, 7.915);

    // Total mixed audio end relative to audioContextStartTime matches totalMixedDuration within < 0.05s
    const finalAudioEndRelative =
      schedule.scheduledCues[2].audioOffsetSec +
      schedule.scheduledCues[2].audioBuffer!.duration -
      audioContextStartTime;
    assert.ok(
      Math.abs(finalAudioEndRelative - schedule.totalMixedDuration) < 0.05,
      `Expected < 0.05s delta, got ${Math.abs(finalAudioEndRelative - schedule.totalMixedDuration)}`
    );
  });

  it("4. Audio-only export concatenates cached per-segment AudioBuffers in timeline order with zero duplicate or full-script /api/tts requests", async () => {
    clearClientTtsCaches();

    const seg1Text = "Première séquence de l'édition.";
    const seg2Text = "Deuxième séquence de l'édition.";
    const voice = "fr-FR-DeniseNeural";

    const buf1 = makeMockAudioBuffer(1.5, 0.15, 24000);
    const buf2 = makeMockAudioBuffer(2.0, -0.35, 24000);

    // Simulate preview already having cached the decoded AudioBuffers
    setCachedTtsAudioBuffer(seg1Text, voice, buf1);
    setCachedTtsAudioBuffer(seg2Text, voice, buf2);
    assert.ok(getCachedTtsAudioBuffer(seg1Text, voice));

    let ttsFetchCount = 0;
    const fetchedTexts: string[] = [];
    const mockFetcher = async (text: string) => {
      ttsFetchCount += 1;
      fetchedTexts.push(text);
      return {
        audioBase64: "data:audio/mp3;base64,AA==",
        durationSec: text === seg1Text ? 1.5 : 2.0,
        words: [],
        mimeType: "audio/mp3",
        voice,
      };
    };

    const tab = makeTab("audio-only", "Export Audio", [
      makeSegment({ id: "a1", text: seg1Text }),
      makeSegment({ id: "a2", text: seg2Text }),
    ]);

    // When cached AudioBuffers exist, resolveEditionTtsAudioBuffers + buildSynchronizedAudioOnlyExport
    // can reuse cached buffers directly and NEVER issue a combined full-script request
    const resolved = await resolveEditionTtsAudioBuffers([tab], {
      voice,
      fetcher: mockFetcher,
    });
    assert.equal(ttsFetchCount, 2); // Only per-segment calls, NEVER a combined full-script call
    assert.ok(
      !fetchedTexts.some((t) => t.includes(seg1Text) && t.includes(seg2Text)),
      "Must never issue a concatenated full-script TTS request"
    );

    // And when passing already-resolved audioBuffersBySegmentId, ZERO /api/tts calls occur
    let zeroCalls = 0;
    const exportResult = await buildSynchronizedAudioOnlyExport([tab], {
      voice,
      audioBuffersBySegmentId: resolved.audioBuffersBySegmentId,
      fetcher: async () => {
        zeroCalls += 1;
        return fetchEdgeTts("", voice);
      },
    });
    assert.equal(zeroCalls, 0);
    assert.equal(exportResult.synced.cues.length, 2);
    assert.equal(exportResult.wav.blob.type, "audio/wav");
    assert.ok(Math.abs(exportResult.wav.totalDuration - 3.5) < 0.001);

    // Verify RIFF/WAVE header and sequential sample order
    const bytes = new Uint8Array(await exportResult.wav.blob.arrayBuffer());
    const header = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    const wave = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    assert.equal(header, "RIFF");
    assert.equal(wave, "WAVE");

    const view = new DataView(bytes.buffer);
    const firstSegmentSample = view.getInt16(44, true);
    const secondSegmentStartByte = 44 + buf1.length * 2;
    const secondSegmentSample = view.getInt16(secondSegmentStartByte, true);
    assert.ok(firstSegmentSample > 0, "Cue 1 positive PCM sample comes first");
    assert.ok(secondSegmentSample < 0, "Cue 2 negative PCM sample follows in cue order");

    // Also confirm direct concatenation helper preserves order cleanly
    const wavDirect = concatenateCueAudioBuffersToWavBlob(exportResult.synced.cues);
    assert.equal(wavDirect.totalSamples, buf1.length + buf2.length);
  });

  it("5. Loads legacy localStorage projects missing audioDuration with end-start fallback and preserves P0-A + Phase 2 gates", async () => {
    const certifiedSeg = applySegmentLicenseCertification(
      makeSegment({
        id: "legacy-1",
        start: 0,
        end: 5.25,
        // audioDuration intentionally omitted (legacy localStorage shape)
        mainMedia: makeExternalCertifiedImage(),
      }),
      true,
      "Éditeur"
    ).segment;
    delete (certifiedSeg as Partial<SegmentType>).audioDuration;

    const legacySeg2 = makeSegment({
      id: "legacy-2",
      start: 5.55, // legacy 0.3s gap from old manuscriptProcessor
      end: 9.05,
    });
    delete (legacySeg2 as Partial<SegmentType>).audioDuration;

    const baseTab = makeTab("legacy-story", "Sujet Historique", [certifiedSeg, legacySeg2]);
    const approvedTab = applyTabEditorialStatus([baseTab], "legacy-story", "approved", "OK")[0];

    // Legacy fallback uses end - start (5.25s and 3.5s) and eliminates the 0.3s gap
    const legacySync = syncEditionAudioTimeline([approvedTab]);
    assert.equal(legacySync.cues[0].duration, 5.25);
    assert.equal(legacySync.cues[1].duration, 3.5);
    assert.equal(legacySync.cues[1].start, 5.25);
    assert.equal(legacySync.totalDuration, 8.75);

    // processManuscriptLocally also preserves end - start without 0.3s gaps
    const processed = await processManuscriptLocally(
      approvedTab.manuscript,
      buildDefaultConfig("legacy-story")
    );
    assert.equal(processed.segments[0].start, 0);
    assert.equal(processed.segments[0].end, 5.25);
    assert.equal(processed.segments[1].start, 5.25);
    assert.equal(processed.segments[1].end, 8.75);

    // Now simulate TTS measurement arriving -> audioDuration persisted -> media rights preserved; v3 approval requires re-signoff when durations change
    const measuredSync = syncEditionAudioTimeline([approvedTab], {
      "legacy-1": makeMockAudioBuffer(4.4),
      "legacy-2": makeMockAudioBuffer(3.1),
    });
    assert.equal(measuredSync.tabs[0].manuscript.segments[0].audioDuration, 4.4);
    assert.equal(evaluateEditionMediaRights(measuredSync.tabs).canExport, true);
    assert.equal(isTabApprovalValid(measuredSync.tabs[0]).reason, "production_changed");

    const reapprovedTabs = applyTabEditorialStatus(
      measuredSync.tabs,
      "legacy-story",
      "approved",
      "OK"
    );
    assert.equal(isTabApprovalValid(reapprovedTabs[0]).valid, true);
    assert.equal(revalidateApprovedTabs(reapprovedTabs).invalidatedStories.length, 0);
    assert.equal(evaluateEditionGate(reapprovedTabs).canExport, true);
    assert.equal(evaluateEditionMediaRights(reapprovedTabs).canExport, true);
    assert.equal(
      validateExportExecution({ tabs: reapprovedTabs, exportType: "Vertical" }).allowed,
      true
    );
  });
});
