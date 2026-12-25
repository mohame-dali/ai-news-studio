import type {
  AiImageCandidate,
  AiVisualStatus,
  BlurRegion,
  MediaAssetType,
  MediaRightsAudit,
  SegmentType,
  Tab,
} from "../types/index.ts";
import {
  computeMediaRightsHash,
  getMediaAssetId,
  getTabStoryId,
} from "./scriptFingerprint.ts";

export type MediaRightsStatus =
  | "unused"
  | "licensed"
  | "unlicensed"
  | "pendingValidation";

export interface UnusedMediaEntry {
  assetId: string;
  mediaType: string;
  mediaUrl: string;
  source: string;
  license: string;
  status: "unused";
  origin: "legacy_images_array" | "inactive_behind_scene";
}

export interface SegmentMediaRightsEvaluation {
  tabIndex: number;
  storyId: string;
  storyOrder: number;
  storyTitle: string;
  segmentIndex: number;
  globalSegmentIndex: number;
  segmentId: string;
  segmentTitle: string;
  status: MediaRightsStatus;
  requiresCertification: boolean;
  isAiReconstruction?: boolean;
  aiVisualStatus?: AiVisualStatus;
  isBlocked: boolean;
  renderedMedia: MediaAssetType | null;
  mediaType: string;
  assetId: string | null;
  mediaUrl: string;
  source: string;
  author: string;
  license: string;
  licenseUrl: string;
  expectedHash: string | null;
  audit: MediaRightsAudit | null;
  reason?: string;
  unusedMedia: UnusedMediaEntry[];
  blurRegionsCount: number;
}

export interface MediaRightsBlockingIssue {
  tabIndex: number;
  storyId: string;
  storyOrder: number;
  storyTitle: string;
  segmentIndex: number;
  globalSegmentIndex: number;
  segmentId: string;
  segmentTitle: string;
  assetId: string | null;
  mediaUrl: string;
  source: string;
  license: string;
  status: Exclude<MediaRightsStatus, "unused" | "licensed">;
  reason: string;
}

export interface EditionMediaRightsEvaluation {
  canExport: boolean;
  statusCounts: Record<MediaRightsStatus, number>;
  unusedLegacyMediaCount: number;
  segments: SegmentMediaRightsEvaluation[];
  blockingIssues: MediaRightsBlockingIssue[];
  blockingReasons: string[];
  attributions: Array<{ text: string; licenseUrl?: string }>;
}

const UNKNOWN_LICENSE_PATTERNS = new Set([
  "",
  "unknown",
  "inconnu",
  "inconnue",
  "non specifie",
  "non specifiee",
  "non renseigne",
  "non renseignee",
  "n/a",
  "na",
  "none",
  "aucun",
  "aucune",
  "unverified",
  "non verifie",
  "non verifiee",
  "unspecified",
  "not specified",
  "pending",
  "en attente",
  "to verify",
  "a verifier",
]);

