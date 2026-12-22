import { z } from "zod";

export const entityVaultReuseConditionsSchema = z.object({
  licenseType: z.string().min(1),
  commercialUseAllowed: z.boolean(),
  attributionRequired: z.boolean(),
  attributionText: z.string().min(1),
  checkedAt: z.string().optional(),
  verifiedBy: z.string().optional(),
});

export type EntityVaultReuseConditions = z.infer<
  typeof entityVaultReuseConditionsSchema
>;

export const entityVaultVerificationStatusEnum = z.enum([
  "verified",
  "unverified_candidate",
]);
export type EntityVaultVerificationStatus = z.infer<
  typeof entityVaultVerificationStatusEnum
>;

export const entityVaultRecordSchema = z.object({
  key: z.string().regex(/^[a-z0-9-]+$/),
  label: z.string().min(2),
  aliases: z.array(z.string().min(1)).min(1),
  entityType: z.enum(["who", "where"]),
  mediaRole: z.enum(["documentary-photo", "leader-portrait", "institutional-emblem"]),
  url: z.string().regex(/^\/assets\/entities\/[a-z0-9_.-]+\.(?:svg|jpg|jpeg|png|webp)$/i),
  thumbnail: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  provider: z.enum(["wikimedia", "nasa", "europeana", "official"]),
  author: z.string().min(1),
  license: z.string().min(1),
  licenseUrl: z.string().url(),
  source: z.string().min(1),
  sourceUrl: z.string().url(),
  attribution: z.string().min(1),
  verificationStatus: entityVaultVerificationStatusEnum.default("verified"),
  reuseConditions: entityVaultReuseConditionsSchema.optional(),
});

export type EntityVaultRecord = z.infer<typeof entityVaultRecordSchema>;

export const entityVaultManifestSchema = z.object({
  schemaVersion: z.string().min(1),
  description: z.string().min(1),
  entities: z.array(entityVaultRecordSchema).min(1),
});

export type EntityVaultManifest = z.infer<typeof entityVaultManifestSchema>;

export interface EntitySvgSecurityValidationResult {
  valid: boolean;
  filename: string;
  byteSize: number;
  hasViewBoxOrDimensions: boolean;
  errors: string[];
}

export interface EntityVaultIntegrationGateResult {
  eligible: boolean;
  reasons: string[];
}

const MAX_ENTITY_SVG_BYTES = 256 * 1024;

const FORBIDDEN_SVG_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: "Balise <script> interdite dans un SVG", pattern: /<\s*script\b/i },
  { label: "Attribut événementiel inline on*= interdit", pattern: /\bon[a-z]+\s*=/i },
  { label: "URI javascript: interdite", pattern: /javascript\s*:/i },
  { label: "Payload data:text/html ou data:application interdit", pattern: /data\s*:\s*(?:text\/html|application\/)/i },
  { label: "Élément <foreignObject> interdit", pattern: /<\s*foreignObject\b/i },
  { label: "Élément embarqué <iframe|embed|object> interdit", pattern: /<\s*(?:iframe|embed|object)\b/i },
  {
    label: "Référence réseau externe http(s) interdite dans le SVG (href/xlink:href/url)",
    pattern: /(?:xlink:)?href\s*=\s*["']\s*https?:\/\/|url\(\s*["']?\s*https?:\/\//i,
  },
];

export function validateEntityVaultSvgSecurity(
  svgContent: string,
  filename: string
): EntitySvgSecurityValidationResult {
  const errors: string[] = [];
  const raw = (svgContent || "").trim();
  const byteSize =
    typeof TextEncoder !== "undefined"
      ? new TextEncoder().encode(raw).byteLength
      : raw.length * 2;

  if (!raw) {
    errors.push(`Fichier SVG vide (${filename}).`);
  }
  if (byteSize > MAX_ENTITY_SVG_BYTES) {
    errors.push(
      `Fichier SVG trop volumineux (${byteSize} octets > ${MAX_ENTITY_SVG_BYTES} octets).`
    );
  }
  if (!/^<(?:svg\b|\?xml\b[\s\S]*<svg\b)/i.test(raw)) {
    errors.push(`Racine <svg> manquante dans ${filename}.`);
  }
  if (!/<\/\s*svg\s*>\s*$/i.test(raw)) {
    errors.push(`Balise fermante </svg> manquante dans ${filename}.`);
  }

  const hasViewBox = /\bviewBox\s*=\s*["'][^"']+["']/i.test(raw);
  const hasWidthAndHeight =
    /\bwidth\s*=\s*["'][^"']+["']/i.test(raw) &&
    /\bheight\s*=\s*["'][^"']+["']/i.test(raw);
  const hasViewBoxOrDimensions = hasViewBox || hasWidthAndHeight;
  if (!hasViewBoxOrDimensions) {
    errors.push(`Dimensions ou viewBox manquants dans ${filename}.`);
  }

  for (const rule of FORBIDDEN_SVG_PATTERNS) {
    if (rule.pattern.test(raw)) {
      errors.push(`${rule.label} (${filename}).`);
    }
  }

  return {
    valid: errors.length === 0,
    filename,
    byteSize,
    hasViewBoxOrDimensions,
    errors,
  };
}

