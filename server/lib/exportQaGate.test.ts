/**
 * Tests ciblés — porte consultative QA export (1f)
 * (`server/lib/exportQaGate.ts`).
 *
 * Couvre le seam testable sans FFmpeg : traduction du rapport JSON
 * `qa-export`, repli `skipped` sur chaque indisponibilité, en-têtes de
 * réponse et délai configurable. La mesure réelle (FFmpeg 8.1.1, export
 * complet) reste une vérification locale Windows — voir le rapport de
 * préparation Milestone 2 Part C, piste export.
 *
 * Exécution : `npx tsx --test server/lib/exportQaGate.test.ts`
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  getQaExportTimeoutMs,
  parseQaExportReport,
  qaResultToHeaders,
  resolveQaExportScriptPath,
  runExportQaAdvisory,
  sanitizeQaHeaderValue,
  QA_EXPORT_TIMEOUT_MS_DEFAULT,
  type QaCommandResult,
  type QaCommandRunner,
} from "./exportQaGate.ts";

function passReport(): string {
  return JSON.stringify({
    tool: "qa-export",
    version: 1,
    verdict: "PASS",
    directives: [],
    unavailable: [],
  });
}

function failReport(): string {
  return JSON.stringify({
    tool: "qa-export",
    version: 1,
    verdict: "FAIL",
    directives: [
      {
        category: "realisation",
        severity: "warning",
        message: "Niveau intégré mesuré -16,5 LUFS, cible -14 LUFS (±1 LU).",
      },
    ],
    unavailable: ["freezedetect"],
  });
}

function fakeRunner(result: QaCommandResult): QaCommandRunner {
  return async () => result;
}

describe("parseQaExportReport", () => {
  it("traduit PASS en pass sans motif", () => {
    assert.deepEqual(parseQaExportReport(passReport()), {
      status: "pass",
      reasons: [],
    });
  });

  it("traduit FAIL en fail avec les directives et les mesures indisponibles", () => {
    assert.deepEqual(parseQaExportReport(failReport()), {
      status: "fail",
      reasons: [
        "Niveau intégré mesuré -16,5 LUFS, cible -14 LUFS (±1 LU).",
        "Mesure indisponible : freezedetect",
      ],
    });
  });

  it("dégrade en skipped sur rapport illisible ou sans verdict, sans lever", () => {
    assert.deepEqual(parseQaExportReport("pas du JSON"), {
      status: "skipped",
      reasons: ["Rapport qa-export illisible."],
    });
    assert.deepEqual(parseQaExportReport(""), {
      status: "skipped",
      reasons: ["Rapport qa-export illisible."],
    });
    assert.deepEqual(parseQaExportReport(JSON.stringify({ verdict: "UNKNOWN" })), {
      status: "skipped",
      reasons: ["Rapport qa-export sans verdict."],
    });
    assert.deepEqual(parseQaExportReport(JSON.stringify({})), {
      status: "skipped",
      reasons: ["Rapport qa-export sans verdict."],
    });
  });
});

describe("runExportQaAdvisory — repli skipped (jamais bloquant)", () => {
  it("dégrade en skipped quand le script qa-export est absent", async () => {
    const qa = await runExportQaAdvisory("/tmp/export-test.mp4", {
      runCommand: fakeRunner({ code: 0, signal: null, stdout: passReport(), stderr: "" }),
      scriptPath: "/tmp/qa-export-absent.mjs",
    });
    assert.deepEqual(qa, {
      status: "skipped",
      reasons: ["Script qa-export introuvable (scripts/qa-export.mjs)."],
    });
  });

  it("dégrade en skipped quand l'exécuteur lève (binaire Node absent, spawn en échec)", async () => {
    const throwing: QaCommandRunner = async () => {
      throw new Error("spawn node ENOENT");
    };
    const qa = await runExportQaAdvisory("/tmp/export-test.mp4", {
      runCommand: throwing,
      scriptPath: import.meta.filename,
    });
    assert.deepEqual(qa, {
      status: "skipped",
      reasons: ["Contrôle qualité indisponible (erreur d'exécution)."],
    });
  });

  it("dégrade en skipped sur délai dépassé et sur code 2 (FFmpeg indisponible)", async () => {
    const timedOut = await runExportQaAdvisory("/tmp/export-test.mp4", {
      runCommand: fakeRunner({ code: null, signal: "SIGTERM", stdout: "", stderr: "", timedOut: true }),
      scriptPath: import.meta.filename,
    });
    assert.deepEqual(timedOut, {
      status: "skipped",
      reasons: ["Contrôle qualité interrompu (délai dépassé)."],
    });

    const noFfmpeg = await runExportQaAdvisory("/tmp/export-test.mp4", {
      runCommand: fakeRunner({ code: 2, signal: null, stdout: "", stderr: "FFmpeg introuvable" }),
      scriptPath: import.meta.filename,
    });
    assert.deepEqual(noFfmpeg, {
      status: "skipped",
      reasons: ["FFmpeg indisponible pour le contrôle qualité."],
    });
  });

  it("traduit les codes 0 et 1 via le rapport, et les autres codes en skipped", async () => {
    const pass = await runExportQaAdvisory("/tmp/export-test.mp4", {
      runCommand: fakeRunner({ code: 0, signal: null, stdout: passReport(), stderr: "" }),
      scriptPath: import.meta.filename,
    });
    assert.deepEqual(pass, { status: "pass", reasons: [] });

    const fail = await runExportQaAdvisory("/tmp/export-test.mp4", {
      runCommand: fakeRunner({ code: 1, signal: null, stdout: failReport(), stderr: "" }),
      scriptPath: import.meta.filename,
    });
    assert.equal(fail.status, "fail");
    assert.equal(fail.reasons.length, 2);

    const other = await runExportQaAdvisory("/tmp/export-test.mp4", {
      runCommand: fakeRunner({ code: 127, signal: null, stdout: "", stderr: "" }),
      scriptPath: import.meta.filename,
    });
    assert.deepEqual(other, {
      status: "skipped",
      reasons: ["Contrôle qualité indisponible."],
    });
  });

  it("invoque le binaire Node courant avec le script, le fichier et --quiet", async () => {
    const seen: Array<{ command: string; args: string[]; timeoutMs?: number }> = [];
    const runner: QaCommandRunner = async (command, args, options) => {
      seen.push({ command, args, timeoutMs: options?.timeoutMs });
      return { code: 0, signal: null, stdout: passReport(), stderr: "" };
    };
    await runExportQaAdvisory("/tmp/export-test.mp4", {
      runCommand: runner,
      // Fichier existant quelconque : seul l'existence du script est vérifiée.
      scriptPath: import.meta.filename,
      timeoutMs: 42_000,
    });
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.command, process.execPath);
    assert.deepEqual(seen[0]?.args, [import.meta.filename, "/tmp/export-test.mp4", "--quiet"]);
    assert.equal(seen[0]?.timeoutMs, 42_000);
  });
});

describe("qaResultToHeaders / sanitizeQaHeaderValue", () => {
  it("porte le statut et les motifs en en-têtes, accents conservés", () => {
    const headers = qaResultToHeaders({
      status: "fail",
      reasons: ["Niveau intégré mesuré -16,5 LUFS, cible -14 LUFS (±1 LU)."],
    });
    assert.equal(headers["X-Qa-Status"], "fail");
    assert.equal(
      headers["X-Qa-Reasons"],
      JSON.stringify(["Niveau intégré mesuré -16,5 LUFS, cible -14 LUFS (±1 LU)."])
    );
  });

  it("remplace les caractères hors latin-1 et les retours à la ligne, plafonne à 4 Kio", () => {
    assert.equal(sanitizeQaHeaderValue("a\rb\nc"), "a?b?c");
    assert.equal(sanitizeQaHeaderValue("emoji 🎉"), "emoji ?");
    assert.equal(sanitizeQaHeaderValue("éèê — ok"), "éèê ? ok");
    const long = sanitizeQaHeaderValue("x".repeat(5000));
    assert.equal(long.length, 4096);
    assert.ok(long.endsWith("..."));
  });
});

describe("getQaExportTimeoutMs / resolveQaExportScriptPath", () => {
  it("lit QA_EXPORT_TIMEOUT_MS, sinon le défaut de 60 s (valeur invalide ignorée)", () => {
    const previous = process.env.QA_EXPORT_TIMEOUT_MS;
    try {
      delete process.env.QA_EXPORT_TIMEOUT_MS;
      assert.equal(getQaExportTimeoutMs(), QA_EXPORT_TIMEOUT_MS_DEFAULT);
      process.env.QA_EXPORT_TIMEOUT_MS = "120000";
      assert.equal(getQaExportTimeoutMs(), 120000);
      process.env.QA_EXPORT_TIMEOUT_MS = "1000";
      assert.equal(getQaExportTimeoutMs(), 5000);
      process.env.QA_EXPORT_TIMEOUT_MS = "n'importe quoi";
      assert.equal(getQaExportTimeoutMs(), QA_EXPORT_TIMEOUT_MS_DEFAULT);
    } finally {
      if (previous === undefined) delete process.env.QA_EXPORT_TIMEOUT_MS;
      else process.env.QA_EXPORT_TIMEOUT_MS = previous;
    }
  });

  it("résout scripts/qa-export.mjs depuis la racine, sauf surcharge explicite", () => {
    const previous = process.env.QA_EXPORT_SCRIPT_PATH;
    try {
      delete process.env.QA_EXPORT_SCRIPT_PATH;
      assert.equal(
        resolveQaExportScriptPath("/projet"),
        "/projet/scripts/qa-export.mjs"
      );
      process.env.QA_EXPORT_SCRIPT_PATH = "/ailleurs/qa.mjs";
      assert.equal(resolveQaExportScriptPath("/projet"), "/ailleurs/qa.mjs");
    } finally {
      if (previous === undefined) delete process.env.QA_EXPORT_SCRIPT_PATH;
      else process.env.QA_EXPORT_SCRIPT_PATH = previous;
    }
  });
});
