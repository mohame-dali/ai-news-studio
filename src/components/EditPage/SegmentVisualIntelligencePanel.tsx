import React, { FC, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Descriptions,
  Flex,
  Input,
  Modal,
  Space,
  Tag,
  Typography,
} from "antd";
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  DownOutlined,
  ExclamationCircleOutlined,
  EyeOutlined,
  LockOutlined,
  SearchOutlined,
  UndoOutlined,
  UpOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import type { MediaEvidenceScores, SegmentType, Tab } from "@/types";
import {
  acceptSegmentVisualRecommendation,
  buildVisualEditorialExplanation,
  extractMediaProvenanceSummary,
  getEffectiveSegmentVisualRequirement,
  getSegmentEditionWarnings,
  hasManualMediaOverride,
  hasManualSceneOverride,
  MEDIA_CATEGORY_LABELS_FR,
  planVisualControlActionConfirmation,
  rejectSegmentVisualRecommendation,
  restoreSystemVisualRecommendation,
  retainCurrentSegmentMedia,
  retainManualSegmentScene,
  RIGHTS_UI_STATE_META,
  VISUAL_RECOMMENDATION_STATUS_META,
  type VisualActionConfirmationPlan,
} from "@/lib/editorialVisualControl";

const { Text } = Typography;

interface SegmentVisualIntelligencePanelProps {
  segment: SegmentType;
  tab?: Tab;
  segmentIndex: number;
  onSyncSegment: (nextSegment: SegmentType) => void;
  onOpenReplaceMedia: (initialQuery?: string) => void;
}

const VISUAL_INTENT_LABELS: Record<string, { label: string; color: string }> = {
  documentary_proof: { label: "Preuve documentaire", color: "geekblue" },
  location_context: { label: "Contexte géographique", color: "purple" },
  quantitative_chart: { label: "Graphique chiffré", color: "cyan" },
  impact_kpi: { label: "Chiffre d'impact (KPI)", color: "gold" },
  causal_diagram: { label: "Schéma causal", color: "blue" },
  verified_quote: { label: "Citation sourcée", color: "gold" },
  epistemic_caution: { label: "Prudence épistémique", color: "orange" },
  conceptual_illustration: {
    label: "Illustration conceptuelle",
    color: "default",
  },
};

const PREFERRED_MEDIUM_LABELS: Record<string, string> = {
  documentary_media: "Média documentaire",
  archival_media: "Archive historique",
  vector_scene: "Scène vectorielle",
  quote_card: "Carte de citation",
  kinetic_typography: "Typographie dynamique",
  illustration_scene: "Scène d'illustration",
};

const EPISTEMIC_STATUS_LABELS: Record<string, string> = {
  confirmed_fact: "Fait confirmé (confirmed_fact)",
  official_explanation: "Explication officielle (official_explanation)",
  expert_interpretation: "Interprétation d'expert (expert_interpretation)",
  correlation: "Corrélation observée (correlation)",
  hypothesis: "Hypothèse (hypothesis)",
  disputed_or_unknown: "Contesté ou inconnu (disputed_or_unknown)",
};

const CONFLICT_KIND_LABELS: Record<string, string> = {
  media_shadowed_by_scene: "Média masqué par une scène",
  manual_scene_differs: "Scène manuelle différente",
  manual_media_differs: "Média manuel différent",
  breaking_evidence_caution: "Prudence factuelle (breaking)",
};

const SCORE_DIMENSION_LABELS: Array<{
  key: keyof MediaEvidenceScores;
  label: string;
}> = [
  { key: "entityRelevance", label: "Entités nommées" },
  { key: "eventSubjectRelevance", label: "Pertinence sujet / événement" },
  { key: "geographicRelevance", label: "Ancrage géographique" },
  { key: "temporalRelevance", label: "Cohérence temporelle" },
  { key: "visualRequirementCompatibility", label: "Adéquation exigence P3.3" },
  { key: "documentarySuitability", label: "Valeur documentaire" },
  { key: "aspectRatioFit", label: "Ratio / Cadrage" },
  { key: "resolutionUsability", label: "Résolution" },
  { key: "rightsProvenanceScore", label: "Droits & provenance" },
  { key: "deduplicationPenalty", label: "Pénalité doublon (malus)" },
];

