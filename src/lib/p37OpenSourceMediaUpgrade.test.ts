import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import {
  clearIndexedDbMemoryFallback,
  configureIndexedDbFactory,
} from "@/lib/indexedDbStorage";
import {
  classifyMediaLicenseRights,
  evaluateSegmentMediaRights,
  isOpenCommonsLicense,
} from "@/lib/renderedMedia";
import {
  lookupLocalEntityVault,
  resetLocalEntityVaultCacheForTesting,
} from "@/services/mediaService";
import {
  buildSceneRenderContext,
  createSceneGeometryCache,
  renderVisualSceneFrame,
} from "@/scenes/registry";
import { renderFrameAtTime } from "@/scenes/renderFrameAtTime";
import {
  buildTimelineSpecFromManuscripts,
  sanitizeSceneForCaptionParity,
} from "@/scenes/renderSpec";
import type { Config, NewsSceneSpec, ProcessedManuscript, SegmentType } from "@/types";
import { createAppServer } from "../../server.ts";
import {
  OPEN_SOURCE_MEDIA_ALLOWED_HOSTS,
  cleanWikimediaHtml,
  isCommercialSafeWikimediaLicense,
  lookupLocalEntityVaultServer,
  parseWikimediaExtMetadata,
  resetMediaProviderCachesForTesting,
  resetOpenverseCooldownForTesting,
  searchNasaImagesServer,
  searchWikipediaEntityMediaServer,
} from "../../server/handlers/mediaHandler.ts";

const ROOT = process.cwd();
const originalFetch = globalThis.fetch;

function makeDefaultConfig(): Config {
  return {
    theme: {
      text: { text: "#FFFFFF", background: "#0F172A" },
      progress: {
        active: { background: "#ED1C24", text: "#FFFFFF" },
        inactive: { background: "rgba(0,0,0,0.5)", text: "#CBD5E1" },
      },
    },
    transition: "cut",
    defaultAudio: true,
    defaultVoice: "fr-FR-RemyMultilingualNeural",
    defaultDuration: "standard",
    defaultMotionPreset: "Actu",
    defaultStylePreset: "e24-modern",
  } as unknown as Config;
}

interface RecordedDrawCall {
  op: string;
  args?: unknown[];
}

