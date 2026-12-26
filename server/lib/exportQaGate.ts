/**
 * Porte consultative QA export (1f) — `scripts/qa-export.mjs` branchée aux
 * points de fin d'export MP4 (`transcodeHandler.ts`), sans jamais bloquer.
 *
 * Principe :
 * - `qa-export.mjs` mesure un MP4 déjà encodé (LUFS, crête vraie, silences,
 *   noir, gel) et rend un verdict `PASS` / `FAIL` ; il ne modifie ni le
 *   fichier ni la chaîne d'encodage.
 * - La porte est CONSULTATIVE : le résultat est consigné dans la réponse
 *   d'export (`X-Qa-Status` / `X-Qa-Reasons`) et dans le journal serveur,
 *   sans changer la sortie encodée et sans jamais faire échouer un export.
 *   Toute indisponibilité (script absent, FFmpeg absent, délai dépassé,
 *   rapport illisible, erreur d'exécution) dégrade en
 *   `qa: { status: "skipped", reasons: [...] }`.
 *
 * Pourquoi un processus enfant, et non un import : `scripts/qa-export.mjs`
 * exécute `main()` et `process.exit()` dès son chargement ; l'importer
 * lancerait le CLI sur les arguments du serveur puis terminerait le
 * processus. La mesure passe donc par `process.execPath` (le binaire Node
 * courant, sans dépendance au PATH Windows) avec un délai borné
 * (`QA_EXPORT_TIMEOUT_MS`, défaut 60 s).
 *
 * Consignation : les routes d'export diffusent un binaire (`video/mp4`),
 * sans corps JSON ; le résultat est donc porté par les en-têtes de réponse
 * `X-Qa-Status` (`pass` | `fail` | `skipped`) et `X-Qa-Reasons` (tableau
 * JSON, caractères hors latin-1 remplacés, plafonné à 4 Kio).
 *
 * Aucune dépendance d'exécution, aucun `Math.random` (P0-C).
 */
import fs from "node:fs";
import path from "node:path";

/** Statut consultatif du contrôle qualité d'un export. */
export type ExportQaStatus = "pass" | "fail" | "skipped";

export interface ExportQaResult {
  status: ExportQaStatus;
  /** Motifs en français (directives qa-export, mesures indisponibles, cause du repli). */
  reasons: string[];
}

/** Résultat de commande, même forme que `CommandResult` (`transcodeHandler.ts`). */
export interface QaCommandResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

/** Exécuteur de commande injecté (le `activeCommandRunner` du transcodeur en production). */
export type QaCommandRunner = (
  command: string,
  args: string[],
  options?: {
    timeoutMs?: number;
    sigkillDelayMs?: number;
    abortSignal?: AbortSignal;
  }
) => Promise<QaCommandResult>;

export interface RunExportQaAdvisoryDeps {
  runCommand: QaCommandRunner;
  /** Délai maximal de la mesure (défaut : `getQaExportTimeoutMs()`). */
  timeoutMs?: number;
  /** Chemin du script qa-export (défaut : `resolveQaExportScriptPath()`). */
  scriptPath?: string;
  /** Binaire Node à utiliser (défaut : `process.execPath`). */
  nodePath?: string;
  abortSignal?: AbortSignal;
}

/** Délai par défaut de la mesure QA (5 passes FFmpeg sur 60 à 150 s de vidéo). */
export const QA_EXPORT_TIMEOUT_MS_DEFAULT = 60_000;
/** Délai minimal accepté (en dessous, le défaut s'applique). */
export const QA_EXPORT_TIMEOUT_MS_MIN = 5_000;
/** Plafond de l'en-tête `X-Qa-Reasons` (en-têtes trop longs rejetés par les proxys). */
export const QA_EXPORT_HEADER_MAX_CHARS = 4096;

/**
 * Délai de la mesure QA, depuis `QA_EXPORT_TIMEOUT_MS` (entier positif en
 * millisecondes), sinon le défaut de 60 s.
 */
export function getQaExportTimeoutMs(): number {
  const parsed = Number(process.env.QA_EXPORT_TIMEOUT_MS);
  if (!Number.isFinite(parsed) || parsed <= 0) return QA_EXPORT_TIMEOUT_MS_DEFAULT;
  return Math.max(QA_EXPORT_TIMEOUT_MS_MIN, Math.floor(parsed));
}

/**
 * Chemin du script qa-export : surcharge `QA_EXPORT_SCRIPT_PATH`, sinon
 * `<racine du projet>/scripts/qa-export.mjs` (le serveur démarre depuis la
 * racine du dépôt).
 */
export function resolveQaExportScriptPath(cwd: string = process.cwd()): string {
  const override = (process.env.QA_EXPORT_SCRIPT_PATH || "").trim();
  if (override) return override;
  return path.join(cwd, "scripts", "qa-export.mjs");
}

