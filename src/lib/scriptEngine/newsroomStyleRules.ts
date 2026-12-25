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

export const SHARED_FRENCH_AI_SLOP_CATALOG: Array<{
  pattern: RegExp;
  replacement: string;
  reason: string;
}> = [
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
    pattern: /\bdans un contexte où\b/gi,
    replacement: "Alors que",
    reason: "Locution administrative lourde à l'oreille",
  },
  {
    pattern: /\bil convient de noter\b/gi,
    replacement: "Notez que",
    reason: "Tournure bureaucratique distante",
  },
  {
    pattern: /\bil est important de souligner que\b/gi,
    replacement: "Retenez que",
    reason: "Transition lourde et robotique",
  },
  {
    pattern: /\bil est essentiel de\b/gi,
    replacement: "Il faut",
    reason: "Formule générique d'assistant IA",
  },
  {
    pattern: /\bjoue un rôle crucial\b/gi,
    replacement: "pèse directement",
    reason: "Cliché abstrait sans précision",
  },
  {
    pattern: /\bvéritable enjeu\b/gi,
    replacement: "enjeu",
    reason: "Emphase creuse de communiqué",
  },
  {
    pattern: /\ben effet\b/gi,
    replacement: "",
    reason: "Connecteur écrit qui alourdit l'oral",
  },
  {
    pattern: /\bpar ailleurs\b/gi,
    replacement: "Autre point :",
    reason: "Transition administrative peu orale",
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
];

/**
 * Canonical writing & directing craft rules distilled from:
 * - AFP / franceinfo ("écrire pour l'oreille")
 * - Reuters Institute / BBC / Brut / HugoDécrypte (vertical short-form retention)
 */
export const BROADCAST_WRITING_CORE_RULES = `Règles éditoriales, humaines et de réalisation (écrire pour l'oreille & format vertical) :
- Attaque immédiate (3 secondes) : zéro salutation, zéro contexte mou. Commence in media res par un fait concret, une tension ou un chiffre fort (accroche ≤ 12 à 14 mots).
- Écrire pour l'oreille (AFP / franceinfo) : phrases courtes de 15 à 20 mots maximum, une seule idée par phrase, structure directe Sujet + Verbe + Complément, voix active, présent d'immédiateté. Zéro cascade de subordonnées, zéro double négation, zéro jargon administratif (« il convient de noter », « en effet », « par ailleurs », « dans un contexte où »).
- Angle humain sans rien inventer : relie chaque statistique abstraite à son impact concret sur le quotidien UNIQUEMENT si les faits du ledger le permettent (foyers, salariés, factures, logement, transports, emploi, santé…). Interdiction absolue d'inventer un témoin, une citation ou une anecdote fictive.
- Rythme et ruptures visuelles (pattern interrupts) : alterne le visualType entre deux séquences consécutives (ne répète jamais le même support visuel deux fois d'affilée). Vise des plans courts et denses (idéalement 2 à 4 s de montage visuel par coupe, 25 à 40 mots max par beat).
- Chute sèche (anti-climax outro) : interdiction des formules de fin de JT (« en conclusion », « merci d'avoir regardé », « à bientôt », « affaire à suivre »). Termine net sur une conséquence directe, une échéance ou un retour à l'ancre d'ouverture.`;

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
    aiSlopCatalog: [...SHARED_FRENCH_AI_SLOP_CATALOG],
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
    aiSlopCatalog: [...SHARED_FRENCH_AI_SLOP_CATALOG],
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
    bannedOutros: ["l'avenir nous dira", "affaire à suivre"],
    aiSlopCatalog: [
      ...SHARED_FRENCH_AI_SLOP_CATALOG,
      {
        pattern: /\bonde de choc économique\b/gi,
        replacement: "impact économique",
        reason: "Dramatisation excessive non mesurée",
      },
      {
        pattern: /\bflambée historique\b/gi,
        replacement: "forte hausse",
        reason: "Qualificatif à réserver aux records datés et sourcés",
      },
    ],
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
    bannedOutros: ["restez connectés"],
    aiSlopCatalog: [
      ...SHARED_FRENCH_AI_SLOP_CATALOG,
      {
        pattern: /\bchoc total\b/gi,
        replacement: "événement majeur",
        reason: "Vocabulaire émotionnel incompatible avec le factuel",
      },
    ],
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
    aiSlopCatalog: [
      ...SHARED_FRENCH_AI_SLOP_CATALOG,
      {
        pattern: /\bplongeons dans\b/gi,
        replacement: "Examinons",
        reason: "Tic d'écriture traduit de l'anglais ('let's dive in')",
      },
    ],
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
    aiSlopCatalog: [
      ...SHARED_FRENCH_AI_SLOP_CATALOG,
      {
        pattern: /\bplongeons dans\b/gi,
        replacement: "Regardons",
        reason: "Tic d'écriture traduit de l'anglais ('let's dive in')",
      },
      {
        pattern: /\bvoici pourquoi c['’]est énorme\b/gi,
        replacement: "Voici l'enjeu concret",
        reason: "Formule putaclic incompatible avec un média factuel",
      },
    ],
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