function createRecordingCanvasContext() {
  const log: RecordedDrawCall[] = [];
  const state = {
    fillStyles: [] as string[],
    strokeStyles: [] as string[],
    lineWidths: [] as number[],
    texts: [] as string[],
    drawImageCount: 0,
    drawImageArgs: [] as Array<{ x: number; y: number; w: number; h: number }>,
    arcCount: 0,
    clipCount: 0,
    lineToCount: 0,
  };

  let currentFill: unknown = "#000000";
  let currentStroke: unknown = "#000000";
  let currentLineWidth = 1;

  const ctx = {
    canvas: { width: 1080, height: 1920 },
    get fillStyle() {
      return currentFill;
    },
    set fillStyle(val: unknown) {
      currentFill = val;
      if (typeof val === "string") state.fillStyles.push(val);
    },
    get strokeStyle() {
      return currentStroke;
    },
    set strokeStyle(val: unknown) {
      currentStroke = val;
      if (typeof val === "string") state.strokeStyles.push(val);
    },
    get lineWidth() {
      return currentLineWidth;
    },
    set lineWidth(val: number) {
      currentLineWidth = val;
      state.lineWidths.push(val);
    },
    font: "700 24px sans-serif",
    textAlign: "left" as CanvasTextAlign,
    textBaseline: "alphabetic" as CanvasTextBaseline,
    globalAlpha: 1,
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    filter: "none",
    save() {
      log.push({ op: "save" });
    },
    restore() {
      log.push({ op: "restore" });
    },
    translate(x: number, y: number) {
      log.push({ op: "translate", args: [Math.round(x), Math.round(y)] });
    },
    scale(x: number, y: number) {
      log.push({ op: "scale", args: [Number(x.toFixed(4)), Number(y.toFixed(4))] });
    },
    rotate(a: number) {
      log.push({ op: "rotate", args: [Number(a.toFixed(4))] });
    },
    beginPath() {
      log.push({ op: "beginPath" });
    },
    closePath() {
      log.push({ op: "closePath" });
    },
    rect(x: number, y: number, w: number, h: number) {
      log.push({ op: "rect", args: [Math.round(x), Math.round(y), Math.round(w), Math.round(h)] });
    },
    roundRect(x: number, y: number, w: number, h: number, r?: number) {
      log.push({
        op: "roundRect",
        args: [Math.round(x), Math.round(y), Math.round(w), Math.round(h), r ?? 0],
      });
    },
    arc(x: number, y: number, r: number) {
      state.arcCount += 1;
      log.push({ op: "arc", args: [Math.round(x), Math.round(y), Math.round(r)] });
    },
    moveTo(x: number, y: number) {
      log.push({ op: "moveTo", args: [Math.round(x), Math.round(y)] });
    },
    lineTo(x: number, y: number) {
      state.lineToCount += 1;
      log.push({ op: "lineTo", args: [Math.round(x), Math.round(y)] });
    },
    bezierCurveTo() {
      log.push({ op: "bezierCurveTo" });
    },
    quadraticCurveTo() {
      log.push({ op: "quadraticCurveTo" });
    },
    clip() {
      state.clipCount += 1;
      log.push({ op: "clip" });
    },
    fill() {
      log.push({ op: "fill", args: [typeof currentFill === "string" ? currentFill : "grad"] });
    },
    stroke() {
      log.push({
        op: "stroke",
        args: [typeof currentStroke === "string" ? currentStroke : "grad", currentLineWidth],
      });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      log.push({ op: "fillRect", args: [Math.round(x), Math.round(y), Math.round(w), Math.round(h)] });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      log.push({ op: "strokeRect", args: [Math.round(x), Math.round(y), Math.round(w), Math.round(h)] });
    },
    clearRect(x: number, y: number, w: number, h: number) {
      log.push({ op: "clearRect", args: [Math.round(x), Math.round(y), Math.round(w), Math.round(h)] });
    },
    setLineDash() {},
    drawImage(_img: unknown, x: number, y: number, w?: number, h?: number) {
      state.drawImageCount += 1;
      const rw = w ? Math.round(w) : 0;
      const rh = h ? Math.round(h) : 0;
      state.drawImageArgs.push({ x: Math.round(x), y: Math.round(y), w: rw, h: rh });
      log.push({ op: "drawImage", args: [Math.round(x), Math.round(y), rw, rh] });
    },
    fillText(text: string, x: number, y: number) {
      state.texts.push(text);
      log.push({ op: "fillText", args: [text, Math.round(x), Math.round(y)] });
    },
    strokeText(text: string, x: number, y: number) {
      state.texts.push(text);
      log.push({ op: "strokeText", args: [text, Math.round(x), Math.round(y)] });
    },
    measureText(text: string) {
      const match = String(this.font).match(/(\d+(?:\.\d+)?)px/);
      const px = match ? Number(match[1]) : 20;
      return { width: text.length * px * 0.56 };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
  } as unknown as CanvasRenderingContext2D;

  return { ctx, log, state };
}

class MockPath2D {
  constructor(_path?: string) {}
}

function makeServer(cwd: string): Promise<{ server: http.Server; baseUrl: string }> {
  const server = createAppServer({ distDir: path.join(cwd, "dist"), cwd });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      assert.ok(addr && typeof addr === "object");
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  configureIndexedDbFactory(null);
  clearIndexedDbMemoryFallback();
  resetMediaProviderCachesForTesting();
  resetOpenverseCooldownForTesting();
  resetLocalEntityVaultCacheForTesting();
});

