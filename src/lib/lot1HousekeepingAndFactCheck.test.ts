import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import {
  aiProvenanceSidecarSchema,
  type ArticleSourceData,
  type SegmentType,
} from "../types/index.ts";
import { verifyScriptAgainstSource } from "./editorialVerifier.ts";
import {
  generatePollinationsImageServer,
  serveCachedMediaFile,
} from "../../server/handlers/mediaHandler.ts";

function makeSegment(id: string, text: string): SegmentType {
  return {
    id,
    type: "segment",
    mood: "neutral",
    style: "bottom",
    cameraMovement: "zoom-in",
    text,
    texts: [
      {
        type: "text",
        line_id: 1,
        text,
        who: "default",
        start: 0,
        end: 4,
        displayText: text,
      },
    ],
    images: [],
  };
}

function makeSource(content: string, title = "Dépêche source"): ArticleSourceData {
  return {
    title,
    content,
    importedAt: "2026-12-13T10:00:00.000Z",
    fetcherId: "rss",
  };
}

test("LOT-1 #1: 'une réforme importante' against a source without 'une' or '1' produces 0 numeric alerts", () => {
  const report = verifyScriptAgainstSource(
    [makeSegment("seg-une", "Le Parlement examine une réforme importante dès lundi.")],
    makeSource("Le Parlement examine le projet de loi des finances dès lundi.")
  );

  const numericAlerts = report.alerts.filter((a) => a.category === "chiffre");
  assert.equal(numericAlerts.length, 0);
});

test("LOT-1 #2: 'deux milliards' against a source without that amount still triggers a numeric alert", () => {
  const report = verifyScriptAgainstSource(
    [makeSegment("seg-deux-milliards", "Ce programme mobilise deux milliards d'euros.")],
    makeSource("Ce programme public concerne la transition énergétique.")
  );

  const numericAlerts = report.alerts.filter((a) => a.category === "chiffre");
  assert.ok(numericAlerts.length >= 1, "Expected numeric alert for 'deux milliards'");
  assert.ok(
    numericAlerts.some((a) => a.term === "milliards" || a.term === "deux"),
    `Unexpected alert terms: ${numericAlerts.map((a) => a.term).join(", ")}`
  );
});

test("LOT-1 #3: 'un million', 'millions', 'milliard', 'milliards' and unit-bound 'un'/'une' are recognized consistently", () => {
  // Singular & plural corroboration across 1 000 000 / 1 000 000 000 and words
  const okMillion = verifyScriptAgainstSource(
    [makeSegment("s1", "L'aide représente un million d'euros pour les communes.")],
    makeSource("L'aide représente 1 000 000 d'euros pour les communes.")
  );
  assert.equal(okMillion.alerts.filter((a) => a.category === "chiffre").length, 0);

  const okMillionsPlural = verifyScriptAgainstSource(
    [makeSegment("s2", "Trois millions de foyers sont concernés.")],
    makeSource("3 million de foyers sont concernés par la mesure.")
  );
  assert.equal(okMillionsPlural.alerts.filter((a) => a.category === "chiffre").length, 0);

  const okMilliard = verifyScriptAgainstSource(
    [makeSegment("s3", "Le fonds atteint un milliard d'euros et deux milliards prévus en 2027.")],
    makeSource("Le fonds atteint 1 000 000 000 d'euros et 2 milliard prévus en 2027.")
  );
  assert.equal(okMilliard.alerts.filter((a) => a.category === "chiffre").length, 0);

  // Invented "un" before a unit or multiplier MUST still flag
  const badUnMillion = verifyScriptAgainstSource(
    [makeSegment("s4", "Le plan prévoit un million d'euros et un pour cent de baisse.")],
    makeSource("Le plan prévoit 4 millions d'euros et 5 % de baisse.")
  );
  const badTerms = badUnMillion.alerts
    .filter((a) => a.category === "chiffre")
    .map((a) => a.term);
  assert.ok(
    badTerms.includes("un"),
    `Expected 'un' to flag when source has 4 millions / 5 %, got: ${badTerms.join(", ")}`
  );
});

