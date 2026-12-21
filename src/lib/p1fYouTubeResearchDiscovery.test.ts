import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import {
  discoverYouTubeResearchVideos,
  getNextPacificMidnightUtcIso,
  getYouTubeQuotaStatus,
  parseSrtTranscript,
  resetYouTubeQuotaForTesting,
  transcribeUploadedMediaWithWhisper,
} from "../../server/services/youtubeDiscoveryService.ts";
import {
  handleYouTubeRequest,
  type YouTubeHandlerTestOverrides,
} from "../../server/handlers/youtubeHandler.ts";
import { resetSecurityStateForTesting } from "../../server/security.ts";

function buildMultipartRequest(params: {
  boundary: string;
  fields?: Record<string, string>;
  file?: { fieldName: string; filename: string; contentType: string; content: Buffer };
}): Buffer {
  const chunks: Buffer[] = [];
  for (const [k, v] of Object.entries(params.fields || {})) {
    chunks.push(
      Buffer.from(
        `--${params.boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
        "utf8"
      )
    );
  }
  if (params.file) {
    chunks.push(
      Buffer.from(
        `--${params.boundary}\r\nContent-Disposition: form-data; name="${params.file.fieldName}"; filename="${params.file.filename}"\r\nContent-Type: ${params.file.contentType}\r\n\r\n`,
        "utf8"
      )
    );
    chunks.push(params.file.content);
    chunks.push(Buffer.from("\r\n", "utf8"));
  }
  chunks.push(Buffer.from(`--${params.boundary}--\r\n`, "utf8"));
  return Buffer.concat(chunks);
}

async function startTempYouTubeServer(overrides: YouTubeHandlerTestOverrides = {}) {
  const server = http.createServer(async (req, res) => {
    const handled = await handleYouTubeRequest(req, res, overrides);
    if (!handled) {
      res.statusCode = 404;
      res.end("not found");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("P1-F YouTube Research Discovery (Isolated Optional Research Tool)", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    resetYouTubeQuotaForTesting();
    resetSecurityStateForTesting();
  });

  it("1. Computes next midnight America/Los_Angeles (PST/PDT & DST transitions) in RFC 3339 UTC", () => {
    // Winter PST (UTC-8): next LA midnight is 08:00:00Z
    const winterReset = getNextPacificMidnightUtcIso(new Date("2026-01-15T18:30:00Z"));
    assert.equal(winterReset, "2026-01-16T08:00:00Z");

    // Summer PDT (UTC-7): next LA midnight is 07:00:00Z
    const summerReset = getNextPacificMidnightUtcIso(new Date("2026-07-15T18:30:00Z"));
    assert.equal(summerReset, "2026-07-16T07:00:00Z");

    // Early morning UTC before LA midnight (2026-07-15T05:00:00Z is 2026-07-14 22:00 PDT)
    const beforeLaMidnight = getNextPacificMidnightUtcIso(new Date("2026-07-15T05:00:00Z"));
    assert.equal(beforeLaMidnight, "2026-07-15T07:00:00Z");

    // Spring-forward DST day (2026-03-08 12:00Z -> next midnight is 2026-03-09 in PDT = 07:00:00Z)
    const springForward = getNextPacificMidnightUtcIso(new Date("2026-03-08T12:00:00Z"));
    assert.equal(springForward, "2026-03-09T07:00:00Z");

    // Fall-back DST day (2026-11-01 12:00Z -> next midnight is 2026-11-02 in PST = 08:00:00Z)
    const fallBack = getNextPacificMidnightUtcIso(new Date("2026-11-01T12:00:00Z"));
    assert.equal(fallBack, "2026-11-02T08:00:00Z");

    assert.match(winterReset, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  it("2. Discovers & enriches videos via official YouTube Data API v3 (search.list + 1 batched videos.list), clamps maxResults<=10, and never leaks YOUTUBE_API_KEY", async () => {
    process.env.YOUTUBE_API_KEY = "AIzaSyTestSecretKeyDoNotLeak12345";
    const requestedUrls: string[] = [];

    const mockFetch: typeof fetch = async (input) => {
      const urlStr = typeof input === "string" ? input : input.toString();
      requestedUrls.push(urlStr);

      if (urlStr.includes("/youtube/v3/search")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: { videoId: "vidAlpha001" },
                snippet: {
                  title: "SNCF : grève et plan de transport en France",
                  description: "Point complet sur le trafic SNCF et le budget 2026.",
                  channelId: "ch-1",
                  channelTitle: "France Info",
                  publishedAt: "2026-12-01T10:00:00Z",
                  thumbnails: { high: { url: "https://i.ytimg.com/vi/vidAlpha001/hqdefault.jpg" } },
                },
              },
              {
                id: { videoId: "vidBeta002" },
                snippet: {
                  title: "Commentaire sans rapport",
                  description: "Autre sujet",
                  channelId: "ch-2",
                  channelTitle: "Chaîne Test",
                  publishedAt: "2026-12-02T10:00:00Z",
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (urlStr.includes("/youtube/v3/videos")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "vidAlpha001",
                snippet: {
                  title: "SNCF : grève et plan de transport en France",
                  description: "Point complet sur le trafic SNCF et le budget 2026.",
                  channelId: "ch-1",
                  channelTitle: "France Info",
                  publishedAt: "2026-12-01T10:00:00Z",
                  thumbnails: { high: { url: "https://i.ytimg.com/vi/vidAlpha001/hqdefault.jpg" } },
                },
                contentDetails: { duration: "PT3M42S", caption: "true" },
                statistics: { viewCount: "48210" },
              },
              {
                id: "vidBeta002",
                snippet: {
                  title: "Commentaire sans rapport",
                  description: "Autre sujet",
                  channelId: "ch-2",
                  channelTitle: "Chaîne Test",
                  publishedAt: "2026-12-02T10:00:00Z",
                },
                contentDetails: { duration: "PT1M10S", caption: "false" },
                statistics: { viewCount: "120" },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      throw new Error(`Unexpected external URL: ${urlStr}`);
    };

    const srv = await startTempYouTubeServer({
      fetchImpl: mockFetch,
      now: new Date("2026-12-03T18:00:00Z"),
    });

    try {
      const statusRes = await fetch(`${srv.baseUrl}/api/youtube/status`);
      assert.equal(statusRes.status, 200);
      const statusText = await statusRes.text();
      assert.equal(statusText.includes("AIzaSyTestSecretKeyDoNotLeak12345"), false);
      const statusJson = JSON.parse(statusText);
      assert.equal(statusJson.configured, true);
      assert.equal(statusJson.quota.resetsAt, "2026-12-04T08:00:00Z");

      const discoverRes = await fetch(`${srv.baseUrl}/api/youtube/discover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storyId: "client-only-correlation-99",
          storyTitle: "SNCF : grève annoncée dans les transports",
          facts: ["Le trafic SNCF sera perturbé dès jeudi.", "Budget 2026 débattu."],
          editorialBeats: { quoi: "Grève SNCF", pourLaFrance: "Impact usagers en France" },
          publishedAt: "2026-12-02T12:00:00Z",
          windowDaysBefore: 7,
          windowDaysAfter: 3,
          language: "fr",
          maxResults: 50, // must clamp to 10
          captionsOnly: true,
        }),
      });
      assert.equal(discoverRes.status, 200);
      const discoverText = await discoverRes.text();
      assert.equal(discoverText.includes("AIzaSyTestSecretKeyDoNotLeak12345"), false);
      const payload = JSON.parse(discoverText);

      assert.equal(payload.storyId, "client-only-correlation-99");
      assert.equal(payload.maxResults, 10);
      assert.equal(payload.publishedAfter, "2026-11-25T12:00:00Z");
      assert.equal(payload.publishedBefore, "2026-12-05T12:00:00Z");

      // Exactly 1 search.list + 1 batched videos.list (no HTML or timedtext scraping)
      assert.equal(requestedUrls.length, 2);
      const searchUrl = new URL(requestedUrls[0]);
      assert.equal(searchUrl.searchParams.get("maxResults"), "10");
      assert.equal(searchUrl.searchParams.get("videoCaption"), "closedCaption");
      const videosUrl = new URL(requestedUrls[1]);
      assert.equal(videosUrl.searchParams.get("id"), "vidAlpha001,vidBeta002");

      // captionsOnly=true filters out vidBeta002 (caption: "false")
      assert.equal(payload.items.length, 1);
      assert.equal(payload.items[0].videoId, "vidAlpha001");
      assert.equal(payload.items[0].durationSeconds, 222);
      assert.equal(payload.items[0].durationFormatted, "3:42");
      assert.equal(payload.items[0].researchOnly, true);
      assert.equal(payload.items[0].embedAllowed, false);
      assert.equal(payload.items[0].autoPublishAllowed, false);
      assert.equal(payload.items[0].rightsStatus, "reference_only_unverified");

      // Quota recorded: 100 + 1 = 101
      assert.equal(payload.quota.used, 101);
      assert.equal(payload.quota.resetsAt, "2026-12-04T08:00:00Z");
    } finally {
      await srv.close();
    }
  });

  it("3. Returns clean 503 when YOUTUBE_API_KEY is absent and 429 on quota exhaustion without leaking secrets", async () => {
    delete process.env.YOUTUBE_API_KEY;
    const missingRes = await discoverYouTubeResearchVideos(
      {
        storyId: "corr-1",
        storyTitle: "Réforme énergétique en Europe",
        facts: ["Hausse de 12 % annoncée."],
      },
      { now: new Date("2026-06-10T15:00:00Z") }
    );
    assert.equal(missingRes.success, false);
    assert.equal(missingRes.configured, false);
    assert.equal(missingRes.statusCode, 503);
    assert.equal(getYouTubeQuotaStatus(new Date("2026-06-10T15:00:00Z")).resetsAt, "2026-06-11T07:00:00Z");

    process.env.YOUTUBE_API_KEY = "AIzaSecret99999999999999";
    const quotaFailRes = await discoverYouTubeResearchVideos(
      {
        storyId: "corr-2",
        storyTitle: "Budget européen",
        facts: ["Réunion à Bruxelles."],
      },
      {
        now: new Date("2026-06-10T15:00:00Z"),
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              error: {
                code: 403,
                message: "quotaExceeded for key AIzaSecret99999999999999",
              },
            }),
            { status: 403 }
          ),
      }
    );
    assert.equal(quotaFailRes.success, false);
    assert.equal(quotaFailRes.statusCode, 429);
    assert.equal(quotaFailRes.quota.exhausted, true);
    assert.equal((quotaFailRes.error || "").includes("AIzaSecret99999999999999"), false);
  });

  it("4. Parses valid SRT preserving verbatim multi-line text and rejects WebVTT or malformed timings with French errors", async () => {
    const validSrt =
      "\uFEFF1\r\n" +
      "00:00:01,250 --> 00:00:04,500\r\n" +
      "  Premier bloc :   12,5 % exactement.\r\n" +
      "Deuxième ligne conservée telle quelle !\r\n\r\n" +
      "2\r\n" +
      "00:01:05,000 --> 00:01:09,125\r\n" +
      "Dernière réplique vérifiée.";

    const parsed = parseSrtTranscript(validSrt);
    assert.equal(parsed.cueCount, 2);
    assert.equal(parsed.cues[0].index, 1);
    assert.equal(parsed.cues[0].startSeconds, 1.25);
    assert.equal(parsed.cues[0].endSeconds, 4.5);
    assert.equal(
      parsed.cues[0].text,
      "  Premier bloc :   12,5 % exactement.\nDeuxième ligne conservée telle quelle !"
    );
    assert.equal(parsed.cues[1].startSeconds, 65);
    assert.equal(parsed.totalDurationSeconds, 69.125);

    // Reject WebVTT header
    assert.throws(
      () =>
        parseSrtTranscript("WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nTexte VTT"),
      /WebVTT|virgule/i
    );

    // Reject WebVTT dot milliseconds inside SRT-like block (must NOT conflate `.` and `,`)
    assert.throws(
      () =>
        parseSrtTranscript("1\n00:00:01.250 --> 00:00:03.500\nPoint au lieu de virgule"),
      /minutage SRT invalide/i
    );

    // Reject inverted timing range
    assert.throws(
      () =>
        parseSrtTranscript("1\n00:00:05,000 --> 00:00:02,000\nFin avant début"),
      /strictement postérieure/i
    );

    // Reject invalid seconds (>= 60)
    assert.throws(
      () =>
        parseSrtTranscript("1\n00:00:65,000 --> 00:01:10,000\nSecondes invalides"),
      /minutage SRT invalide/i
    );

    // HTTP endpoint check
    const srv = await startTempYouTubeServer();
    try {
      const badRes = await fetch(`${srv.baseUrl}/api/youtube/transcript/parse-srt`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storyId: "corr-srt",
          srtContent: "1\n00:00:01.000 --> 00:00:02.000\nBad",
        }),
      });
      assert.equal(badRes.status, 400);
      const badJson = await badRes.json();
      assert.equal(badJson.success, false);
      assert.match(badJson.error, /minutage SRT invalide/i);
    } finally {
      await srv.close();
    }
  });

  it("5. Accepts multipart Whisper uploads, rejects localMediaPath, validates size/MIME/ext, enforces timeout, and cleans temp files in finally", async () => {
    const isolatedTempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "p1f-whisper-test-"));

    try {
      // A) Direct unit test: successful transcription & temp cleanup in finally
      let capturedInputPath = "";
      const okRes = await transcribeUploadedMediaWithWhisper(
        {
          fileBuffer: Buffer.from("RIFFfakewavbytes"),
          originalFilename: "../../evil/path/interview.wav",
          mimeType: "audio/wav",
          language: "fr",
          storyId: "corr-whisper-1",
        },
        {
          tempRoot: isolatedTempRoot,
          timeoutMs: 5000,
          commandRunner: async (_cmd, args) => {
            capturedInputPath = args[0];
            const outDir = args[args.indexOf("--output_dir") + 1];
            const stem = path.basename(capturedInputPath, path.extname(capturedInputPath));
            assert.notEqual(stem, "interview"); // random filename used
            fs.writeFileSync(
              path.join(outDir, `${stem}.srt`),
              "1\n00:00:00,500 --> 00:00:03,250\nDéclaration transcrite localement.\n",
              "utf8"
            );
            return { code: 0, signal: null, stdout: "", stderr: "" };
          },
        }
      );

      assert.equal(okRes.success, true);
      assert.equal(okRes.cues.length, 1);
      assert.equal(okRes.transcriptText, "Déclaration transcrite localement.");
      assert.equal(fs.readdirSync(isolatedTempRoot).length, 0); // cleaned up in finally!

      // B) Timeout cleanup in finally
      await assert.rejects(
        () =>
          transcribeUploadedMediaWithWhisper(
            {
              fileBuffer: Buffer.from("RIFFfakewavbytes"),
              originalFilename: "clip.mp3",
              mimeType: "audio/mpeg",
            },
            {
              tempRoot: isolatedTempRoot,
              timeoutMs: 1200,
              commandRunner: async () => ({
                code: null,
                signal: "SIGKILL",
                stdout: "",
                stderr: "",
                timedOut: true,
              }),
            }
          ),
        /expiré/i
      );
      assert.equal(fs.readdirSync(isolatedTempRoot).length, 0);

      // C) HTTP endpoint: reject localMediaPath, reject invalid extension/MIME, accept multipart upload
      const srv = await startTempYouTubeServer({
        whisperTempRoot: isolatedTempRoot,
        whisperRunner: async (_cmd, args) => {
          const outDir = args[args.indexOf("--output_dir") + 1];
          const stem = path.basename(args[0], path.extname(args[0]));
          fs.writeFileSync(
            path.join(outDir, `${stem}.srt`),
            "1\n00:00:01,000 --> 00:00:02,500\nExtrait HTTP multipart.\n",
            "utf8"
          );
          return { code: 0, signal: null, stdout: "", stderr: "" };
        },
      });

      try {
        // Reject JSON body attempting localMediaPath
        const jsonAttempt = await fetch(`${srv.baseUrl}/api/youtube/transcript/whisper`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ localMediaPath: "/etc/passwd" }),
        });
        assert.equal(jsonAttempt.status, 400);

        // Reject multipart containing localMediaPath field
        const boundaryPath = "----BoundaryLocalPath";
        const multipartWithPath = buildMultipartRequest({
          boundary: boundaryPath,
          fields: { localMediaPath: "C:\\secret\\audio.wav" },
          file: {
            fieldName: "file",
            filename: "ok.wav",
            contentType: "audio/wav",
            content: Buffer.from("RIFFwav"),
          },
        });
        const rejectedField = await fetch(`${srv.baseUrl}/api/youtube/transcript/whisper`, {
          method: "POST",
          headers: { "Content-Type": `multipart/form-data; boundary=${boundaryPath}` },
          body: multipartWithPath,
        });
        assert.equal(rejectedField.status, 400);
        const rejectedJson = await rejectedField.json();
        assert.match(rejectedJson.error, /localMediaPath/i);

        // Reject unsafe extension / MIME
        const boundaryBad = "----BoundaryBadExt";
        const multipartBadExt = buildMultipartRequest({
          boundary: boundaryBad,
          file: {
            fieldName: "file",
            filename: "payload.sh",
            contentType: "application/x-sh",
            content: Buffer.from("#!/bin/sh\n"),
          },
        });
        const badExtRes = await fetch(`${srv.baseUrl}/api/youtube/transcript/whisper`, {
          method: "POST",
          headers: { "Content-Type": `multipart/form-data; boundary=${boundaryBad}` },
          body: multipartBadExt,
        });
        assert.equal(badExtRes.status, 415);

        // Valid multipart upload
        const boundaryGood = "----BoundaryGoodWav";
        const multipartGood = buildMultipartRequest({
          boundary: boundaryGood,
          fields: { storyId: "corr-http-1", language: "fr" },
          file: {
            fieldName: "file",
            filename: "extrait.wav",
            contentType: "audio/wav",
            content: Buffer.from("RIFFvalidwavdata"),
          },
        });
        const goodRes = await fetch(`${srv.baseUrl}/api/youtube/transcript/whisper`, {
          method: "POST",
          headers: { "Content-Type": `multipart/form-data; boundary=${boundaryGood}` },
          body: multipartGood,
        });
        assert.equal(goodRes.status, 200);
        const goodJson = await goodRes.json();
        assert.equal(goodJson.success, true);
        assert.equal(goodJson.storyId, "corr-http-1");
        assert.equal(goodJson.transcriptText, "Extrait HTTP multipart.");
        assert.equal(fs.readdirSync(isolatedTempRoot).length, 0);
      } finally {
        await srv.close();
      }
    } finally {
      fs.rmSync(isolatedTempRoot, { recursive: true, force: true });
    }
  });
});