describe("P3.7 — Open-Source Media Intelligence (Wikipedia/Wikimedia, NASA, Local Entity Vault & Deterministic Ken Burns)", () => {
  it("1. Parses Wikimedia extmetadata cleanly and enforces P0-A commercial-safe license filtering", () => {
    // 1a. HTML + entity-encoded tag stripping & URL removal
    assert.equal(
      cleanWikimediaHtml('<a href="https://commons.wikimedia.org/wiki/User:Jean">Jean Dupont</a> &amp; &lt;b&gt;Agence&lt;/b&gt;'),
      "Jean Dupont & Agence"
    );

    const parsed = parseWikimediaExtMetadata(
      {
        Artist: { value: '<span class="fn"><a href="https://example.org/p">Marie Curie Lab</a></span>' },
        LicenseShortName: { value: "CC BY-SA 4.0" },
        LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0/" },
        ImageDescription: { value: "<p>Portrait officiel à Paris.</p>" },
        DateTimeOriginal: { value: "2024-06-15" },
        Categories: { value: "Paris|Institutions" },
        City: { value: "Paris" },
        Country: { value: "France" },
      },
      "File:Portrait_Paris.jpg"
    );

    assert.equal(parsed.artist, "Marie Curie Lab");
    assert.equal(parsed.license, "CC BY-SA 4.0");
    assert.equal(parsed.licenseUrl, "https://creativecommons.org/licenses/by-sa/4.0/");
    assert.equal(parsed.description, "Portrait officiel à Paris.");
    assert.equal(parsed.capturedAt, "2024-06-15");
    assert.deepEqual(parsed.tags, ["Paris", "Institutions"]);
    assert.equal(parsed.locationHint, "Paris, France");

    // 1b. Commercial-safe license classifier (accept PD/CC0/CC-BY/CC-BY-SA, reject NC/ND/Unknown/All Rights Reserved)
    for (const safeLic of ["Public Domain", "CC0", "CC0 1.0", "CC BY 4.0", "CC BY-SA 4.0"]) {
      assert.equal(isCommercialSafeWikimediaLicense(safeLic), true, `${safeLic} must be accepted`);
      assert.equal(isOpenCommonsLicense(safeLic), true, `${safeLic} must pass isOpenCommonsLicense`);
    }

    for (const blockedLic of ["CC BY-NC 4.0", "CC BY-ND 4.0", "CC BY-NC-SA 4.0", "Unknown", "All Rights Reserved"]) {
      assert.equal(isCommercialSafeWikimediaLicense(blockedLic), false, `${blockedLic} must be rejected`);
      assert.equal(isOpenCommonsLicense(blockedLic), false, `${blockedLic} must fail isOpenCommonsLicense`);
    }

    // 1c. License classification & P0-A segment rights gate block NC/ND/Unknown/All Rights Reserved and accept Public Domain/CC BY-SA
    assert.equal(classifyMediaLicenseRights("CC BY-NC 4.0").commercialUseRestricted, true);
    assert.equal(classifyMediaLicenseRights("CC BY-ND 4.0").noDerivativesRestriction, true);
    assert.equal(classifyMediaLicenseRights("Unknown").state, "missing_license");
    assert.equal(classifyMediaLicenseRights("All Rights Reserved").state, "rejected");
    assert.equal(classifyMediaLicenseRights("Public Domain").state, "verified_permitted");
    assert.equal(classifyMediaLicenseRights("CC BY-SA 4.0").state, "verified_permitted");

    const makeTestSegment = (
      license: string,
      editorialUseAllowed = true,
      licenseValidated = true
    ): SegmentType => ({
      id: `seg-${license}`,
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      text: "Information vérifiée.",
      start: 0,
      end: 4,
      mainMedia: {
        type: "image",
        url: "https://upload.wikimedia.org/wikipedia/commons/test.jpg",
        provider: "wikimedia",
        source: "Wikimedia Commons",
        author: "Jean Dupont",
        license,
        licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
        editorialUseAllowed,
        licenseValidated,
        description: "Photographie documentaire",
      },
    });

    assert.equal(evaluateSegmentMediaRights(makeTestSegment("CC BY-NC 4.0", false)).isBlocked, true);
    assert.equal(evaluateSegmentMediaRights(makeTestSegment("CC BY-ND 4.0", false)).isBlocked, true);
    assert.equal(evaluateSegmentMediaRights(makeTestSegment("CC BY-ND 4.0", true, false)).isBlocked, true);
    assert.equal(evaluateSegmentMediaRights(makeTestSegment("Unknown")).isBlocked, true);
    assert.equal(evaluateSegmentMediaRights(makeTestSegment("All Rights Reserved")).isBlocked, true);
    assert.equal(evaluateSegmentMediaRights(makeTestSegment("Public Domain")).isBlocked, false);
    assert.equal(evaluateSegmentMediaRights(makeTestSegment("CC BY-SA 4.0")).isBlocked, false);
  });

  it("2. Resolves Wikipedia/Commons entity portraits & NASA Images API with SSRF allowlist and HTTPS upgrade", async () => {
    for (const requiredHost of [
      "fr.wikipedia.org",
      "en.wikipedia.org",
      "commons.wikimedia.org",
      "upload.wikimedia.org",
      "images-api.nasa.gov",
      "images-assets.nasa.gov",
    ]) {
      assert.ok(
        OPEN_SOURCE_MEDIA_ALLOWED_HOSTS.includes(requiredHost as (typeof OPEN_SOURCE_MEDIA_ALLOWED_HOSTS)[number]),
        `${requiredHost} must be in OPEN_SOURCE_MEDIA_ALLOWED_HOSTS`
      );
    }

    const publicLookup = (async () => [
      { address: "93.184.216.34", family: 4 },
    ]) as unknown as NonNullable<Parameters<typeof searchNasaImagesServer>[2]>["lookupImpl"];

    // 2a. Wikipedia -> Commons entity resolution strips HTML and rejects NC files in favor of commercial-safe files
    const wikiFetch = (async (input: RequestInfo | URL) => {
      const urlStr = String(input);
      if (urlStr.startsWith("https://fr.wikipedia.org/w/api.php")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                "123": {
                  pageid: 123,
                  title: "Emmanuel Macron",
                  pageimage: "Emmanuel_Macron_2024.jpg",
                  original: {
                    source: "https://upload.wikimedia.org/wikipedia/commons/Emmanuel_Macron_2024.jpg",
                    width: 800,
                    height: 1200,
                  },
                },
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (urlStr.startsWith("https://commons.wikimedia.org/w/api.php")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                "900": {
                  pageid: 900,
                  title: "File:Emmanuel Macron 2024.jpg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/e/e1/Emmanuel_Macron_2024.jpg",
                      thumburl: "https://upload.wikimedia.org/wikipedia/commons/thumb/e/e1/Emmanuel_Macron_2024.jpg/1000px-Emmanuel_Macron_2024.jpg",
                      descriptionurl: "https://commons.wikimedia.org/wiki/File:Emmanuel_Macron_2024.jpg",
                      width: 800,
                      height: 1200,
                      extmetadata: {
                        Artist: { value: '<a href="https://commons.wikimedia.org/wiki/User:Photographe">Présidence officielle</a>' },
                        LicenseShortName: { value: "CC BY 4.0" },
                        LicenseUrl: { value: "https://creativecommons.org/licenses/by/4.0/" },
                      },
                    },
                  ],
                },
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const entityRes = await searchWikipediaEntityMediaServer("Emmanuel Macron", {
      entityKind: "who",
      lookupImpl: publicLookup,
      fetchImpl: wikiFetch,
    });
    assert.equal(entityRes.ok, true);
    assert.equal(entityRes.items.length, 1);
    assert.equal(entityRes.items[0].provider, "wikimedia");
    assert.equal(entityRes.items[0].mediaRole, "leader-portrait");
    assert.equal(entityRes.items[0].attribution, "Wikimedia Commons • Présidence officielle • CC BY 4.0");
    assert.equal(entityRes.items[0].editorialUseAllowed, true);

    // 2b. SSRF block on Wikipedia redirect to loopback
    const ssrfWiki = await searchWikipediaEntityMediaServer("Paris", {
      lookupImpl: publicLookup,
      fetchImpl: (async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://127.0.0.1/admin" },
        })) as typeof fetch,
    });
    assert.equal(ssrfWiki.ok, false);
    assert.equal(ssrfWiki.status, 403);

    // 2c. NASA Images API upgrades http://images-assets.nasa.gov/ to https:// and sets Public Domain attribution
    const nasaRes = await searchNasaImagesServer("artemis moon", 5, {
      lookupImpl: publicLookup,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const urlStr = String(input);
        assert.match(urlStr, /^https:\/\/images-api\.nasa\.gov\/search\?q=artemis%20moon&media_type=image/);
        return new Response(
          JSON.stringify({
            collection: {
              items: [
                {
                  data: [
                    {
                      nasa_id: "ARTEMIS-001",
                      title: "<b>Fusée Artemis</b>",
                      description: "Décollage lunaire depuis Cap Canaveral.",
                      center: "KSC",
                      photographer: "NASA/Joel Kowsky",
                      date_created: "2024-11-16T10:00:00Z",
                      keywords: ["Artemis", "Moon"],
                    },
                  ],
                  links: [
                    {
                      href: "http://images-assets.nasa.gov/image/ARTEMIS-001/ARTEMIS-001~medium.jpg",
                      rel: "preview",
                      render: "image",
                      width: 1280,
                      height: 853,
                    },
                  ],
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as typeof fetch,
    });
    assert.equal(nasaRes.ok, true);
    assert.equal(nasaRes.items.length, 1);
    assert.equal(nasaRes.items[0].provider, "nasa");
    assert.equal(nasaRes.items[0].url, "https://images-assets.nasa.gov/image/ARTEMIS-001/ARTEMIS-001~medium.jpg");
    assert.equal(nasaRes.items[0].license, "Public Domain");
    assert.equal(nasaRes.items[0].attribution, "NASA • Public Domain");
    assert.equal(nasaRes.items[0].title, "Fusée Artemis");

    // 2d. SSRF block on NASA redirect to metadata IP
    const ssrfNasa = await searchNasaImagesServer("mars", 5, {
      lookupImpl: publicLookup,
      fetchImpl: (async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://169.254.169.254/latest/meta-data" },
        })) as typeof fetch,
    });
    assert.equal(ssrfNasa.ok, false);
    assert.equal(ssrfNasa.status, 403);

    // 2e. HTTP endpoint validation for /api/media/nasa (400 missing query, 405 non-GET) & local vault in /api/media/search
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p37-media-"));
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    const { server, baseUrl } = await makeServer(tmpDir);
    try {
      const badMethod = await originalFetch(`${baseUrl}/api/media/nasa?query=mars`, { method: "POST" });
      assert.equal(badMethod.status, 405);

      const missingQuery = await originalFetch(`${baseUrl}/api/media/nasa`);
      assert.equal(missingQuery.status, 400);

      // /api/media/search with entity hits local entity vault offline first
      const searchVault = await originalFetch(
        `${baseUrl}/api/media/search?entity=${encodeURIComponent("Palais de l'Élysée")}&providers=pixabay`
      );
      assert.equal(searchVault.status, 200);
      const vaultJson = (await searchVault.json()) as {
        success: boolean;
        items: Array<{ id: string; url: string; attribution: string }>;
      };
      assert.equal(vaultJson.success, true);
      assert.ok(vaultJson.items.length >= 1);
      assert.equal(vaultJson.items[0].url, "/assets/entities/palais_elysee.svg");
      assert.match(vaultJson.items[0].attribution, /Wikimedia Commons/i);
    } finally {
      await closeServer(server);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("3. Resolves Local Entity Vault offline across all 8 bundled 1200x800 SVG assets", async () => {
    const manifestPath = path.join(ROOT, "public", "assets", "entities", "manifest.json");
    assert.equal(fs.existsSync(manifestPath), true, "Entity vault manifest.json must exist");

    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      entities: Array<{ key: string; label: string; url: string; width: number; height: number }>;
    };
    assert.equal(manifest.entities.length, 8, "Expected 8 bundled entity vault assets");

    for (const entry of manifest.entities) {
      const relAsset = entry.url.replace(/^\/+/, "");
      const absAsset = path.join(ROOT, "public", relAsset);
      assert.equal(fs.existsSync(absAsset), true, `Missing SVG asset: ${relAsset}`);
      const svgContent = fs.readFileSync(absAsset, "utf8");
      assert.ok(svgContent.length > 100, `SVG asset ${relAsset} must be non-empty`);
      assert.match(svgContent, /<svg[^>]+viewBox="0 0 1200 800"/i);
      assert.doesNotMatch(svgContent, /<script/i);
      assert.equal(entry.width, 1200);
      assert.equal(entry.height, 800);
    }

    // Server-side lookup
    const elyseeServer = lookupLocalEntityVaultServer("Palais de l'Élysée");
    assert.equal(elyseeServer.length, 1);
    assert.equal(elyseeServer[0].url, "/assets/entities/palais_elysee.svg");
    assert.equal(elyseeServer[0].editorialUseAllowed, true);

    const bceServer = lookupLocalEntityVaultServer("Banque centrale européenne");
    assert.equal(bceServer.length, 1);
    assert.equal(bceServer[0].url, "/assets/entities/bce_francfort.svg");

    // Client-side offline lookup
    const clientMatches = await lookupLocalEntityVault(["NASA", "Tour Eiffel"]);
    const urls = clientMatches.map((m) => m.url);
    assert.ok(urls.includes("/assets/entities/nasa_centre_spatial.svg"));
    assert.ok(urls.includes("/assets/entities/tour_eiffel.svg"));
  });

  it("4. Enforces deterministic Ken Burns progression, auto circular portrait framing, attribution placement, and Preview/Export parity", () => {
    const originalPath2D = globalThis.Path2D;
    globalThis.Path2D = MockPath2D as unknown as typeof Path2D;

    try {
      const portraitImg = {
        naturalWidth: 800,
        naturalHeight: 1200,
        width: 800,
        height: 1200,
        complete: true,
      } as unknown as HTMLImageElement;

      const landscapeNasaImg = {
        naturalWidth: 1280,
        naturalHeight: 853,
        width: 1280,
        height: 853,
        complete: true,
      } as unknown as HTMLImageElement;

      // 4a. Auto circular portrait framing triggers even WITHOUT explicit mediaRole when height > width * 1.05
      const mapSpec = sanitizeSceneForCaptionParity({
        type: "offline-map",
        provenance: "VERIFIED_PRESS",
        sourceLabel: "Wikimedia Commons",
        mediaUrl: "https://upload.wikimedia.org/commons/portrait-auto.jpg",
        mediaAttribution: "Wikimedia Commons • Jean Dupont • CC BY 4.0",
        mediaLicense: "CC BY 4.0",
        location: { name: "Paris", lat: 48.8566, lon: 2.3522, zoomStart: 6 },
      }) as NewsSceneSpec;

      const portraitSeg: SegmentType = {
        id: "seg-auto-portrait",
        type: "segment",
        mood: "neutral",
        style: "bottom",
        cameraMovement: "zoom-in",
        text: "Déclaration officielle attendue à Paris ce matin.",
        start: 0,
        end: 4,
        scene: mapSpec,
      };

      const mapRec = createRecordingCanvasContext();
      renderVisualSceneFrame(
        mapRec.ctx,
        mapSpec,
        buildSceneRenderContext({
          segmentId: "seg-auto-portrait",
          segment: portraitSeg,
          width: 1080,
          height: 1920,
          currentTime: 2.0,
          segmentStart: 0,
          segmentEnd: 4,
          cleanCaption: portraitSeg.text,
          cache: createSceneGeometryCache(),
          stylePreset: "e24-modern",
          backgroundImage: portraitImg,
        })
      );

      assert.ok(mapRec.state.arcCount >= 3, "Auto portrait ratio must trigger circular arc clip & border");
      assert.ok(mapRec.state.lineWidths.includes(3), "Circular portrait must draw 3px white border");
      assert.ok(mapRec.state.strokeStyles.includes("#FFFFFF"));
      assert.ok(
        mapRec.log.some(
          (entry) =>
            entry.op === "stroke" &&
            Array.isArray(entry.args) &&
            entry.args[0] === "#FFFFFF" &&
            entry.args[1] === 2
        ),
        "Map pin connector must draw 2px #FFFFFF leader line"
      );
      assert.ok(
        mapRec.state.texts.includes("Wikimedia Commons • Jean Dupont • CC BY 4.0"),
        "Attribution pill must render full clean Wikimedia attribution"
      );

      // 4b. Deterministic Ken Burns scale progression (1.0 -> 1.07) across progress=0 and progress=1
      const nasaScene = sanitizeSceneForCaptionParity({
        type: "layered-illustration",
        provenance: "VERIFIED_PRESS",
        sourceLabel: "NASA",
        title: "Mission lunaire Artemis",
        mediaUrl: "https://images-assets.nasa.gov/image/ARTEMIS-001/ARTEMIS-001~medium.jpg",
        mediaAttribution: "NASA • Public Domain",
        mediaLicense: "Public Domain",
        layers: [{ id: "sky-nasa", shape: "sky", xNorm: 0.5, yNorm: 0.25, scale: 1 }],
      }) as NewsSceneSpec;

      const nasaSeg: SegmentType = {
        id: "seg-nasa-kb",
        type: "segment",
        mood: "neutral",
        style: "bottom",
        cameraMovement: "zoom-in",
        text: "Nouvelle étape confirmée pour le programme spatial Artemis.",
        start: 4,
        end: 8,
        scene: nasaScene,
      };

      const startRec = createRecordingCanvasContext();
      renderVisualSceneFrame(
        startRec.ctx,
        nasaScene,
        buildSceneRenderContext({
          segmentId: "seg-nasa-kb",
          segment: nasaSeg,
          width: 1080,
          height: 1920,
          currentTime: 4.0,
          segmentStart: 4,
          segmentEnd: 8,
          cleanCaption: nasaSeg.text,
          cache: createSceneGeometryCache(),
          stylePreset: "e24-modern",
          backgroundImage: landscapeNasaImg,
        })
      );

      const endRec = createRecordingCanvasContext();
      renderVisualSceneFrame(
        endRec.ctx,
        nasaScene,
        buildSceneRenderContext({
          segmentId: "seg-nasa-kb",
          segment: nasaSeg,
          width: 1080,
          height: 1920,
          currentTime: 8.0,
          segmentStart: 4,
          segmentEnd: 8,
          cleanCaption: nasaSeg.text,
          cache: createSceneGeometryCache(),
          stylePreset: "e24-modern",
          backgroundImage: landscapeNasaImg,
        })
      );

      assert.ok(startRec.state.drawImageArgs.length >= 1 && endRec.state.drawImageArgs.length >= 1);
      const startDraw = startRec.state.drawImageArgs[0];
      const endDraw = endRec.state.drawImageArgs[0];
      assert.ok(
        endDraw.w > startDraw.w && endDraw.h > startDraw.h,
        `Ken Burns must smoothly zoom image from progress=0 (${startDraw.w}x${startDraw.h}) to progress=1 (${endDraw.w}x${endDraw.h})`
      );
      assert.ok(
        Math.abs(endDraw.w / startDraw.w - 1.07) < 0.02,
        `Expected ~1.07x Ken Burns ratio, got ${(endDraw.w / startDraw.w).toFixed(4)}`
      );

      // 4c. Bit-for-bit Preview vs Export parity via renderFrameAtTime + caption separation
      const manuscript: ProcessedManuscript = {
        meta: { title: "Dossier Spatial" },
        segments: [portraitSeg, nasaSeg],
        media: [],
      };
      const { timelineSpec } = buildTimelineSpecFromManuscripts([manuscript]);
      const loadedImages = new Map<string, HTMLImageElement | null>([
        ["https://upload.wikimedia.org/commons/portrait-auto.jpg", portraitImg],
        ["https://images-assets.nasa.gov/image/ARTEMIS-001/ARTEMIS-001~medium.jpg", landscapeNasaImg],
      ]);

      for (const sampleTime of [0.5, 3.5, 5.5, 7.5]) {
        const previewRec = createRecordingCanvasContext();
        const exportRec = createRecordingCanvasContext();
        const resPreview = renderFrameAtTime(previewRec.ctx, {
          timeSec: sampleTime,
          manuscripts: [manuscript],
          timelineSpec,
          width: 1080,
          height: 1920,
          loadedImages,
          sceneCache: createSceneGeometryCache(),
          stylePreset: "e24-modern",
          playerConfig: { colors: makeDefaultConfig().theme } as unknown as Config["player"],
        });
        const resExport = renderFrameAtTime(exportRec.ctx, {
          timeSec: sampleTime,
          manuscripts: [manuscript],
          timelineSpec,
          width: 1080,
          height: 1920,
          loadedImages,
          sceneCache: createSceneGeometryCache(),
          stylePreset: "e24-modern",
          playerConfig: { colors: makeDefaultConfig().theme } as unknown as Config["player"],
        });

        assert.deepEqual(
          previewRec.log,
          exportRec.log,
          `Preview and Export Canvas logs must be identical at t=${sampleTime}s`
        );
        assert.ok(resPreview.subtitleBox, "Bottom subtitles must still render cleanly");
        if (sampleTime >= 4) {
          assert.equal(resPreview.attributionText, "NASA • Public Domain");
        } else {
          assert.equal(resPreview.attributionText, "Wikimedia Commons • Jean Dupont • CC BY 4.0");
        }
      }
    } finally {
      globalThis.Path2D = originalPath2D;
    }
  });
});