/**
 * Assainit une valeur d'en-tête HTTP : seuls l'onglet et les caractères
 * latin-1 (dont les accents français) sont conservés, le reste devient
 * `?` ; plafonné à 4 Kio.
 */
export function sanitizeQaHeaderValue(value: string): string {
  // Boucle explicite (sans regex) : seuls l'onglet et les caractères
  // latin-1 (dont les accents français) sont conservés, le reste devient
  // `?` — un retour à la ligne ou un emoji ne doit jamais casser l'en-tête.
  let cleaned = "";
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    cleaned += code === 0x09 || (code >= 0x20 && code <= 0xff) ? ch : "?";
  }
  return cleaned.length > QA_EXPORT_HEADER_MAX_CHARS
    ? `${cleaned.slice(0, QA_EXPORT_HEADER_MAX_CHARS - 3)}...`
    : cleaned;
}

/**
 * Traduit un rapport JSON `qa-export` en résultat consultatif :
 * - `verdict: "PASS"` -> `pass`, `"FAIL"` -> `fail` ;
 * - `reasons` = messages des directives (français) + mesures indisponibles ;
 * - rapport illisible ou sans verdict -> `skipped` (jamais d'exception).
 */
export function parseQaExportReport(stdout: string): ExportQaResult {
  let report: unknown;
  try {
    report = JSON.parse(stdout);
  } catch {
    return { status: "skipped", reasons: ["Rapport qa-export illisible."] };
  }
  if (!report || typeof report !== "object") {
    return { status: "skipped", reasons: ["Rapport qa-export illisible."] };
  }
  const verdict = (report as { verdict?: unknown }).verdict;
  if (verdict !== "PASS" && verdict !== "FAIL") {
    return { status: "skipped", reasons: ["Rapport qa-export sans verdict."] };
  }
  const reasons: string[] = [];
  const directives = (report as { directives?: unknown }).directives;
  if (Array.isArray(directives)) {
    for (const directive of directives) {
      if (
        directive &&
        typeof directive === "object" &&
        typeof (directive as { message?: unknown }).message === "string"
      ) {
        const message = ((directive as { message: string }).message || "").trim();
        if (message) reasons.push(message);
      }
    }
  }
  const unavailable = (report as { unavailable?: unknown }).unavailable;
  if (Array.isArray(unavailable)) {
    for (const entry of unavailable) {
      if (typeof entry === "string" && entry.trim()) {
        reasons.push(`Mesure indisponible : ${entry.trim()}`);
      }
    }
  }
  return { status: verdict === "PASS" ? "pass" : "fail", reasons };
}

/** En-têtes de réponse portant le résultat consultatif (`X-Qa-Status`, `X-Qa-Reasons`). */
export function qaResultToHeaders(qa: ExportQaResult): {
  "X-Qa-Status": string;
  "X-Qa-Reasons": string;
} {
  return {
    "X-Qa-Status": qa.status,
    "X-Qa-Reasons": sanitizeQaHeaderValue(JSON.stringify(qa.reasons)),
  };
}

/**
 * Exécute `qa-export.mjs` sur un MP4 déjà encodé et traduit le résultat en
 * statut consultatif. Ne lève JAMAIS : tout échec (script absent, FFmpeg
 * indisponible, délai dépassé, rapport illisible, erreur d'exécution)
 * dégrade en `skipped` avec un motif en français.
 */
export async function runExportQaAdvisory(
  mp4Path: string,
  deps: RunExportQaAdvisoryDeps
): Promise<ExportQaResult> {
  const scriptPath = deps.scriptPath ?? resolveQaExportScriptPath();
  if (!fs.existsSync(scriptPath)) {
    return {
      status: "skipped",
      reasons: ["Script qa-export introuvable (scripts/qa-export.mjs)."],
    };
  }
  const timeoutMs = deps.timeoutMs ?? getQaExportTimeoutMs();
  let result: QaCommandResult;
  try {
    result = await deps.runCommand(
      deps.nodePath ?? process.execPath,
      [scriptPath, mp4Path, "--quiet"],
      { timeoutMs, abortSignal: deps.abortSignal }
    );
  } catch (err) {
    console.warn("[QA Export] contrôle qualité indisponible :", err);
    return {
      status: "skipped",
      reasons: ["Contrôle qualité indisponible (erreur d'exécution)."],
    };
  }
  if (result.timedOut) {
    return {
      status: "skipped",
      reasons: ["Contrôle qualité interrompu (délai dépassé)."],
    };
  }
  // Code 2 = usage / FFmpeg indisponible côté qa-export (les arguments sont fixes).
  if (result.code === 2) {
    return {
      status: "skipped",
      reasons: ["FFmpeg indisponible pour le contrôle qualité."],
    };
  }
  if (result.code !== 0 && result.code !== 1) {
    return {
      status: "skipped",
      reasons: ["Contrôle qualité indisponible."],
    };
  }
  return parseQaExportReport(result.stdout || "");
}
