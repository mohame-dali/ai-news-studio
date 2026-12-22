/**
 * AI News Studio — Versioned French Newsroom Style Profiles & Rules
 */

export type NewsroomStyleProfile =
  | "neutre_jt"
  | "pedagogique"
  | "economie_precise"
  | "alerte_factuelle"
  | "vox_classic"
  | "vox_modern";

export interface NewsroomStyleSpec {
  id: NewsroomStyleProfile;
  label: string;
  description: string;
  bannedIntros: string[];
  bannedOutros: string[];
  aiSlopCatalog: Array<{ pattern: RegExp; replacement: string; reason: string }>;
  typographyRules: {
    useGuillemetsForQuotes: boolean;
    spaceBeforePunctuation: boolean;
  };
}

export const NEWSROOM_STYLE_PROFILES: Record<NewsroomStyleProfile, NewsroomStyleSpec> = {
  neutre_jt: {
    id: "neutre_jt",
    label: "Journal télévisé neutre (Standard)",
    description: "Ton journalistique factuel, concis et direct, sans emphase ni formule creuse.",
    bannedIntros: [
      "bonjour à tous",
      "bienvenue dans ce journal",
      "aujourd'hui nous allons voir",
      "voici les actualités",
      "dans cette vidéo",
    ],
    bannedOutros: [
      "en conclusion",
      "ainsi s'achève ce sujet",
      "n'oubliez pas de vous abonner",
      "merci d'avoir regardé",
      "à bientôt pour de nouvelles actualités",
    ],
    aiSlopCatalog: [
      {
        pattern: /\bce n'est pas seulement\b/gi,
        replacement: "C'est",
        reason: "Structure artificielle en 'non seulement... mais encore'",
      },
      {
        pattern: /\bdans un paysage en constante mutation\b/gi,
        replacement: "Actuellement",
        reason: "Cliché journalistique vide de sens",
      },
      {
        pattern: /\btournant décisif\b/gi,
        replacement: "étape clé",
        reason: "Hyperbole sensationnaliste",
      },
      {
        pattern: /\brévolutionnaire\b/gi,
        replacement: "inédit",
        reason: "Superlatif marketing non sourcé",
      },
      {
        pattern: /\bsans précédent\b/gi,
        replacement: "marquant",
        reason: "Généralisation excessive",
      },
    ],
    typographyRules: {
      useGuillemetsForQuotes: true,
      spaceBeforePunctuation: true,
    },
  },
  pedagogique: {
    id: "pedagogique",
    label: "Décryptage pédagogique (Explainer)",
    description: "Explication claire des mécanismes et des enjeux pour le grand public.",
    bannedIntros: ["bonjour", "bienvenue", "dans cette explication"],
    bannedOutros: ["en résumé", "c'était tout pour aujourd'hui"],
    aiSlopCatalog: [
      {
        pattern: /\bil est important de souligner que\b/gi,
        replacement: "Il ressort que",
        reason: "Transition lourde et robotique",
      },
    ],
    typographyRules: {
      useGuillemetsForQuotes: true,
      spaceBeforePunctuation: true,
    },
  },
  economie_precise: {
    id: "economie_precise",
    label: "Économie & Données précises",
    description: "Rigueur chiffrée, traçabilité des indicateurs et neutralité financière.",
    bannedIntros: ["les marchés s'agitent", "c'est une révolution financière"],
    bannedOutros: ["l'avenir nous dira", "Affaire à suivre"],
    aiSlopCatalog: [],
    typographyRules: {
      useGuillemetsForQuotes: true,
      spaceBeforePunctuation: true,
    },
  },
  alerte_factuelle: {
    id: "alerte_factuelle",
    label: "Alerte & Faits confirmés (Breaking)",
    description: "Urgence factuelle stricte, limites documentaires explicites et zéro spéculation.",
    bannedIntros: ["alerte générale", "coup de tonnerre"],
    bannedOutros: ["Restez connectés"],
    aiSlopCatalog: [],
    typographyRules: {
      useGuillemetsForQuotes: true,
      spaceBeforePunctuation: true,
    },
  },
  vox_classic: {
    id: "vox_classic",
    label: "Vox Classic Explainer",
    description: "Format explainer rétro : amorce par ancre visuelle concrète, question de curiosité, preuves vérifiées et rappel de fin.",
    bannedIntros: ["bonjour à tous", "bienvenue dans cette vidéo", "aujourd'hui nous allons voir"],
    bannedOutros: ["n'oubliez pas de vous abonner", "voilà c'est tout", "à bientôt"],
    aiSlopCatalog: [],
    typographyRules: {
      useGuillemetsForQuotes: true,
      spaceBeforePunctuation: true,
    },
  },
  vox_modern: {
    id: "vox_modern",
    label: "Vox Modern Explainer",
    description: "Format explainer contemporain : rythme dynamique, espace ouvert, blocs de preuves nets et surlignage citron.",
    bannedIntros: ["bonjour", "bienvenue", "dans ce format"],
    bannedOutros: ["abonnez-vous", "merci d'avoir regardé"],
    aiSlopCatalog: [],
    typographyRules: {
      useGuillemetsForQuotes: true,
      spaceBeforePunctuation: true,
    },
  },
};

export const BROADCAST_FORMAT_TAGS_TO_EXCLUDE = [
  "podcast",
  "podcasts",
  "replay",
  "direct",
  "video",
  "vidéo",
  "videos",
  "vidéos",
  "chronique",
  "chroniques",
  "emission",
  "émission",
  "emissions",
  "émissions",
  "episode",
  "épisode",
  "episodes",
  "épisodes",
  "interview",
  "interviews",
  "reportage",
  "reportages",
  "jt",
  "journal",
  "audio",
  "exclusif",
  "exclusive",
];

const EXPLAINER_TRIGGER_WORDS = /\b(?:pourquoi|comment|decryptage|décryptage|analyse|enjeu|historique|reforme|réforme|loi|politique|societe|société|economie|économie|science|technologie|climat|transition)\b/i;
const CRIME_OR_BREAKING_WORDS = /\b(?:faits divers|accident|meurtre|agression|incendie|fusillade|cambriolage|tribunal|faits-divers)\b/i;

export function suggestVoxModeForStory(title: string, content: string, category?: string): "vox_classic" | "vox_modern" | null {
  const combined = `${title || ""} ${content || ""} ${category || ""}`.toLowerCase();
  
  if (CRIME_OR_BREAKING_WORDS.test(combined)) {
    return null; // Never recommend Vox for breaking news wires or crime briefs
  }

  const hasExplainerFraming = EXPLAINER_TRIGGER_WORDS.test(combined) || combined.length > 350;
  const hasEvidence = /\b(?:\d+[%€$]|\b\d{4}\b|selon|rapport|étude|chiffres|ministère|insee)\b/i.test(combined);

  if (hasExplainerFraming && hasEvidence) {
    // Choose classic for historical/policy/institutions, modern for economy/tech/societal trends
    if (/\b(?:historique|loi|politique|institution|siècle|passé)\b/i.test(combined)) {
      return "vox_classic";
    }
    return "vox_modern";
  }

  return null;
}