export function deriveReuseConditionsFromRecord(
  record: Pick<EntityVaultRecord, "license" | "attribution">
): EntityVaultReuseConditions {
  const normLicense = record.license.trim().toLowerCase();
  const commercialUseAllowed = !/\b(?:nc|non-?commercial|restricted|copyright)\b/i.test(
    normLicense
  );
  const isPdOrCc0 = /\b(?:public domain|domaine public|cc0)\b/i.test(normLicense);
  return {
    licenseType: record.license,
    commercialUseAllowed,
    attributionRequired: !isPdOrCc0,
    attributionText: record.attribution,
  };
}

export function validateEntityVaultManifestData(rawManifest: unknown): {
  valid: boolean;
  manifest: EntityVaultManifest | null;
  duplicateKeys: string[];
  errors: string[];
} {
  const parsed = entityVaultManifestSchema.safeParse(rawManifest);
  if (!parsed.success) {
    return {
      valid: false,
      manifest: null,
      duplicateKeys: [],
      errors: parsed.error.issues.map(
        (issue) => `${issue.path.join(".")}: ${issue.message}`
      ),
    };
  }

  const seenKeys = new Set<string>();
  const duplicateKeys: string[] = [];
  for (const entity of parsed.data.entities) {
    if (seenKeys.has(entity.key)) {
      duplicateKeys.push(entity.key);
    }
    seenKeys.add(entity.key);
  }

  return {
    valid: duplicateKeys.length === 0,
    manifest: parsed.data,
    duplicateKeys,
    errors:
      duplicateKeys.length > 0
        ? [`Clés d'entité dupliquées : ${duplicateKeys.join(", ")}`]
        : [],
  };
}

export function assertCandidateEligibleForVaultIntegration(
  candidate: EntityVaultRecord,
  svgContent?: string
): EntityVaultIntegrationGateResult {
  const reasons: string[] = [];
  const schemaCheck = entityVaultRecordSchema.safeParse(candidate);
  if (!schemaCheck.success) {
    reasons.push(
      ...schemaCheck.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`)
    );
  }

  if (candidate.verificationStatus !== "verified") {
    reasons.push(
      `L'entité « ${candidate.key} » possède le statut « ${candidate.verificationStatus} » et ne peut pas être intégrée au manifeste actif sans vérification humaine.`
    );
  }

  if (
    /\b(?:unknown|inconnue?|unverified|restricted|all rights reserved)\b/i.test(
      candidate.license
    )
  ) {
    reasons.push(
      `Licence non vérifiée ou restreinte (${candidate.license}) pour « ${candidate.key} ».`
    );
  }

  if (!candidate.reuseConditions) {
    reasons.push(
      `Conditions de réutilisation (reuseConditions) requises avant intégration de « ${candidate.key} ».`
    );
  }

  if (typeof svgContent === "string") {
    const svgCheck = validateEntityVaultSvgSecurity(svgContent, candidate.url);
    if (!svgCheck.valid) {
      reasons.push(...svgCheck.errors);
    }
  }

  return {
    eligible: reasons.length === 0,
    reasons,
  };
}

/**
 * Explicit staging registry for recurring institutions awaiting verified public-domain / CC BY
 * SVG provenance before integration into public/assets/entities/manifest.json.
 * Keeping them explicitly marked "unverified_candidate" prevents silent unverified asset promotion.
 */
export const UNVERIFIED_ENTITY_CANDIDATES: EntityVaultRecord[] = [
  {
    key: "hotel-matignon",
    label: "Hôtel de Matignon · Services du Premier ministre",
    aliases: ["matignon", "hotel de matignon", "premier ministre"],
    entityType: "where",
    mediaRole: "documentary-photo",
    url: "/assets/entities/candidate_matignon.svg",
    thumbnail: "/assets/entities/candidate_matignon.svg",
    width: 1200,
    height: 800,
    provider: "wikimedia",
    author: "À vérifier avant intégration",
    license: "Unverified",
    licenseUrl: "https://creativecommons.org/licenses/",
    source: "Wikimedia Commons (candidat non intégré)",
    sourceUrl: "https://commons.wikimedia.org/wiki/H%C3%B4tel_de_Matignon",
    attribution: "Candidat en attente de vérification de licence et d'illustration",
    verificationStatus: "unverified_candidate",
  },
  {
    key: "bercy-economie",
    label: "Ministère de l'Économie et des Finances · Bercy",
    aliases: ["bercy", "ministere de l'economie", "ministere des finances"],
    entityType: "where",
    mediaRole: "documentary-photo",
    url: "/assets/entities/candidate_bercy.svg",
    thumbnail: "/assets/entities/candidate_bercy.svg",
    width: 1200,
    height: 800,
    provider: "wikimedia",
    author: "À vérifier avant intégration",
    license: "Unverified",
    licenseUrl: "https://creativecommons.org/licenses/",
    source: "Wikimedia Commons (candidat non intégré)",
    sourceUrl: "https://commons.wikimedia.org/wiki/Minist%C3%A8re_de_l%27%C3%89conomie_et_des_Finances_(France)",
    attribution: "Candidat en attente de vérification de licence et d'illustration",
    verificationStatus: "unverified_candidate",
  },
];