export const SegmentVisualIntelligencePanel: FC<
  SegmentVisualIntelligencePanelProps
> = ({
  segment,
  tab,
  segmentIndex,
  onSyncSegment,
  onOpenReplaceMedia,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [showAllScores, setShowAllScores] = useState(false);
  const [rejectionNote, setRejectionNote] = useState(
    segment.visualControl?.rejectionReason || ""
  );
  const [pendingConfirm, setPendingConfirm] = useState<{
    action: "accept_recommendation" | "restore_recommendation";
    plan: VisualActionConfirmationPlan;
  } | null>(null);

  const requirement = useMemo(
    () => getEffectiveSegmentVisualRequirement(segment, tab, segmentIndex),
    [segment, tab, segmentIndex]
  );

  const visualPlan = tab?.manuscript?.meta?.visualPlan;

  const explanation = useMemo(
    () => buildVisualEditorialExplanation(requirement, segment, visualPlan),
    [requirement, segment, visualPlan]
  );

  const provenance = useMemo(
    () => extractMediaProvenanceSummary(segment.mainMedia, segment),
    [segment]
  );

  const mediaEvaluation = useMemo(() => {
    if (
      segment.mainMedia &&
      "mediaEvaluation" in segment.mainMedia &&
      segment.mainMedia.mediaEvaluation
    ) {
      return segment.mainMedia.mediaEvaluation;
    }
    return undefined;
  }, [segment.mainMedia]);

  const dedupWarnings = useMemo(
    () => getSegmentEditionWarnings(segment, tab),
    [segment, tab]
  );

  const decisionStatus = segment.visualControl?.recommendationStatus || "pending";
  const decisionMeta = VISUAL_RECOMMENDATION_STATUS_META[decisionStatus];
  const intentMeta = VISUAL_INTENT_LABELS[requirement.visualIntent] || {
    label: requirement.visualIntent,
    color: "default",
  };
  const hasManualMedia = hasManualMediaOverride(segment);
  const hasManualScene = hasManualSceneOverride(segment);

  const requiresDocumentaryProof =
    mediaEvaluation?.requiresDocumentaryProof ??
    (requirement.visualIntent === "documentary_proof" ||
      requirement.preferredMedium === "documentary_media" ||
      requirement.preferredMedium === "archival_media");

  const activeThematicMismatch = Boolean(
    requiresDocumentaryProof &&
      provenance?.mediaCategory === "thematic_stock"
  );

  const runActionWithGuard = (
    action: "accept_recommendation" | "restore_recommendation",
    confirmed = false
  ) => {
    const plan = planVisualControlActionConfirmation({
      tab,
      segment,
      action,
    });
    if (plan.requiresConfirmation && !confirmed) {
      setPendingConfirm({ action, plan });
      return;
    }

    const res =
      action === "accept_recommendation"
        ? acceptSegmentVisualRecommendation(segment, tab, { confirmed })
        : restoreSystemVisualRecommendation(segment, tab, { confirmed });

    if (res.ok) {
      onSyncSegment(res.segment);
      setPendingConfirm(null);
    }
  };

  const handleReject = () => {
    const res = rejectSegmentVisualRecommendation(segment, tab, rejectionNote);
    if (res.ok) {
      onSyncSegment(res.segment);
    }
  };

  const handleRetainMedia = () => {
    const res = retainCurrentSegmentMedia(segment, tab);
    if (res.ok) {
      onSyncSegment(res.segment);
    }
  };

  const handleRetainScene = () => {
    const res = retainManualSegmentScene(segment, tab);
    if (res.ok) {
      onSyncSegment(res.segment);
    }
  };

  return (
    <div
      className="mt-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-900/50 p-2.5 space-y-2"
      data-testid={`segment-visual-control-${segmentIndex}`}
    >
      {/* Compact Header & Quick Actions */}
      <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
        <Flex align="center" gap={6} wrap="wrap">
          <Text strong className="text-[11px] uppercase tracking-wider text-slate-700 dark:text-slate-200">
            Contrôle visuel (P3.3)
          </Text>
          <Tag color={intentMeta.color} className="!mr-0 text-[10px]">
            {intentMeta.label}
          </Tag>
          <Tag className="!mr-0 text-[10px]">
            {PREFERRED_MEDIUM_LABELS[requirement.preferredMedium] ||
              requirement.preferredMedium}
          </Tag>
          {requirement.suggestedSceneType && (
            <Tag color="geekblue" className="!mr-0 text-[10px]">
              Scène suggérée : {requirement.suggestedSceneType}
            </Tag>
          )}
          <Tag color={decisionMeta.color} className="!mr-0 text-[10px]">
            {decisionMeta.label}
          </Tag>
          {provenance?.mediaCategory && (
            <Tag
              color={MEDIA_CATEGORY_LABELS_FR[provenance.mediaCategory].color}
              className="!mr-0 text-[10px]"
            >
              {MEDIA_CATEGORY_LABELS_FR[provenance.mediaCategory].label}
            </Tag>
          )}
          {provenance && (
            <Tag
              color={RIGHTS_UI_STATE_META[provenance.rightsClassification.state].color}
              className="!mr-0 text-[10px]"
            >
              {RIGHTS_UI_STATE_META[provenance.rightsClassification.state].label}
            </Tag>
          )}
          {activeThematicMismatch && (
            <Tag color="error" className="!mr-0 text-[10px]">
              Illustration thématique ≠ preuve documentaire
            </Tag>
          )}
          {(requirement.conflict || dedupWarnings.length > 0) && (
            <Tag color="warning" className="!mr-0 text-[10px]">
              <WarningOutlined /> {dedupWarnings.length + (requirement.conflict ? 1 : 0)} alerte(s)
            </Tag>
          )}
        </Flex>

        <Flex gap={6} wrap="wrap" align="center">
          <Button
            size="small"
            type={decisionStatus === "accepted" ? "primary" : "default"}
            icon={<CheckCircleOutlined />}
            onClick={() => runActionWithGuard("accept_recommendation", false)}
            aria-label={`Accepter la recommandation visuelle du segment ${segmentIndex + 1}`}
            className="text-[11px]"
          >
            Accepter
          </Button>
          <Button
            size="small"
            danger
            type={decisionStatus === "rejected" ? "primary" : "default"}
            icon={<CloseCircleOutlined />}
            onClick={handleReject}
            aria-label={`Refuser la recommandation visuelle du segment ${segmentIndex + 1}`}
            className="text-[11px]"
          >
            Refuser
          </Button>
          <Button
            size="small"
            icon={<SearchOutlined />}
            onClick={() => onOpenReplaceMedia(requirement.searchQueries[0])}
            aria-label={`Rechercher des alternatives média pour le segment ${segmentIndex + 1}`}
            className="text-[11px]"
          >
            Alternatives
          </Button>
          <Button
            size="small"
            type="text"
            icon={expanded ? <UpOutlined /> : <DownOutlined />}
            aria-expanded={expanded}
            aria-label={
              expanded
                ? `Masquer les détails visuels du segment ${segmentIndex + 1}`
                : `Afficher les détails visuels et la provenance du segment ${segmentIndex + 1}`
            }
            onClick={() => setExpanded((v) => !v)}
            className="text-[11px] font-semibold"
          >
            {expanded ? "Masquer" : "Détails & Provenance"}
          </Button>
        </Flex>
      </Flex>

      {activeThematicMismatch && (
        <Alert
          type="warning"
          showIcon
          className="text-[11px] py-1"
          title="Illustration thématique active sur une séquence exigeant une preuve documentaire"
          description="Ce visuel d'illustration générique ne doit pas être présenté comme une preuve factuelle directe. Recherchez une archive ou photographie documentaire si disponible."
        />
      )}

      {expanded && (
        <div className="pt-2 border-t border-slate-200 dark:border-slate-700 space-y-3 text-xs">
          {/* Phase 1: Segment Visual Requirement & Evidence vs Heuristic Explanation */}
          <div className="p-2.5 rounded bg-white dark:bg-gray-900 border border-slate-200 dark:border-slate-700 space-y-2">
            <Flex justify="space-between" align="center" wrap="wrap" gap={6}>
              <Text strong className="text-[11px] uppercase tracking-wider text-slate-600 dark:text-slate-300">
                1. Exigence visuelle & Raisonnement éditorial
              </Text>
              {requirement.epistemicStatus && (
                <Tag color="blue" className="!mr-0 text-[10px]">
                  Statut épistémique :{" "}
                  {EPISTEMIC_STATUS_LABELS[requirement.epistemicStatus] ||
                    requirement.epistemicStatus}
                </Tag>
              )}
            </Flex>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-2 text-[11px]">
              <div>
                <span className="text-gray-500 block">Traitement recommandé :</span>
                <span className="font-medium text-gray-800 dark:text-gray-200">
                  {requirement.recommendedScene
                    ? `Scène ${requirement.recommendedScene.type}`
                    : requirement.suggestedSceneType
                      ? `Scène ${requirement.suggestedSceneType}`
                      : PREFERRED_MEDIUM_LABELS[requirement.preferredMedium] || "Non renseigné"}
                </span>
              </div>
              <div>
                <span className="text-gray-500 block">Entités requises :</span>
                <span className="font-medium text-gray-800 dark:text-gray-200">
                  {requirement.requiredEntities.length > 0
                    ? requirement.requiredEntities.join(", ")
                    : "Non renseigné"}
                </span>
              </div>
              <div>
                <span className="text-gray-500 block">Lieu pertinent :</span>
                <span className="font-medium text-gray-800 dark:text-gray-200">
                  {requirement.relevantLocation || "Non renseigné"}
                </span>
              </div>
              <div>
                <span className="text-gray-500 block">Période / date pertinente :</span>
                <span className="font-medium text-gray-800 dark:text-gray-200">
                  {requirement.relevantPeriodOrDate || "Non renseignée"}
                </span>
              </div>
            </div>

            {requirement.searchQueries.length > 0 && (
              <div className="space-y-1">
                <span className="text-[11px] text-gray-500 block">
                  Requêtes de recherche suggérées (cliquer pour rechercher) :
                </span>
                <Flex gap={6} wrap="wrap">
                  {requirement.searchQueries.map((q, idx) => (
                    <Button
                      key={`sq-${idx}`}
                      size="small"
                      type="dashed"
                      icon={<SearchOutlined />}
                      onClick={() => onOpenReplaceMedia(q)}
                      className="text-[11px]"
                    >
                      {q}
                    </Button>
                  ))}
                </Flex>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1">
              <div className="p-2 rounded bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200/70 dark:border-emerald-800/50">
                <Text strong className="text-[11px] text-emerald-900 dark:text-emerald-200 block mb-1">
                  Fondements probants (preuves & faits sourcés)
                </Text>
                {explanation.evidenceBasedReasons.length > 0 ? (
                  <ul className="list-disc list-inside text-[11px] text-gray-700 dark:text-gray-300 space-y-0.5 mb-0">
                    {explanation.evidenceBasedReasons.map((r, i) => (
                      <li key={`ev-r-${i}`}>{r}</li>
                    ))}
                  </ul>
                ) : (
                  <Text type="secondary" className="text-[11px]">
                    Aucun indicateur probant explicite lié à cette séquence.
                  </Text>
                )}
              </div>

              <div className="p-2 rounded bg-amber-50/60 dark:bg-amber-950/20 border border-amber-200/70 dark:border-amber-800/50">
                <Text strong className="text-[11px] text-amber-900 dark:text-amber-200 block mb-1">
                  Recommandations heuristiques (aide rédactionnelle)
                </Text>
                {explanation.heuristicReasons.length > 0 ? (
                  <ul className="list-disc list-inside text-[11px] text-gray-700 dark:text-gray-300 space-y-0.5 mb-0">
                    {explanation.heuristicReasons.map((r, i) => (
                      <li key={`hu-r-${i}`}>{r}</li>
                    ))}
                  </ul>
                ) : (
                  <Text type="secondary" className="text-[11px]">
                    Aucune heuristique complémentaire.
                  </Text>
                )}
              </div>
            </div>

            {requirement.confidenceOrLimitations && (
              <Text type="secondary" className="text-[11px] block">
                <strong>Limites / confiance :</strong> {requirement.confidenceOrLimitations}
              </Text>
            )}

            {requirement.conflict && (
              <Alert
                type="warning"
                showIcon
                className="text-[11px] py-1"
                title={`Conflit visuel : ${
                  CONFLICT_KIND_LABELS[requirement.conflict.kind] ||
                  requirement.conflict.kind
                }`}
                description={requirement.conflict.message}
              />
            )}
          </div>

          {/* Phase 2: Media Evaluation & Deduplication */}
          <div className="p-2.5 rounded bg-white dark:bg-gray-900 border border-slate-200 dark:border-slate-700 space-y-2">
            <Flex justify="space-between" align="center" wrap="wrap" gap={6}>
              <Text strong className="text-[11px] uppercase tracking-wider text-slate-600 dark:text-slate-300">
                2. Évaluation média & Déduplication
              </Text>
              {mediaEvaluation && (
                <Space size={6} wrap>
                  <Tag
                    color={mediaEvaluation.accepted ? "success" : "warning"}
                    className="!mr-0 text-[10px] tabular-nums"
                  >
                    Score global : {mediaEvaluation.overallScore}/100 ·{" "}
                    {mediaEvaluation.accepted ? "Accepté" : "À vérifier / Écarté"}
                  </Tag>
                  <Button
                    size="small"
                    type="link"
                    icon={<EyeOutlined />}
                    onClick={() => setShowAllScores((v) => !v)}
                    aria-expanded={showAllScores}
                    className="p-0 h-auto text-[11px]"
                  >
                    {showAllScores ? "Masquer les 10 critères" : "Voir les 10 critères"}
                  </Button>
                </Space>
              )}
            </Flex>

            {mediaEvaluation ? (
              <div className="space-y-2">
                <Flex gap={6} wrap="wrap">
                  <Tag
                    color={MEDIA_CATEGORY_LABELS_FR[mediaEvaluation.mediaCategory].color}
                    className="!mr-0 text-[10px]"
                  >
                    Catégorie : {MEDIA_CATEGORY_LABELS_FR[mediaEvaluation.mediaCategory].label}
                  </Tag>
                  {mediaEvaluation.isThematicIllustrationOnly && (
                    <Tag color="orange" className="!mr-0 text-[10px]">
                      Illustration thématique uniquement (non documentaire)
                    </Tag>
                  )}
                  {mediaEvaluation.intentionalContinuity && (
                    <Tag color="cyan" className="!mr-0 text-[10px]">
                      Continuité visuelle intentionnelle
                    </Tag>
                  )}
                  {mediaEvaluation.isDuplicateWarning && (
                    <Tag color="warning" className="!mr-0 text-[10px]">
                      Doublon / média similaire détecté dans l&apos;édition
                    </Tag>
                  )}
                </Flex>

                {showAllScores && (
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 p-2 rounded bg-slate-50 dark:bg-slate-800/70">
                    {SCORE_DIMENSION_LABELS.map((dim) => (
                      <div key={dim.key} className="text-[10px] tabular-nums">
                        <span className="text-gray-500 block truncate" title={dim.label}>
                          {dim.label}
                        </span>
                        <span className="font-semibold text-gray-800 dark:text-gray-200">
                          {mediaEvaluation.scores[dim.key]}/100
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {mediaEvaluation.warnings.length > 0 && (
                  <ul className="list-disc list-inside text-[11px] text-amber-700 dark:text-amber-300 mb-0">
                    {mediaEvaluation.warnings.map((w, idx) => (
                      <li key={`me-w-${idx}`}>{w}</li>
                    ))}
                  </ul>
                )}
                {mediaEvaluation.reasons.length > 0 && (
                  <ul className="list-disc list-inside text-[11px] text-gray-600 dark:text-gray-300 mb-0">
                    {mediaEvaluation.reasons.map((r, idx) => (
                      <li key={`me-r-${idx}`}>{r}</li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <Text type="secondary" className="text-[11px] block">
                {segment.mainMedia
                  ? "Aucune évaluation multi-critères attachée à ce média (média d'exemple ou import manuel). Ouvrez « Alternatives » pour comparer avec évaluation probante."
                  : "Aucun média externe sélectionné sur cette séquence."}
              </Text>
            )}

            {dedupWarnings.length > 0 && (
              <Alert
                type="info"
                showIcon
                className="text-[11px] py-1"
                title="Suivi de déduplication / continuité (édition)"
                description={
                  <ul className="list-disc list-inside mb-0">
                    {dedupWarnings.map((dw, idx) => (
                      <li key={`dw-${idx}`}>
                        [{dw.kind}] {dw.message}
                      </li>
                    ))}
                  </ul>
                }
              />
            )}
          </div>

          {/* Phase 3: Provenance & Explicit Rights Distinction (NC vs ND) */}
          <div className="p-2.5 rounded bg-white dark:bg-gray-900 border border-slate-200 dark:border-slate-700 space-y-2">
            <Flex justify="space-between" align="center" wrap="wrap" gap={6}>
              <Text strong className="text-[11px] uppercase tracking-wider text-slate-600 dark:text-slate-300">
                3. Provenance & Politique de droits
              </Text>
              {provenance && (
                <Tag
                  color={RIGHTS_UI_STATE_META[provenance.rightsClassification.state].color}
                  className="!mr-0 text-[10px]"
                >
                  {RIGHTS_UI_STATE_META[provenance.rightsClassification.state].label}
                </Tag>
              )}
            </Flex>

            {provenance ? (
              <>
                <Descriptions
                  size="small"
                  column={{ xs: 1, sm: 2, md: 3 }}
                  className="text-[11px]"
                >
                  <Descriptions.Item label="1. URL originale">
                    {provenance.tenFieldRecord?.originalUrl || provenance.sourceUrl ? (
                      <a
                        href={provenance.tenFieldRecord?.originalUrl || provenance.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-blue-600 hover:underline break-all"
                      >
                        {provenance.tenFieldRecord?.originalUrl || provenance.sourceUrl}
                      </a>
                    ) : (
                      <span className="text-red-600 dark:text-red-400 font-medium">
                        Non renseignée
                      </span>
                    )}
                  </Descriptions.Item>
                  <Descriptions.Item label="2. Plateforme source">
                    {provenance.tenFieldRecord?.sourcePlatform || provenance.providerLabel || "Non renseignée"}
                  </Descriptions.Item>
                  <Descriptions.Item label="3. Créateur / Auteur">
                    {provenance.tenFieldRecord?.creator || provenance.author || (
                      <span className="text-amber-600 dark:text-amber-400">Non renseigné</span>
                    )}
                  </Descriptions.Item>
                  <Descriptions.Item label="4. Licence">
                    {provenance.licenseUrl && provenance.license ? (
                      <a
                        href={provenance.licenseUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-blue-600 hover:underline font-semibold"
                      >
                        {provenance.license}
                      </a>
                    ) : provenance.tenFieldRecord?.license || provenance.license ? (
                      <span className="font-semibold">
                        {provenance.tenFieldRecord?.license || provenance.license}
                      </span>
                    ) : (
                      <Tag color="error" className="!mr-0 text-[10px]">
                        Licence manquante / inconnue
                      </Tag>
                    )}
                  </Descriptions.Item>
                  <Descriptions.Item label="5. Conditions d'attribution">
                    {provenance.tenFieldRecord?.attributionRequirements ? (
                      <span>
                        {provenance.tenFieldRecord.attributionRequirements.required
                          ? "Requise"
                          : "Non requise"}
                        {provenance.tenFieldRecord.attributionRequirements.text
                          ? ` — ${provenance.tenFieldRecord.attributionRequirements.text}`
                          : provenance.attribution
                            ? ` — ${provenance.attribution}`
                            : ""}
                      </span>
                    ) : (
                      provenance.attribution || "Non renseignée"
                    )}
                  </Descriptions.Item>
                  <Descriptions.Item label="6. Date de récupération">
                    {provenance.tenFieldRecord?.retrievedAt || provenance.retrievedAt || "Non renseignée"}
                  </Descriptions.Item>
                  <Descriptions.Item label="7. Nom de fichier d'origine">
                    {provenance.tenFieldRecord?.originalFilename || "Non renseigné"}
                  </Descriptions.Item>
                  <Descriptions.Item label="8. Emplacement local">
                    <span className="break-all">
                      {provenance.tenFieldRecord?.localAssetLocation || "Média distant uniquement"}
                    </span>
                  </Descriptions.Item>
                  <Descriptions.Item label="9. Type de média">
                    <Tag className="!mr-0 text-[10px]">
                      {provenance.tenFieldRecord?.mediaType === "entity_vault"
                        ? "Entity Vault (SVG)"
                        : provenance.tenFieldRecord?.mediaType === "ai_reconstruction"
                          ? "Reconstitution IA"
                          : provenance.tenFieldRecord?.mediaType === "map"
                            ? "Carte vectorielle"
                            : provenance.tenFieldRecord?.mediaType === "video"
                              ? "Vidéo"
                              : "Image"}
                    </Tag>
                  </Descriptions.Item>
                  <Descriptions.Item label="10. Usage éditorial" span={3}>
                    {provenance.tenFieldRecord ? (
                      <Space size={6} wrap>
                        <Tag
                          color={
                            provenance.tenFieldRecord.editorialUsage.blocksExport
                              ? "error"
                              : "success"
                          }
                          className="!mr-0 text-[10px]"
                        >
                          {provenance.tenFieldRecord.editorialUsage.blocksExport
                            ? "Bloque l'export certifié"
                            : "Autorisé pour diffusion"}
                        </Tag>
                        <span className="text-gray-700 dark:text-gray-300">
                          {provenance.tenFieldRecord.editorialUsage.reason}
                        </span>
                      </Space>
                    ) : (
                      provenance.rightsClassification.reason
                    )}
                  </Descriptions.Item>
                  <Descriptions.Item label="Localisation">
                    {provenance.locationHint || "Non renseignée"}
                  </Descriptions.Item>
                  <Descriptions.Item label="Publié / Capturé">
                    {provenance.capturedAt || provenance.publishedAt || "Non renseigné"}
                  </Descriptions.Item>
                  <Descriptions.Item label="Format / Dimensions">
                    {provenance.dimensionsLabel || provenance.durationLabel || "Non renseigné"}
                  </Descriptions.Item>
                </Descriptions>

                <Flex gap={6} wrap="wrap" align="center">
                  <Tag
                    color={
                      provenance.rightsClassification.commercialUseRestricted
                        ? "error"
                        : "success"
                    }
                    className="!mr-0 text-[10px]"
                  >
                    Usage commercial :{" "}
                    {provenance.rightsClassification.commercialUseRestricted
                      ? "Restreint (NC / Droits réservés)"
                      : "Non restreint"}
                  </Tag>
                  <Tag
                    color={
                      provenance.rightsClassification.noDerivativesRestriction
                        ? "warning"
                        : "default"
                    }
                    className="!mr-0 text-[10px]"
                  >
                    Modifications / dérivés (ND) :{" "}
                    {provenance.rightsClassification.noDerivativesRestriction
                      ? "Interdites sans accord (ND)"
                      : "Autorisées selon licence"}
                  </Tag>
                  {provenance.stateOfficialSource && (
                    <Tag color="default" className="!mr-0 text-[10px]">
                      Source officielle étatique
                    </Tag>
                  )}
                  {provenance.virin && (
                    <Tag color="geekblue" className="!mr-0 text-[10px]">
                      VIRIN : {provenance.virin}
                    </Tag>
                  )}
                </Flex>

                {provenance.nonEndorsementDisclaimer && (
                  <Text type="secondary" className="text-[10px] block">
                    {provenance.nonEndorsementDisclaimer}
                  </Text>
                )}

                <Text type="secondary" className="text-[11px] block">
                  {provenance.rightsClassification.reason}
                </Text>
              </>
            ) : (
              <Text type="secondary" className="text-[11px] block">
                Aucun actif média externe ou cartographique n&apos;est attaché à cette séquence.
              </Text>
            )}
          </div>

          {/* Phase 4: Human Editorial Controls & Manual Override Protection */}
          <div className="p-2.5 rounded bg-white dark:bg-gray-900 border border-slate-200 dark:border-slate-700 space-y-2">
            <Text strong className="text-[11px] uppercase tracking-wider text-slate-600 dark:text-slate-300 block">
              4. Décision éditoriale & Garde-fous manuels
            </Text>

            <Flex gap={8} wrap="wrap" align="center">
              <Button
                size="small"
                type="primary"
                icon={<CheckCircleOutlined />}
                onClick={() => runActionWithGuard("accept_recommendation", false)}
              >
                Accepter la recommandation
              </Button>
              <Button
                size="small"
                danger
                icon={<CloseCircleOutlined />}
                onClick={handleReject}
              >
                Refuser la recommandation
              </Button>
              <Button
                size="small"
                icon={<LockOutlined />}
                disabled={!segment.mainMedia}
                onClick={handleRetainMedia}
              >
                Conserver le média actuel{hasManualMedia && segment.visualControl?.manualMediaProtected ? " (verrouillé)" : ""}
              </Button>
              <Button
                size="small"
                icon={<LockOutlined />}
                disabled={!hasManualScene}
                onClick={handleRetainScene}
              >
                Conserver la scène manuelle{segment.visualControl?.manualSceneProtected ? " (verrouillée)" : ""}
              </Button>
              <Button
                size="small"
                icon={<UndoOutlined />}
                onClick={() => runActionWithGuard("restore_recommendation", false)}
              >
                Restaurer la recommandation système
              </Button>
            </Flex>

            <Input
              size="small"
              placeholder="Note de refus ou consigne éditoriale (optionnel)..."
              value={rejectionNote}
              onChange={(e) => setRejectionNote(e.target.value)}
              aria-label={`Motif de refus visuel du segment ${segmentIndex + 1}`}
            />
          </div>
        </div>
      )}

      {/* Explicit Confirmation Modal for Approved Tabs & Manual Choice Protection */}
      <Modal
        open={Boolean(pendingConfirm)}
        onCancel={() => setPendingConfirm(null)}
        onOk={() => {
          if (pendingConfirm) {
            runActionWithGuard(pendingConfirm.action, true);
          }
        }}
        okText="Confirmer et appliquer"
        cancelText="Annuler"
        okButtonProps={{
          danger: Boolean(pendingConfirm?.plan.approvalWillReset),
        }}
        title={
          <Space>
            <ExclamationCircleOutlined className="text-amber-600" />
            <span>Confirmation éditoriale requise</span>
          </Space>
        }
      >
        {pendingConfirm && (
          <div className="space-y-2 text-xs py-1">
            {pendingConfirm.plan.reasons.map((reason, idx) => (
              <Alert
                key={`conf-r-${idx}`}
                type={pendingConfirm.plan.approvalWillReset ? "warning" : "info"}
                showIcon
                title={reason}
              />
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
};

export default SegmentVisualIntelligencePanel;
