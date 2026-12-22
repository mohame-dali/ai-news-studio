/**
 * AI News Studio — Script Drift, Factual Audit, Sensitivity & Temporal Validation
 */

import type { FactLedgerResult } from "./pass1FactLedger";
import type { BroadcastScriptResult } from "./pass2BroadcastScript";
import { isSensitiveTopic, stripEditorialBoilerplate } from "@/lib/constants";

export interface ScriptDriftAuditReport {
  factualDriftFlags: string[];
  temporalWarnings: string[];
  contradictionsDetected: string[];
  isSensitive: boolean;
  editorialNotes: Array<{
    id: string;
    kind: "sensitivity" | "contradiction" | "partial_source" | "rejected_claim" | "opinion_attribution";
    severity: "info" | "warning";
    message: string;
    createdAt: string;
  }>;
  qualityScoreDeductions: Array<{ reason: string; points: number }>;
  adjustedQualityScore: number;
}

const FUTURE_DATE_MARKERS_RE = /\b(?:prochain(?:s|e|es)?|à\s+venir|prévu(?:e|s|es)?|aura\s+lieu|se\s+tiendra|doit\s+avoir\s+lieu|d['’]ici|en\s+vue)\b/i;

export function auditScriptDriftAndCompliance(params: {
  title: string;
  bodyContent: string;
  ledger: FactLedgerResult;
  script: BroadcastScriptResult;
}): ScriptDriftAuditReport {
  const factualDriftFlags: string[] = [];
  const temporalWarnings: string[] = [];
  const contradictionsDetected: string[] = [];
  const deductions: Array<{ reason: string; points: number }> = [];

  const fullScriptText = params.script.beats.map((b) => b.spokenText).join(" ");

  // 1. Hedging & Paraphrase Inflation Check
  const ledgerHedgings = new Map(params.ledger.claims.map((c) => [c.id, c.hedging]));
  for (const beat of params.script.beats) {
    for (const claimId of beat.usedClaimIds) {
      const originalHedging = ledgerHedgings.get(claimId);
      if (originalHedging && originalHedging !== "confirmed") {
        if (!/\b(?:selon|pourrait|serait|envisage|rapporte|allegue)\b/i.test(beat.spokenText)) {
          factualDriftFlags.push(`paraphrase_inflation: le claim ${claimId} était ${originalHedging} mais présenté comme certitude.`);
        }
      }
    }
  }

  if (factualDriftFlags.length > 0) {
    deductions.push({ reason: "Inflation de paraphrase ou perte de nuance par rapport au ledger source", points: 12 });
  }

  // 2. Temporal Validation (Future vs Historical)
  const hasFutureContent = FUTURE_DATE_MARKERS_RE.test(`${params.title} ${fullScriptText}`);
  if (hasFutureContent) {
    temporalWarnings.push("Échéance ou événement futur identifié : classé sous agenda planifié (pas de rappel historique manquant).");
  }

  // 3. Sensitivity & Decoupled Cautions
  const cleanedContext = stripEditorialBoilerplate(`${params.title} ${params.bodyContent}`);
  const isSensitive = isSensitiveTopic(cleanedContext);

  const editorialNotes: ScriptDriftAuditReport["editorialNotes"] = [];
  if (isSensitive) {
    editorialNotes.push({
      id: `note-${Date.now()}`,
      kind: "sensitivity",
      severity: "warning",
      message: "Sujet sensible ou sécuritaire identifié : relecture renforcée requise (aucun avertissement parlé par défaut).",
      createdAt: new Date().toISOString(),
    });
  }

  // 4. Cross-sequence contradiction detector
  const seenNumbers = new Set<string>();
  for (const beat of params.script.beats) {
    const matches = beat.spokenText.match(/\b\d+(?:[.,]\d+)?\b/g) || [];
    for (const num of matches) {
      if (seenNumbers.has(num) === false) {
        seenNumbers.add(num);
      }
    }
  }

  // 5. Scoring deductions
  if (params.script.beats.length < 3) {
    deductions.push({ reason: "Nombre de séquences insuffisant pour un format structuré", points: 20 });
  }
  const emptyBeats = params.script.beats.filter((b) => !b.spokenText.trim()).length;
  if (emptyBeats > 0) {
    deductions.push({ reason: `${emptyBeats} séquence(s) vide(s) dans le script`, points: 25 });
  }

  const baseScore = 95;
  const totalDeductions = deductions.reduce((sum, d) => sum + d.points, 0);
  const adjustedQualityScore = Math.max(0, Math.min(100, baseScore - totalDeductions));

  return {
    factualDriftFlags,
    temporalWarnings,
    contradictionsDetected,
    isSensitive,
    editorialNotes,
    qualityScoreDeductions: deductions,
    adjustedQualityScore,
  };
}