function normalizeLicenseText(license?: string | null): string {
  return (license || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function hasKnownVerifiedLicense(license?: string | null): boolean {
  const normalized = normalizeLicenseText(license);
  if (!normalized || UNKNOWN_LICENSE_PATTERNS.has(normalized)) {
    return false;
  }
  if (
    /\b(unknown|inconnue?|unverified|non verifiee?|non specifiee?|unspecified|in copyright|copyright not evaluated|all rights reserved|tous droits reserves|rights reserved|restricted)\b/i.test(
      normalized
    )
  ) {
    return false;
  }
  return true;
}

export function isOpenCommonsLicense(license?: string | null): boolean {
  if (!hasKnownVerifiedLicense(license)) return false;
  const normalized = normalizeLicenseText(license);
  if (
    /\b(?:nc|nd|non-?commercial|no-?derivatives?|sans modification)\b|(?:by-nc|by-nd|nc-nd|nc-sa)/i.test(
      normalized
    )
  ) {
    return false;
  }
  return /^(cc[\s-]?(?:0|zero|by(?:\s|$|-sa|[\s\d.])|sa)|creative\s+commons(?:\s+(?:cc0|zero|by|attribution))?|public domain|domaine public|pd(?:-|\b)|pdm|etalab|licence ouverte)/i.test(
    normalized
  );
}

export function isFreeEditorialProviderLicense(
  license?: string | null,
  provider?: string | null
): boolean {
  if (isOpenCommonsLicense(license)) return true;
  if (!hasKnownVerifiedLicense(license)) return false;
  const normalized = normalizeLicenseText(license);
  if (
    /\b(?:nc|nd|non-?commercial|no-?derivatives?|sans modification)\b|(?:by-nc|by-nd|nc-nd|nc-sa)/i.test(
      normalized
    )
  ) {
    return false;
  }
  const cleanProvider = (provider || "").trim().toLowerCase();
  if (/^(pixabay (?:content )?license)$/i.test(normalized)) {
    return !cleanProvider || cleanProvider === "pixabay";
  }
  if (/^unsplash license$/i.test(normalized)) {
    return !cleanProvider || cleanProvider === "unsplash";
  }
  return false;
}

export interface MediaLicenseRightsClassification {
  state: "verified_permitted" | "requires_review" | "rejected" | "missing_license";
  commercialUseRestricted: boolean;
  noDerivativesRestriction: boolean;
  shareAlikeRequired: boolean;
  attributionRequired: boolean;
  editorialUseAllowed: boolean;
  hasKnownLicense: boolean;
  isOpenCommons: boolean;
  isFreeEditorialProvider: boolean;
  reason: string;
  restrictionDetails: string[];
}

export function classifyMediaLicenseRights(
  license?: string | null,
  options: {
    editorialUseAllowed?: boolean;
    licenseValidated?: boolean;
    isAiReconstruction?: boolean;
    aiVisualStatus?: AiVisualStatus;
    requireManualCertification?: boolean;
  } = {}
): MediaLicenseRightsClassification {
  if (options.isAiReconstruction) {
    const status = options.aiVisualStatus || "pending_review";
    if (status === "rejected") {
      return {
        state: "rejected",
        commercialUseRestricted: false,
        noDerivativesRestriction: false,
        shareAlikeRequired: false,
        attributionRequired: true,
        editorialUseAllowed: false,
        hasKnownLicense: true,
        isOpenCommons: false,
        isFreeEditorialProvider: false,
        reason: "Visuel IA refusé par la rédaction (non publiable).",
        restrictionDetails: ["Reconstitution IA refusée · ne constitue pas une preuve documentaire."],
      };
    }
    if (status === "approved") {
      return {
        state: "verified_permitted",
        commercialUseRestricted: false,
        noDerivativesRestriction: false,
        shareAlikeRequired: false,
        attributionRequired: true,
        editorialUseAllowed: true,
        hasKnownLicense: true,
        isOpenCommons: false,
        isFreeEditorialProvider: false,
        reason: "Reconstitution IA approuvée avec mention obligatoire incrustée.",
        restrictionDetails: ["Mention obligatoire « Reconstitution visuelle » · non documentaire."],
      };
    }
    return {
      state: "requires_review",
      commercialUseRestricted: false,
      noDerivativesRestriction: false,
      shareAlikeRequired: false,
      attributionRequired: true,
      editorialUseAllowed: true,
      hasKnownLicense: true,
      isOpenCommons: false,
      isFreeEditorialProvider: false,
      reason: "Visuel IA en attente de validation éditoriale humaine.",
      restrictionDetails: ["Validation humaine requise avant export."],
    };
  }

  const rawLicense = (license || "").trim();
  const normalized = normalizeLicenseText(rawLicense);
  const hasKnownLicense = hasKnownVerifiedLicense(rawLicense);
  const isOpenCommons = isOpenCommonsLicense(rawLicense);
  const isFreeEditorialProvider = isFreeEditorialProviderLicense(rawLicense);
  const rawEditorialAllowed = options.editorialUseAllowed !== false;

  if (!rawLicense || UNKNOWN_LICENSE_PATTERNS.has(normalized) || /\b(unknown|inconnue?|unverified|non verifiee?|non specifiee?|unspecified)\b/i.test(normalized)) {
    return {
      state: "missing_license",
      commercialUseRestricted: false,
      noDerivativesRestriction: false,
      shareAlikeRequired: false,
      attributionRequired: false,
      editorialUseAllowed: rawEditorialAllowed,
      hasKnownLicense: false,
      isOpenCommons: false,
      isFreeEditorialProvider: false,
      reason: "Licence manquante ou non spécifiée : vérification requise avant usage éditorial.",
      restrictionDetails: ["Aucune licence exploitable renseignée."],
    };
  }

  const explicitCopyrightBlock =
    /\b(in copyright|copyright not evaluated|all rights reserved|tous droits reserves|rights reserved|restricted)\b/i.test(
      normalized
    );

  // Strictly separate commercial-use restrictions (NC / In Copyright) from no-derivatives (ND).
  // CC-BY-ND permits commercial usage; it only restricts derivative adaptations/modifications.
  const commercialUseRestricted =
    explicitCopyrightBlock ||
    /\b(?:nc|non-?commercial)\b|(?:^|[\s-])(?:by-nc|cc-by-nc|by-nc-sa|by-nc-nd)\b/i.test(normalized);
  const noDerivativesRestriction =
    /\b(?:nd|no-?derivatives?|sans modification)\b|(?:^|[\s-])(?:by-nd|cc-by-nd|by-nc-nd)\b/i.test(
      normalized
    );
  const shareAlikeRequired =
    /\b(?:sa|share-?alike)\b|(?:^|[\s-])(?:by-sa|cc-by-sa|by-nc-sa)\b/i.test(normalized);
  const attributionRequired =
    !/^(cc[\s-]?0|public domain|domaine public|pdm)\b/i.test(normalized);

  const restrictionDetails: string[] = [];
  if (explicitCopyrightBlock) {
    restrictionDetails.push("Droits réservés / copyright complet : utilisation éditoriale non autorisée.");
  }
  if (commercialUseRestricted && !explicitCopyrightBlock) {
    restrictionDetails.push("Clause NC (Non-Commercial) : usage commercial interdit.");
  }
  if (noDerivativesRestriction) {
    restrictionDetails.push(
      "Clause ND (No-Derivatives / Sans modification) : usage commercial autorisé, mais recadrage ou transformation dérivée restreinte."
    );
  }
  if (shareAlikeRequired) {
    restrictionDetails.push("Clause SA (Share-Alike) : partage à l'identique requis.");
  }
  if (attributionRequired && restrictionDetails.length === 0) {
    restrictionDetails.push("Mention de l'auteur et de la source requise.");
  }

  if (!rawEditorialAllowed || explicitCopyrightBlock) {
    return {
      state: "rejected",
      commercialUseRestricted,
      noDerivativesRestriction,
      shareAlikeRequired,
      attributionRequired,
      editorialUseAllowed: false,
      hasKnownLicense,
      isOpenCommons,
      isFreeEditorialProvider,
      reason: explicitCopyrightBlock
        ? `Licence restreinte (${rawLicense}) : droits réservés ou non évalués.`
        : noDerivativesRestriction && !commercialUseRestricted
          ? `Usage éditorial bloqué (${rawLicense}) en raison de la clause sans modification (ND) incompatible avec le montage dérivé (usage commercial non restreint).`
          : commercialUseRestricted
            ? `Usage éditorial bloqué (${rawLicense}) : restriction non commerciale (NC).`
            : `Usage éditorial non autorisé (${rawLicense || "droits restreints"}).`,
      restrictionDetails,
    };
  }

  if (commercialUseRestricted || noDerivativesRestriction) {
    return {
      state: "requires_review",
      commercialUseRestricted,
      noDerivativesRestriction,
      shareAlikeRequired,
      attributionRequired,
      editorialUseAllowed: true,
      hasKnownLicense,
      isOpenCommons: false,
      isFreeEditorialProvider: false,
      reason: noDerivativesRestriction && !commercialUseRestricted
        ? `Licence sans modification (${rawLicense}) : usage commercial autorisé, vérification éditoriale requise pour tout recadrage/montage.`
        : commercialUseRestricted && !noDerivativesRestriction
          ? `Licence non commerciale (${rawLicense}) : vérification des droits requise.`
          : `Licence mixte (${rawLicense}) comportant des restrictions NC et ND.`,
      restrictionDetails,
    };
  }

  if (options.requireManualCertification && !options.licenseValidated) {
    return {
      state: "requires_review",
      commercialUseRestricted: false,
      noDerivativesRestriction: false,
      shareAlikeRequired,
      attributionRequired,
      editorialUseAllowed: true,
      hasKnownLicense,
      isOpenCommons,
      isFreeEditorialProvider,
      reason: `Licence connue (${rawLicense}), en attente de certification éditoriale manuelle.`,
      restrictionDetails,
    };
  }

  if (isOpenCommons || isFreeEditorialProvider || options.licenseValidated) {
    return {
      state: "verified_permitted",
      commercialUseRestricted: false,
      noDerivativesRestriction: false,
      shareAlikeRequired,
      attributionRequired,
      editorialUseAllowed: true,
      hasKnownLicense: true,
      isOpenCommons,
      isFreeEditorialProvider,
      reason: `Licence autorisée et vérifiée (${rawLicense}).`,
      restrictionDetails,
    };
  }

  return {
    state: "requires_review",
    commercialUseRestricted: false,
    noDerivativesRestriction: false,
    shareAlikeRequired,
    attributionRequired,
    editorialUseAllowed: true,
    hasKnownLicense,
    isOpenCommons,
    isFreeEditorialProvider,
    reason: `Licence (${rawLicense}) à confirmer manuellement par la rédaction.`,
    restrictionDetails,
  };
}

export function isVectorOrDataScene(segment: SegmentType): boolean {
  if (segment.scene) {
    return true;
  }
  return (
    segment.graphicMode === "number" ||
    segment.graphicMode === "quote" ||
    segment.graphicMode === "map"
  );
}

export function getMediaUrlValue(media?: MediaAssetType | null): string {
  if (!media) return "";
  return "url" in media && typeof media.url === "string" ? media.url.trim() : "";
}

export function isAiReconstructionMedia(media?: MediaAssetType | null): boolean {
  if (!media || media.type === "map") return false;
  if ("provider" in media && media.provider === "generated") return true;
  if ("provenance" in media && media.provenance === "AI_RECONSTRUCTION") return true;
  if ("generatedByAi" in media && media.generatedByAi === true) return true;
  const normLic = normalizeLicenseText(media.license);
  return (
    normLic.includes("ai reconstruction") ||
    normLic.includes("reconstitution") ||
    normLic.includes("illustration generee par ia")
  );
}

export function hasRequiredAiDisclosure(media?: MediaAssetType | null): boolean {
  if (!media || media.type === "map") return false;
  const hasAiProvenance =
    "provenance" in media && media.provenance === "AI_RECONSTRUCTION";
  if (!hasAiProvenance) return false;
  const formatted = formatMediaAttributionText(media);
  const license = (media.license || "").trim();
  const normalizedLicense = normalizeLicenseText(license);
  if (
    normalizedLicense &&
    /^(cc[\s-]?0|cc[\s-]?by|public domain|domaine public|pixabay|unsplash)/i.test(
      normalizedLicense
    )
  ) {
    return false;
  }
  return /reconstitution visuelle|illustration générée par ia|illustration generee par ia|ai reconstruction/i.test(
    `${formatted} ${license}`
  );
}

export const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

export function validateAiMediaSha256Integrity(
  media?: MediaAssetType | null,
  requireSidecar = false
): { ok: boolean; reason?: string } {
  if (!media || media.type === "map") {
    return { ok: false, reason: "Type de média IA invalide." };
  }
  const imageSha =
    "imageSha256" in media && typeof media.imageSha256 === "string"
      ? media.imageSha256.trim().toLowerCase()
      : "";
  const sidecarSha =
    "sidecarImageSha256" in media && typeof media.sidecarImageSha256 === "string"
      ? media.sidecarImageSha256.trim().toLowerCase()
      : "";
  const sidecarUrl =
    "provenanceSidecarUrl" in media && typeof media.provenanceSidecarUrl === "string"
      ? media.provenanceSidecarUrl.trim()
      : "";

  const mustVerify = requireSidecar || Boolean(imageSha || sidecarSha || sidecarUrl);
  if (!mustVerify) {
    return { ok: true };
  }
  if (!SHA256_HEX_RE.test(imageSha) || !SHA256_HEX_RE.test(sidecarSha)) {
    return {
      ok: false,
      reason:
        "Empreinte SHA-256 ou sidecar .meta.json manquant(e) pour ce visuel IA — exécutez « Valider ce visuel IA ».",
    };
  }
  if (imageSha !== sidecarSha) {
    return {
      ok: false,
      reason:
        "Intégrité SHA-256 compromise : l'empreinte du visuel IA ne correspond pas à son sidecar .meta.json.",
    };
  }
  return { ok: true };
}

export function isDocumentaryPhotoCertificationAllowed(
  media?: MediaAssetType | null
): boolean {
  if (!media) return false;
  return !isAiReconstructionMedia(media);
}

export function isExternalMedia(media: MediaAssetType): boolean {
  if (media.type === "map") {
    return false;
  }
  if ("provider" in media && media.provider === "generated") {
    return true;
  }
  const url = getMediaUrlValue(media);
  if (url.startsWith("data:image/svg+xml")) {
    return Boolean(media.source || media.license || media.licenseUrl);
  }
  const hasExternalAttribution = Boolean(
    media.source ||
      media.license ||
      media.licenseUrl ||
      media.byline ||
      media.author
  );
  if (url.startsWith("data:")) {
    return hasExternalAttribution;
  }
  return /^https?:\/\//i.test(url) || url.startsWith("/api/media/") || hasExternalAttribution;
}

export function resolveActiveSegmentMedia(
  segment: SegmentType
): MediaAssetType | null {
  if (isVectorOrDataScene(segment)) {
    return null;
  }
  const candidate = segment.mainMedia || segment.images?.[0] || null;
  if (!candidate) return null;
  if (!isExternalMedia(candidate)) return null;
  return candidate;
}

export function getRenderedMedia(segment: SegmentType): MediaAssetType[] {
  const active = resolveActiveSegmentMedia(segment);
  return active ? [active] : [];
}

function inferMediaSource(media: MediaAssetType): string {
  const url = getMediaUrlValue(media);
  if (media.source?.trim()) return media.source.trim();
  if ("provider" in media && media.provider) {
    switch (media.provider) {
      case "pixabay":
        return "Pixabay";
      case "unsplash":
        return "Unsplash";
      case "europeana":
        return "Europeana";
      case "openverse":
        return "Openverse";
      case "wikimedia":
        return "Wikimedia Commons";
      case "nasa":
        return "NASA";
      case "pexels":
        return "Pexels";
      case "internet_archive":
        return "Internet Archive";
      case "eu_av_portal":
        return "Commission européenne (AV Portal)";
      case "dvids":
        return "DVIDS (U.S. DoD)";
      case "generated":
        return "ComfyUI (IA locale)";
    }
  }
  if (url.includes("nasa.gov")) return "NASA";
  if (url.includes("pexels.com")) return "Pexels";
  if (url.includes("archive.org")) return "Internet Archive";
  if (url.includes("audiovisual.ec.europa.eu") || url.includes("data.europa.eu")) {
    return "Commission européenne (AV Portal)";
  }
  if (url.includes("dvidshub.net")) return "DVIDS (U.S. DoD)";
  if (url.includes("wikimedia")) return "Wikimedia Commons";
  if (url.includes("openverse")) return "Openverse";
  if (url.includes("pixabay.com")) return "Pixabay";
  if (url.includes("unsplash.com")) return "Unsplash";
  if (url.includes("europeana.eu")) return "Europeana";
  if (url.includes("/api/media/cached/") || url.includes("/api/media/generated/")) {
    return "Reconstitution visuelle (IA)";
  }
  return "Média externe";
}

function inferMediaAuthor(media: MediaAssetType): string {
  if (media.author?.trim()) return media.author.trim();
  if (media.byline?.trim()) {
    return media.byline.replace(/^(?:📷|🎥)\s*/, "").trim();
  }
  return "";
}

export function formatMediaAttributionText(
  media: MediaAssetType | undefined | null
): string {
  if (!media) return "";
  const url = getMediaUrlValue(media);
  if (media.type === "map") return "";
  if (url.startsWith("data:image/svg+xml") && !media.source && !media.license) {
    return "";
  }

  if (isAiReconstructionMedia(media)) {
    const source = media.source?.trim() || "IA locale ComfyUI";
    const label =
      "aiTypeLabel" in media && media.aiTypeLabel
        ? media.aiTypeLabel
        : "Reconstitution visuelle";
    return `ⓘ ${label} · ${source}`;
  }

  const author = inferMediaAuthor(media);
  const license = (media.license || "").trim();
  const providerSource =
    "provider" in media && media.provider
      ? media.provider === "wikimedia"
        ? "Wikimedia Commons"
        : media.provider === "nasa"
          ? "NASA"
          : media.provider === "openverse"
            ? "Openverse"
            : media.provider === "pixabay"
              ? "Pixabay"
              : media.provider === "unsplash"
                ? "Unsplash"
                : media.provider === "europeana"
                  ? "Europeana"
                  : media.provider === "pexels"
                    ? "Pexels"
                    : media.provider === "dvids"
                      ? "DVIDS (U.S. DoD)"
                      : "ComfyUI (IA locale)"
      : "";
  const source =
    media.source?.trim() ||
    providerSource ||
    (url.includes("nasa.gov")
      ? "NASA"
      : url.includes("pexels.com")
      ? "Pexels"
      : url.includes("dvidshub.net")
      ? "DVIDS (U.S. DoD)"
      : url.includes("wikimedia")
      ? "Wikimedia Commons"
      : url.includes("openverse")
      ? "Openverse"
      : url.includes("pixabay.com")
      ? "Pixabay"
      : url.includes("unsplash.com")
      ? "Unsplash"
      : url.includes("europeana.eu")
      ? "Europeana"
      : "");

  const prefix = media.type === "video" ? "🎥 Vidéo" : "📷 Photo";

  if (author && license && source) {
    return `${prefix} : ${author} · ${license} · ${source}`;
  }
  if (author && source) {
    return `${prefix} : ${author} · ${source}`;
  }
  if (author && license) {
    return `${prefix} : ${author} · ${license}`;
  }
  if (media.byline?.trim()) {
    const cleanByline = media.byline.replace(/^(?:📷|🎥)\s*/, "").trim();
    return cleanByline ? `${prefix} : ${cleanByline}` : "";
  }
  if (source) {
    return `${prefix} : ${source}`;
  }
  return "";
}

export const DVIDS_NON_ENDORSEMENT_DISCLAIMER_DEFAULT =
  "The appearance of U.S. Department of Defense (DoD) visual information does not imply or constitute DoD endorsement.";

/**
 * Collect unique non-endorsement disclaimers (e.g. U.S. DoD / DVIDS) from
 * active segment media, legacy images, and sub-beat B-Roll assets across an edition.
 */
export function collectEditionNonEndorsementDisclaimers(
  tabs: Tab[] | undefined | null
): string[] {
  const safeTabs = Array.isArray(tabs) ? tabs : [];
  const seen = new Set<string>();
  const disclaimers: string[] = [];

  const pushDisclaimer = (raw?: string | null) => {
    const clean = (raw || "").trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    disclaimers.push(clean);
  };

  for (const tab of safeTabs) {
    for (const seg of tab?.manuscript?.segments || []) {
      const candidates: Array<MediaAssetType | undefined | null> = [
        seg.mainMedia,
        ...(seg.images || []),
      ];
      for (const media of candidates) {
        if (!media || media.type === "map") continue;
        const provider = "provider" in media ? media.provider : undefined;
        const explicit =
          "nonEndorsementDisclaimer" in media &&
          typeof media.nonEndorsementDisclaimer === "string"
            ? media.nonEndorsementDisclaimer
            : undefined;
        if (explicit) {
          pushDisclaimer(explicit);
        } else if (
          provider === "dvids" ||
          /dvids|dvidshub\.net/i.test(media.source || "")
        ) {
          pushDisclaimer(DVIDS_NON_ENDORSEMENT_DISCLAIMER_DEFAULT);
        }
      }
      for (const asset of seg.subBeatAssets || []) {
        if (asset.nonEndorsementDisclaimer) {
          pushDisclaimer(asset.nonEndorsementDisclaimer);
        } else if (asset.provider === "dvids") {
          pushDisclaimer(DVIDS_NON_ENDORSEMENT_DISCLAIMER_DEFAULT);
        }
      }
    }
  }

  return disclaimers;
}

function collectUnusedSegmentMedia(
  segment: SegmentType,
  activeMedia: MediaAssetType | null
): UnusedMediaEntry[] {
  const unused: UnusedMediaEntry[] = [];
  const activeId = activeMedia ? getMediaAssetId(activeMedia) : null;
  const activeUrl = activeMedia ? getMediaUrlValue(activeMedia) : null;
  const isSceneOverride = isVectorOrDataScene(segment);

  const pushIfUnused = (
    item: MediaAssetType | undefined | null,
    origin: UnusedMediaEntry["origin"]
  ) => {
    if (!item || !isExternalMedia(item)) return;
    const itemId = getMediaAssetId(item);
    const itemUrl = getMediaUrlValue(item);
    if (
      activeMedia &&
      (item === activeMedia ||
        (itemId && itemId === activeId && itemUrl === activeUrl))
    ) {
      return;
    }
    unused.push({
      assetId: itemId,
      mediaType: item.type,
      mediaUrl: itemUrl,
      source: inferMediaSource(item),
      license: (item.license || "").trim() || "Non spécifiée",
      status: "unused",
      origin,
    });
  };

  if (isSceneOverride && segment.mainMedia) {
    pushIfUnused(segment.mainMedia, "inactive_behind_scene");
  }

  for (const img of segment.images || []) {
    pushIfUnused(img, isSceneOverride ? "inactive_behind_scene" : "legacy_images_array");
  }

  return unused;
}

export function evaluateSegmentMediaRights(
  segment: SegmentType,
  options: {
    tabIndex?: number;
    storyId?: string;
    storyOrder?: number;
    storyTitle?: string;
    segmentIndex?: number;
    globalSegmentIndex?: number;
    requireAiSidecarSha256?: boolean;
  } = {}
): SegmentMediaRightsEvaluation {
  const tabIndex = options.tabIndex ?? 0;
  const storyId = options.storyId ?? `tab-${tabIndex}`;
  const storyOrder = options.storyOrder ?? tabIndex + 1;
  const storyTitle = options.storyTitle ?? `Sujet #${storyOrder}`;
  const segmentIndex = options.segmentIndex ?? 0;
  const globalSegmentIndex = options.globalSegmentIndex ?? segmentIndex + 1;
  const segmentId = String(segment.id ?? `seg-${globalSegmentIndex}`);
  const segmentTitle =
    (
      segment.texts?.[0]?.displayText ||
      segment.text ||
      `Séquence ${globalSegmentIndex}`
    )
      .trim()
      .slice(0, 48) || `Séquence ${globalSegmentIndex}`;

  const activeMedia = resolveActiveSegmentMedia(segment);
  const unusedMedia = collectUnusedSegmentMedia(segment, activeMedia);
  const blurRegionsCount =
    (activeMedia && "blurRegions" in activeMedia
      ? activeMedia.blurRegions?.length
      : undefined) ??
    segment.blurRegions?.length ??
    0;

  if (!activeMedia) {
    const mediaType = segment.scene?.type
      ? `scene-${segment.scene.type}`
      : segment.graphicMode && segment.graphicMode !== "none"
      ? `graphic-${segment.graphicMode}`
      : segment.mainMedia?.type === "map"
      ? "offline-map"
      : "editorial-card";

    return {
      tabIndex,
      storyId,
      storyOrder,
      storyTitle,
      segmentIndex,
      globalSegmentIndex,
      segmentId,
      segmentTitle,
      status: "unused",
      requiresCertification: false,
      isBlocked: false,
      renderedMedia: null,
      mediaType,
      assetId: null,
      mediaUrl: "",
      source: "Production interne",
      author: "Rédaction / Interne",
      license: "Production interne",
      licenseUrl: "",
      expectedHash: null,
      audit: null,
      unusedMedia,
      blurRegionsCount,
    };
  }

  const assetId = getMediaAssetId(activeMedia);
  const mediaUrl = getMediaUrlValue(activeMedia);
  const source = inferMediaSource(activeMedia);
  const author = inferMediaAuthor(activeMedia);
  const license = (activeMedia.license || "").trim();
  const licenseUrl = (activeMedia.licenseUrl || "").trim();
  const expectedHash = computeMediaRightsHash(activeMedia);
  const audit = activeMedia.rightsAudit || segment.rightsAudit || null;

  const editorialDisallowed =
    "editorialUseAllowed" in activeMedia && activeMedia.editorialUseAllowed === false;

  if (isAiReconstructionMedia(activeMedia)) {
    const hasAiProvenance =
      "provenance" in activeMedia && activeMedia.provenance === "AI_RECONSTRUCTION";
    const hasGeneratedFlag =
      "generatedByAi" in activeMedia && activeMedia.generatedByAi === true;
    const hasDisclosure = hasRequiredAiDisclosure(activeMedia);
    const illegallyCertifiedAsDocPhoto = activeMedia.licenseValidated === true;
    const visualStatus: AiVisualStatus =
      "visualStatus" in activeMedia && activeMedia.visualStatus
        ? activeMedia.visualStatus
        : "pending_review";

    const shaCheck = validateAiMediaSha256Integrity(
      activeMedia,
      Boolean(options.requireAiSidecarSha256)
    );

    if (
      editorialDisallowed ||
      !hasAiProvenance ||
      !hasGeneratedFlag ||
      !hasDisclosure ||
      !shaCheck.ok ||
      illegallyCertifiedAsDocPhoto ||
      visualStatus !== "approved"
    ) {
      let reason = "Illustration IA en attente de validation humaine avant exportation.";
      let status: MediaRightsStatus = "pendingValidation";

      if (illegallyCertifiedAsDocPhoto) {
        status = "unlicensed";
        reason =
          "Une reconstitution visuelle par IA ne peut pas être certifiée comme photo documentaire.";
      } else if (!hasAiProvenance || !hasDisclosure) {
        status = "unlicensed";
        reason =
          "Mention obligatoire (« Reconstitution visuelle » / « Illustration générée par IA ») ou provenance AI_RECONSTRUCTION absente.";
      } else if (!hasGeneratedFlag) {
        status = "unlicensed";
        reason =
          "Le marquage generatedByAi: true est requis sur toute illustration générée par IA.";
      } else if (!shaCheck.ok) {
        status = "unlicensed";
        reason =
          shaCheck.reason ||
          "Intégrité SHA-256 non vérifiée entre l'image IA et son sidecar .meta.json.";
      } else if (editorialDisallowed) {
        status = "unlicensed";
        reason = "Utilisation éditoriale interdite sur cette illustration générée par IA.";
      } else if (visualStatus === "rejected") {
        status = "unlicensed";
        reason =
          "Illustration IA refusée — remplacez ou régénérez le visuel avant exportation.";
      }

      return {
        tabIndex,
        storyId,
        storyOrder,
        storyTitle,
        segmentIndex,
        globalSegmentIndex,
        segmentId,
        segmentTitle,
        status,
        requiresCertification: false,
        isAiReconstruction: true,
        aiVisualStatus: visualStatus,
        isBlocked: true,
        renderedMedia: activeMedia,
        mediaType: activeMedia.type,
        assetId,
        mediaUrl,
        source,
        author,
        license: license || "AI Reconstruction (Local ComfyUI)",
        licenseUrl,
        expectedHash,
        audit,
        reason,
        unusedMedia,
        blurRegionsCount,
      };
    }

    return {
      tabIndex,
      storyId,
      storyOrder,
      storyTitle,
      segmentIndex,
      globalSegmentIndex,
      segmentId,
      segmentTitle,
      status: "licensed",
      requiresCertification: false,
      isAiReconstruction: true,
      aiVisualStatus: "approved",
      isBlocked: false,
      renderedMedia: activeMedia,
      mediaType: activeMedia.type,
      assetId,
      mediaUrl,
      source,
      author,
      license: license || "AI Reconstruction (Local ComfyUI)",
      licenseUrl,
      expectedHash,
      audit,
      reason:
        "Illustration IA validée — mention « Reconstitution visuelle » appliquée.",
      unusedMedia,
      blurRegionsCount,
    };
  }

  if (editorialDisallowed || !hasKnownVerifiedLicense(license)) {
    return {
      tabIndex,
      storyId,
      storyOrder,
      storyTitle,
      segmentIndex,
      globalSegmentIndex,
      segmentId,
      segmentTitle,
      status: "unlicensed",
      requiresCertification: true,
      isBlocked: true,
      renderedMedia: activeMedia,
      mediaType: activeMedia.type,
      assetId,
      mediaUrl,
      source,
      author,
      license,
      licenseUrl,
      expectedHash,
      audit,
      reason: editorialDisallowed
        ? "Utilisation éditoriale restreinte ou droits réservés sur ce média."
        : "Licence absente, inconnue ou non vérifiée.",
      unusedMedia,
      blurRegionsCount,
    };
  }

  if (activeMedia.licenseValidated !== true) {
    return {
      tabIndex,
      storyId,
      storyOrder,
      storyTitle,
      segmentIndex,
      globalSegmentIndex,
      segmentId,
      segmentTitle,
      status: "pendingValidation",
      requiresCertification: true,
      isBlocked: true,
      renderedMedia: activeMedia,
      mediaType: activeMedia.type,
      assetId,
      mediaUrl,
      source,
      author,
      license,
      licenseUrl,
      expectedHash,
      audit,
      reason: "Certification humaine requise sur le média actif.",
      unusedMedia,
      blurRegionsCount,
    };
  }

  if (audit) {
    const idMatches = audit.mediaId === assetId;
    const urlMatches = !audit.mediaUrl || audit.mediaUrl === mediaUrl;
    const hashMatches = audit.hash === expectedHash;
    if (!idMatches || !urlMatches || !hashMatches) {
      return {
        tabIndex,
        storyId,
        storyOrder,
        storyTitle,
        segmentIndex,
        globalSegmentIndex,
        segmentId,
        segmentTitle,
        status: "pendingValidation",
        requiresCertification: true,
        isBlocked: true,
        renderedMedia: activeMedia,
        mediaType: activeMedia.type,
        assetId,
        mediaUrl,
        source,
        author,
        license,
        licenseUrl,
        expectedHash,
        audit,
        reason:
          "Le média actif ou ses métadonnées ont changé depuis la dernière certification.",
        unusedMedia,
        blurRegionsCount,
      };
    }
  }

  return {
    tabIndex,
    storyId,
    storyOrder,
    storyTitle,
    segmentIndex,
    globalSegmentIndex,
    segmentId,
    segmentTitle,
    status: "licensed",
    requiresCertification: true,
    isBlocked: false,
    renderedMedia: activeMedia,
    mediaType: activeMedia.type,
    assetId,
    mediaUrl,
    source,
    author,
    license,
    licenseUrl,
    expectedHash,
    audit,
    unusedMedia,
    blurRegionsCount,
  };
}

export function evaluateEditionMediaRights(
  tabs: Tab[] | undefined | null
): EditionMediaRightsEvaluation {
  const safeTabs = Array.isArray(tabs) ? tabs : [];
  const statusCounts: Record<MediaRightsStatus, number> = {
    unused: 0,
    licensed: 0,
    unlicensed: 0,
    pendingValidation: 0,
  };
  const segments: SegmentMediaRightsEvaluation[] = [];
  const blockingIssues: MediaRightsBlockingIssue[] = [];
  const blockingReasons: string[] = [];
  const attributions: Array<{ text: string; licenseUrl?: string }> = [];
  let unusedLegacyMediaCount = 0;
  let globalSegmentIndex = 0;

  safeTabs.forEach((tab, tabIndex) => {
    const storyId = getTabStoryId(tab, tabIndex);
    const storyOrder = tabIndex + 1;
    const storyTitle =
      tab?.manuscript?.meta?.title?.trim() || `Sujet #${storyOrder}`;
    const segs = tab?.manuscript?.segments || [];

    segs.forEach((seg, segmentIndex) => {
      globalSegmentIndex += 1;
      const evaluation = evaluateSegmentMediaRights(seg, {
        tabIndex,
        storyId,
        storyOrder,
        storyTitle,
        segmentIndex,
        globalSegmentIndex,
      });

      statusCounts[evaluation.status] += 1;
      unusedLegacyMediaCount += evaluation.unusedMedia.length;
      segments.push(evaluation);

      if (evaluation.renderedMedia) {
        const attrText = formatMediaAttributionText(evaluation.renderedMedia);
        if (
          attrText &&
          !attributions.some((existing) => existing.text === attrText)
        ) {
          attributions.push({
            text: attrText,
            licenseUrl: evaluation.licenseUrl || undefined,
          });
        }
      }

      if (evaluation.isBlocked && evaluation.status !== "unused" && evaluation.status !== "licensed") {
        const reason =
          evaluation.reason || "Licence média externe non certifiée.";
        blockingIssues.push({
          tabIndex,
          storyId,
          storyOrder,
          storyTitle,
          segmentIndex,
          globalSegmentIndex,
          segmentId: evaluation.segmentId,
          segmentTitle: evaluation.segmentTitle,
          assetId: evaluation.assetId,
          mediaUrl: evaluation.mediaUrl,
          source: evaluation.source,
          license: evaluation.license || "Licence inconnue",
          status: evaluation.status,
          reason,
        });

        const prefix =
          safeTabs.length > 1
            ? `Sujet #${storyOrder} · Séquence ${segmentIndex + 1}`
            : `Séquence ${globalSegmentIndex}`;
        blockingReasons.push(`${prefix} (${evaluation.segmentTitle}) : ${reason}`);
      }
    });
  });

  return {
    canExport: blockingIssues.length === 0,
    statusCounts,
    unusedLegacyMediaCount,
    segments,
    blockingIssues,
    blockingReasons,
    attributions,
  };
}

function isSameMediaAsset(a: MediaAssetType, b: MediaAssetType): boolean {
  if (a === b) return true;
  const idA = getMediaAssetId(a);
  const idB = getMediaAssetId(b);
  const urlA = getMediaUrlValue(a);
  const urlB = getMediaUrlValue(b);
  return Boolean((idA && idA === idB) || (urlA && urlA === urlB));
}

export function buildMediaRightsAuditEntry(
  media: MediaAssetType,
  validatedBy = "Journaliste / Éditeur"
): MediaRightsAudit {
  const url = getMediaUrlValue(media);
  return {
    mediaId: getMediaAssetId(media),
    mediaUrl: url || undefined,
    source: inferMediaSource(media),
    license: (media.license || "").trim(),
    validatedAt: new Date().toISOString(),
    validatedBy,
    hash: computeMediaRightsHash(media),
  };
}

/**
 * Maximum number of historical certification audit entries retained per segment.
 * Oldest entries are dropped first while keeping newest entries in chronological order.
 */
export const MAX_RIGHTS_AUDIT_HISTORY = 50;

/**
 * Toggle license certification strictly on the active asset (`mainMedia` and its
 * matching entry in `images[]` if present), updating audit hash and segment state.
 */
export function applySegmentLicenseCertification(
  segment: SegmentType,
  validated: boolean,
  validatedBy = "Journaliste / Éditeur"
): { ok: boolean; error?: string; segment: SegmentType } {
  const activeMedia = resolveActiveSegmentMedia(segment);
  if (!activeMedia) {
    return {
      ok: true,
      segment: {
        ...segment,
        licenseValidated: false,
        rightsAudit: undefined,
      },
    };
  }

  const editorialDisallowed =
    "editorialUseAllowed" in activeMedia && activeMedia.editorialUseAllowed === false;

  if (validated && !isDocumentaryPhotoCertificationAllowed(activeMedia)) {
    return {
      ok: false,
      error:
        "Certification documentaire interdite : une image générée par IA locale (ComfyUI) est une reconstitution visuelle et ne peut pas être certifiée comme photographie documentaire.",
      segment: {
        ...segment,
        mainMedia: segment.mainMedia
          ? {
              ...segment.mainMedia,
              licenseValidated: false,
              rightsAudit: undefined,
              ...("provider" in segment.mainMedia && segment.mainMedia.provider === "generated"
                ? { provenance: "AI_RECONSTRUCTION" as const }
                : {}),
            }
          : undefined,
        licenseValidated: false,
        rightsAudit: undefined,
      },
    };
  }

  if (validated && (editorialDisallowed || !hasKnownVerifiedLicense(activeMedia.license))) {
    return {
      ok: false,
      error: editorialDisallowed
        ? "Certification impossible : ce média comporte une restriction de droits interdisant la diffusion éditoriale."
        : "Certification impossible : la licence de ce média est absente ou inconnue. Renseignez une licence vérifiée ou remplacez le média.",
      segment: {
        ...segment,
        mainMedia: segment.mainMedia
          ? { ...segment.mainMedia, licenseValidated: false, rightsAudit: undefined }
          : undefined,
        licenseValidated: false,
        rightsAudit: undefined,
      },
    };
  }

  const nextAudit = validated
    ? buildMediaRightsAuditEntry(activeMedia, validatedBy)
    : undefined;

  const updatedMedia: MediaAssetType = {
    ...activeMedia,
    licenseValidated: validated,
    rightsAudit: nextAudit,
  };

  const nextImages = segment.images
    ? segment.images.map((item) =>
        isSameMediaAsset(item, activeMedia)
          ? {
              ...item,
              licenseValidated: validated,
              rightsAudit: nextAudit,
            }
          : item
      )
    : undefined;

  const nextHistory = nextAudit
    ? [...(segment.rightsAuditHistory || []), nextAudit].slice(-MAX_RIGHTS_AUDIT_HISTORY)
    : segment.rightsAuditHistory;

  return {
    ok: true,
    segment: {
      ...segment,
      mainMedia: updatedMedia,
      ...(nextImages ? { images: nextImages } : {}),
      licenseValidated: validated,
      rightsAudit: nextAudit,
      ...(nextHistory ? { rightsAuditHistory: nextHistory } : {}),
    },
  };
}

/**
 * Replace or remove a segment's active `mainMedia` while resetting `segment.licenseValidated`
 * and `rightsAudit` to match the replacement asset's actual verified certification state.
 */
export function replaceSegmentMainMedia(
  segment: SegmentType,
  nextMedia: MediaAssetType | undefined
): SegmentType {
  if (!nextMedia) {
    return {
      ...segment,
      mainMedia: undefined,
      images: [],
      licenseValidated: false,
      rightsAudit: undefined,
    };
  }

  if (!isExternalMedia(nextMedia)) {
    return {
      ...segment,
      mainMedia: nextMedia,
      licenseValidated: false,
      rightsAudit: undefined,
    };
  }

  if (isAiReconstructionMedia(nextMedia)) {
    const resolvedStatus: AiVisualStatus =
      "visualStatus" in nextMedia && nextMedia.visualStatus
        ? nextMedia.visualStatus
        : "pending_review";
    const normalizedAiMedia: MediaAssetType = {
      ...nextMedia,
      ...(nextMedia.type !== "map"
        ? {
            provider: "generated" as const,
            provenance: "AI_RECONSTRUCTION" as const,
            generatedByAi: true,
            visualStatus: resolvedStatus,
            license: nextMedia.license?.trim() || "AI Reconstruction (Local ComfyUI)",
          }
        : {}),
      licenseValidated: false,
      rightsAudit: undefined,
    };
    const nextImages = segment.images
      ? segment.images.map((item) =>
          isSameMediaAsset(item, normalizedAiMedia) ? normalizedAiMedia : item
        )
      : undefined;
    return {
      ...segment,
      mainMedia: normalizedAiMedia,
      ...(nextImages ? { images: nextImages } : {}),
      licenseValidated: false,
      rightsAudit: undefined,
    };
  }

  const hasValidLicense = hasKnownVerifiedLicense(nextMedia.license);
  const candidateExpectedHash = computeMediaRightsHash(nextMedia);
  const hasMatchingAudit =
    !nextMedia.rightsAudit ||
    (nextMedia.rightsAudit.mediaId === getMediaAssetId(nextMedia) &&
      nextMedia.rightsAudit.hash === candidateExpectedHash);

  const isCertified =
    nextMedia.licenseValidated === true && hasValidLicense && hasMatchingAudit;

  const resolvedAudit = isCertified
    ? nextMedia.rightsAudit || buildMediaRightsAuditEntry(nextMedia)
    : undefined;

  const normalizedMedia: MediaAssetType = {
    ...nextMedia,
    licenseValidated: isCertified,
    rightsAudit: resolvedAudit,
  };

  const nextImages = segment.images
    ? segment.images.map((item) =>
        isSameMediaAsset(item, normalizedMedia) ? normalizedMedia : item
      )
    : undefined;

  return {
    ...segment,
    mainMedia: normalizedMedia,
    ...(nextImages ? { images: nextImages } : {}),
    licenseValidated: isCertified,
    rightsAudit: resolvedAudit,
  };
}

/**
 * Explicitly approve or reject an actively used AI-generated asset (never documentary-certified).
 */
export function applySegmentAiVisualReview(
  segment: SegmentType,
  visualStatus: AiVisualStatus,
  reviewedBy = "Journaliste / Éditeur"
): { ok: boolean; error?: string; segment: SegmentType } {
  const activeMedia = resolveActiveSegmentMedia(segment);
  if (!activeMedia || !isAiReconstructionMedia(activeMedia) || activeMedia.type === "map") {
    return {
      ok: false,
      error: "Aucun visuel généré par IA actif sur cette séquence.",
      segment,
    };
  }

  const reviewedAt = new Date().toISOString();
  const updatedMedia: MediaAssetType = {
    ...activeMedia,
    provider: "generated",
    provenance: "AI_RECONSTRUCTION",
    generatedByAi: true,
    visualStatus,
    aiReviewedAt: reviewedAt,
    aiReviewedBy: reviewedBy,
    license: activeMedia.license?.trim() || "AI Reconstruction (Local ComfyUI)",
    licenseValidated: false,
    rightsAudit: undefined,
  };

  const nextImages = segment.images
    ? segment.images.map((item) =>
        isSameMediaAsset(item, activeMedia) ? updatedMedia : item
      )
    : undefined;

  return {
    ok: true,
    segment: {
      ...segment,
      mainMedia: updatedMedia,
      ...(nextImages ? { images: nextImages } : {}),
      licenseValidated: false,
      rightsAudit: undefined,
    },
  };
}

/**
 * Append an AI image candidate into `segment.aiCandidates[]` using bounded FIFO max 4 retention.
 */
export function appendAiImageCandidate(
  existing: AiImageCandidate[] | undefined,
  nextCandidate: AiImageCandidate,
  maxCandidates = 4
): AiImageCandidate[] {
  const limit = Math.max(1, maxCandidates);
  const filtered = (existing || []).filter((item) => item.id !== nextCandidate.id);
  const combined = [...filtered, nextCandidate];
  if (combined.length <= limit) {
    return combined;
  }
  return combined.slice(combined.length - limit);
}

export function getUnvalidatedRenderedMedia(
  segment: SegmentType
): MediaAssetType[] {
  const evalResult = evaluateSegmentMediaRights(segment);
  return evalResult.isBlocked && evalResult.renderedMedia
    ? [evalResult.renderedMedia]
    : [];
}

export function getUnvalidatedRenderedMediaForManuscripts(
  manuscripts: Array<{ segments?: SegmentType[] }>
): Array<{ segmentIdx: number; media: MediaAssetType }> {
  const issues: Array<{ segmentIdx: number; media: MediaAssetType }> = [];
  let segmentIdx = 0;
  for (const manuscript of manuscripts) {
    for (const segment of manuscript.segments || []) {
      segmentIdx++;
      for (const media of getUnvalidatedRenderedMedia(segment)) {
        issues.push({ segmentIdx, media });
      }
    }
  }
  return issues;
}

export function getNumberCardValue(text: string): string | null {
  return (
    text.match(
      /\b(\d+(?:[.,]\d+)?\s*(?:%|pour cent|€|euros?|dollars?|millions?|milliards?)?)(?!\w)/i
    )?.[1] || null
  );
}

export function isValidBlurRegion(region: BlurRegion): boolean {
  return (
    [region.x, region.y, region.w, region.h].every(Number.isFinite) &&
    region.x >= 0 &&
    region.y >= 0 &&
    region.w > 0 &&
    region.h > 0 &&
    region.x + region.w <= 1 &&
    region.y + region.h <= 1
  );
}

export function getInvalidBlurRegions(segment: SegmentType): BlurRegion[] {
  const media = getRenderedMedia(segment)[0];
  const regions = [
    ...(segment.blurRegions || []),
    ...(media && "blurRegions" in media ? media.blurRegions || [] : []),
  ];
  return regions.filter((region) => !isValidBlurRegion(region));
}

export function assertValidBlurRegions(segments: SegmentType[]): void {
  for (let index = 0; index < segments.length; index++) {
    if (getInvalidBlurRegions(segments[index]).length > 0) {
      throw new Error(
        `Zone de floutage invalide dans la séquence ${index + 1} (${segments[index].id}).`
      );
    }
  }
}