test("LOT-1 #4 & #6: newly written .meta.json sidecars include schemaVersion '1.0', provider 'generated', SHA-256 verification, and 409 on tamper", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lot1-media-"));
  const prevMediaDir = process.env.MEDIA_CACHE_DIR;
  process.env.MEDIA_CACHE_DIR = tmpDir;

  const pngBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]);
  const expectedSha = crypto.createHash("sha256").update(pngBytes).digest("hex").toLowerCase();

  let server: http.Server | null = null;
  try {
    const genRes = await generatePollinationsImageServer({
      prompt: "Bâtiment public institutionnel en lumière naturelle",
      seed: 12345,
      mediaDir: tmpDir,
      fetchImpl: async () =>
        new Response(pngBytes, {
          status: 200,
          headers: { "Content-Type": "image/png" },
        }),
    });

    assert.equal(genRes.ok, true);
    assert.ok(genRes.item?.provenanceSidecarUrl);

    server = http.createServer((req, res) => {
      const urlPath = (req.url || "").split("?")[0];
      if (urlPath.startsWith("/api/media/cached/")) {
        serveCachedMediaFile(urlPath.slice("/api/media/cached/".length), res);
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");

    const sidecarUrl = `http://127.0.0.1:${addr.port}${genRes.item.provenanceSidecarUrl}`;
    const res = await fetch(sidecarUrl);
    assert.equal(res.status, 200);
    const rawSidecar = await res.json();

    assert.equal(rawSidecar.schemaVersion, "1.0");
    assert.equal(rawSidecar.provider, "generated");
    assert.equal(rawSidecar.imageSha256, expectedSha);
    assert.equal(rawSidecar.generatedByAi, true);
    assert.equal(rawSidecar.provenance, "AI_RECONSTRUCTION");
    assert.equal(rawSidecar.visualStatus, "pending_review");
    assert.equal(
      rawSidecar.digitalSourceType,
      "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"
    );

    const parsed = aiProvenanceSidecarSchema.parse(rawSidecar);
    assert.equal(parsed.schemaVersion, "1.0");
    assert.equal(parsed.provider, "generated");
    assert.equal(parsed.imageSha256, expectedSha);

    // Tamper image bytes -> HTTP 409 preserved
    const imgPath = path.join(tmpDir, path.basename(genRes.item.url));
    const corrupted = Buffer.from(pngBytes);
    corrupted[corrupted.length - 1] ^= 0xff;
    fs.writeFileSync(imgPath, corrupted);

    const tamperRes = await fetch(sidecarUrl);
    assert.equal(tamperRes.status, 409);
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (prevMediaDir === undefined) {
      delete process.env.MEDIA_CACHE_DIR;
    } else {
      process.env.MEDIA_CACHE_DIR = prevMediaDir;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("LOT-1 #5: old-format sidecars (schemaVersion: 1, missing provider) still parse and normalize cleanly", () => {
  const legacySidecar = {
    schemaVersion: 1,
    mediaId: "ai-legacy-1",
    assetUrl: "/api/media/cached/ai-legacy-1.png",
    sidecarUrl: "/api/media/cached/ai-legacy-1.png.meta.json",
    provenance: "AI_RECONSTRUCTION",
    generatedByAi: true,
    visualStatus: "approved",
    disclosureLabel: "Reconstitution visuelle",
    digitalSourceType:
      "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
    imageSha256: "a".repeat(64),
    promptSummary: "Illustration historique",
    generatorProvider: "pollinations",
    editorialUseAllowed: true,
    documentaryCertificationAllowed: false,
    createdAt: "2026-01-01T00:00:00.000Z",
  };

  const parsed = aiProvenanceSidecarSchema.parse(legacySidecar);
  assert.equal(parsed.schemaVersion, "1.0");
  assert.equal(parsed.provider, "generated");
  assert.equal(parsed.imageSha256, "a".repeat(64));
  assert.equal(parsed.generatorProvider, "pollinations");
});

test("LOT-1 #7: api and plugins remain while active code has zero dangling imports to legacy directories (cms, player, fetchers)", () => {
  const root = process.cwd();
  for (const preservedDir of ["api", "plugins"]) {
    assert.equal(
      fs.existsSync(path.join(root, preservedDir)),
      true,
      `Referenced directory '${preservedDir}/' must be preserved`
    );
  }

  // Verify no active TS/JS file imports from cms/, player/, or fetchers/
  const scanRoots = [
    path.join(root, "src"),
    path.join(root, "server"),
    path.join(root, "server.ts"),
  ];
  const badImportRe = /(?:from|import\s*\(?|require\()\s*['"`](?:\.\.?\/)+(?:cms|player|fetchers)(?:\/|['"`])/;

  function walk(targetPath: string, hits: string[]): void {
    const stat = fs.statSync(targetPath);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(targetPath)) {
        walk(path.join(targetPath, entry), hits);
      }
      return;
    }
    if (!/\.(ts|tsx|js|mjs|cjs)$/.test(targetPath)) return;
    const content = fs.readFileSync(targetPath, "utf8");
    if (badImportRe.test(content)) {
      hits.push(path.relative(root, targetPath));
    }
  }

  const hits: string[] = [];
  for (const p of scanRoots) {
    if (fs.existsSync(p)) walk(p, hits);
  }
  assert.deepEqual(hits, [], `Unexpected imports referencing deleted directories: ${hits.join(", ")}`);
});
