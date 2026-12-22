import type {
  ImageType,
  MediaProviderId,
  NewsCategory,
  PersistedExtractedFact,
  Tab,
} from "@/types";

export interface Cycle5DatasetScenario {
  scenarioId: string;
  category: NewsCategory;
  categoryLabelFr: string;
  format: "short" | "long";
  aspectTargets: Array<"9:16" | "16:9">;
  provenanceCompleteness: "complete" | "incomplete";
  isSyntheticTestDataset: true;
  storyInput: {
    title: string;
    publisher: string;
    author: string;
    pubdate: string;
    sourceUrl: string;
    importedAt: string;
    content: string;
    facts: PersistedExtractedFact[];
  };
  sampleMedia: {
    licensedPrimary: ImageType;
    replacementCandidate: ImageType;
    incompleteProvenanceCandidate: ImageType;
  };
  trickyNarrationText: string;
}

function makeFixtureImage(params: {
  id: string;
  url: string;
  sourceUrl?: string;
  provider?: MediaProviderId;
  source?: string;
  author?: string;
  license?: string;
  licenseUrl?: string;
  byline?: string;
  retrievedAt?: string;
  editorialUseAllowed?: boolean;
  licenseValidated?: boolean;
  width?: number;
  height?: number;
  mediaCategory?: ImageType["mediaCategory"];
}): ImageType {
  const width = params.width || 1200;
  const height = params.height || 800;
  return {
    type: "image",
    url: params.url,
    imageAsset: {
      id: params.id,
      url: params.url,
      width,
      height,
      size: { width, height },
    },
    ...(params.sourceUrl ? { sourceUrl: params.sourceUrl } : {}),
    ...(params.provider ? { provider: params.provider } : {}),
    ...(params.source ? { source: params.source } : {}),
    ...(params.author ? { author: params.author } : {}),
    ...(params.license !== undefined ? { license: params.license } : {}),
    ...(params.licenseUrl ? { licenseUrl: params.licenseUrl } : {}),
    ...(params.byline ? { byline: params.byline } : {}),
    ...(params.retrievedAt ? { retrievedAt: params.retrievedAt } : {}),
    ...(typeof params.editorialUseAllowed === "boolean"
      ? { editorialUseAllowed: params.editorialUseAllowed }
      : {}),
    ...(typeof params.licenseValidated === "boolean"
      ? { licenseValidated: params.licenseValidated }
      : {}),
    ...(params.mediaCategory ? { mediaCategory: params.mediaCategory } : {}),
  };
}

/**
 * Reusable synthetic French editorial production quality test dataset (Cycle 5).
 * Clearly marked synthetic (`*.example.invalid`) — never real published facts.
 */
export const CYCLE5_PRODUCTION_DATASET: Cycle5DatasetScenario[] = [
  {
    scenarioId: "c5-politics-assemblee",
    category: "france",
    categoryLabelFr: "Politique",
    format: "long",
    aspectTargets: ["9:16", "16:9"],
    provenanceCompleteness: "complete",
    isSyntheticTestDataset: true,
    storyInput: {
      title: "Budget institutionnel : examen de l'art. 49.3 à l'Assemblée nationale",
      publisher: "Journal Officiel Synthétique",
      author: "Rédaction Parlementaire Test",
      pubdate: "2026-01-15T09:30:00Z",
      sourceUrl: "https://test-editorial.example.invalid/france/budget-art-49-3-janv-2026",
      importedAt: "2026-01-15T10:05:00.000Z",
      content:
        "À l'Assemblée nationale, le gouvernement engage sa responsabilité sur le volet financier dès le 15 janv. 2026 conformément à l'art. 49.3 de la Constitution. M. Jean-Baptiste Lecomte-Vasseur, rapporteur synthétique de la commission, indique que la dotation de la Caisse nationale d'assurance vieillesse progresse de 3,4 % pour atteindre 12,8 milliards d'euros. Selon l'observatoire parlementaire, 412 députés participent aux travaux avant le vote solennel prévu le 22 janv. 2026.",
      facts: [
        {
          id: "c5-pol-f1",
          fact: "Le gouvernement engage sa responsabilité dès le 15 janv. 2026 au titre de l'art. 49.3 à l'Assemblée nationale.",
          who: "Assemblée nationale",
          where: "Paris",
          when: "15 janv. 2026",
          date: "2026-01-15",
          sourceId: "src-primary",
          sourceTitle: "Journal Officiel Synthétique",
          sourceTier: "official",
          epistemicStatus: "confirmed_fact",
        },
        {
          id: "c5-pol-f2",
          fact: "La dotation de la Caisse nationale d'assurance vieillesse augmente de 3,4 % pour atteindre 12,8 milliards d'euros.",
          who: "Caisse nationale d'assurance vieillesse",
          where: "France",
          number: "12,8 milliards d'euros",
          numbers: ["3,4 %", "12,8 milliards d'euros"],
          sourceId: "src-primary",
          sourceTitle: "Journal Officiel Synthétique",
          sourceTier: "official",
          epistemicStatus: "official_explanation",
        },
        {
          id: "c5-pol-f3",
          fact: "Des analystes estiment que le calendrier parlementaire réduit la marge de négociation avant le 22 janv. 2026.",
          who: "Observatoire parlementaire",
          date: "22 janv. 2026",
          sourceId: "src-primary",
          sourceTitle: "Journal Officiel Synthétique",
          sourceTier: "press",
          epistemicStatus: "expert_interpretation",
        },
      ],
    },
    sampleMedia: {
      licensedPrimary: makeFixtureImage({
        id: "c5-pol-prim",
        url: "/assets/entities/assemblee_nationale.svg",
        sourceUrl: "https://commons.wikimedia.org/wiki/Palais_Bourbon",
        provider: "wikimedia",
        source: "Wikimedia Commons",
        author: "Archives parlementaires",
        license: "CC0 1.0",
        licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
        byline: "Wikimedia Commons • Archives parlementaires • CC0 1.0",
        retrievedAt: "2026-01-15T10:05:10.000Z",
        editorialUseAllowed: true,
        licenseValidated: true,
        mediaCategory: "documentary_archival",
      }),
      replacementCandidate: makeFixtureImage({
        id: "c5-pol-repl",
        url: "/assets/entities/palais_elysee.svg",
        sourceUrl: "https://commons.wikimedia.org/wiki/Palais_de_l%27%C3%89lys%C3%A9e",
        provider: "wikimedia",
        source: "Wikimedia Commons",
        author: "Archives institutionnelles françaises",
        license: "Public Domain",
        licenseUrl: "https://creativecommons.org/publicdomain/mark/1.0/",
        byline: "Wikimedia Commons • Archives institutionnelles françaises • Public Domain",
        retrievedAt: "2026-01-15T10:06:00.000Z",
        editorialUseAllowed: true,
        licenseValidated: true,
        mediaCategory: "documentary_archival",
      }),
      incompleteProvenanceCandidate: makeFixtureImage({
        id: "c5-pol-inc",
        url: "https://test-media.example.invalid/uploads/assemblee-sans-licence.jpg",
        provider: "openverse",
        source: "Openverse",
        author: "Créateur non indiqué",
        license: "Unknown",
        editorialUseAllowed: false,
      }),
    },
    trickyNarrationText:
      "La procédure de l'art. 49.3 s'applique dès le 15 janv. 2026 à l'Assemblée nationale. M. Jean-Baptiste Lecomte-Vasseur confirme une hausse de 3,4 %, soit 12,8 milliards d'euros.",
  },
  {
    scenarioId: "c5-economy-bce",
    category: "economie",
    categoryLabelFr: "Économie",
    format: "long",
    aspectTargets: ["9:16", "16:9"],
    provenanceCompleteness: "complete",
    isSyntheticTestDataset: true,
    storyInput: {
      title: "Zone euro : la BCE stabilise ses taux à 2,75 % au T1 2026",
      publisher: "Bulletin Économique Synthétique",
      author: "Service Macroéconomie Test",
      pubdate: "2026-02-04T14:00:00Z",
      sourceUrl: "https://test-editorial.example.invalid/economie/bce-taux-t1-2026",
      importedAt: "2026-02-04T14:20:00.000Z",
      content:
        "Réunie à Francfort le 4 févr. 2026, la Banque centrale européenne maintient son taux directeur à 2,75 % pour le premier trimestre 2026. L'inflation harmonisée s'établit à 2,1 % contre 2,6 % en déc. 2025, tandis que l'encours de crédit aux PME françaises progresse de 4,8 milliards d'euros.",
      facts: [
        {
          id: "c5-eco-f1",
          fact: "La BCE maintient son taux directeur à 2,75 % le 4 févr. 2026 à Francfort.",
          who: "Banque centrale européenne",
          where: "Francfort",
          when: "4 févr. 2026",
          number: "2,75 %",
          numbers: ["2,75 %"],
          sourceId: "src-primary",
          sourceTitle: "Bulletin Économique Synthétique",
          sourceTier: "official",
          epistemicStatus: "confirmed_fact",
        },
        {
          id: "c5-eco-f2",
          fact: "L'inflation recule à 2,1 % en T1 2026 et l'encours de crédit aux PME atteint 4,8 milliards d'euros.",
          who: "INSEE",
          where: "France",
          when: "T1 2026",
          numbers: ["2,1 %", "4,8 milliards d'euros"],
          sourceId: "src-primary",
          sourceTitle: "Bulletin Économique Synthétique",
          sourceTier: "official",
          epistemicStatus: "confirmed_fact",
        },
      ],
    },
    sampleMedia: {
      licensedPrimary: makeFixtureImage({
        id: "c5-eco-prim",
        url: "/assets/entities/bce_francfort.svg",
        sourceUrl: "https://commons.wikimedia.org/wiki/European_Central_Bank",
        provider: "wikimedia",
        source: "Wikimedia Commons",
        author: "Archives BCE Francfort",
        license: "CC BY-SA 4.0",
        licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
        byline: "Wikimedia Commons • Archives BCE Francfort • CC BY-SA 4.0",
        retrievedAt: "2026-02-04T14:21:00.000Z",
        editorialUseAllowed: true,
        licenseValidated: true,
        mediaCategory: "documentary_archival",
      }),
      replacementCandidate: makeFixtureImage({
        id: "c5-eco-repl",
        url: "/assets/entities/parlement_europeen.svg",
        sourceUrl: "https://commons.wikimedia.org/wiki/European_Parliament",
        provider: "wikimedia",
        source: "Wikimedia Commons",
        author: "Parlement européen",
        license: "CC BY 4.0",
        licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
        byline: "Wikimedia Commons • Parlement européen • CC BY 4.0",
        retrievedAt: "2026-02-04T14:25:00.000Z",
        editorialUseAllowed: true,
        licenseValidated: true,
        mediaCategory: "documentary_archival",
      }),
      incompleteProvenanceCandidate: makeFixtureImage({
        id: "c5-eco-inc",
        url: "https://test-media.example.invalid/bce-non-commercial.jpg",
        sourceUrl: "https://openverse.org/image/c5-eco-nc",
        provider: "openverse",
        source: "Openverse",
        author: "Photographe Test",
        license: "CC BY-NC 4.0",
        retrievedAt: "2026-02-04T14:22:00.000Z",
        editorialUseAllowed: false,
        width: 1280,
        height: 720,
      }),
    },
    trickyNarrationText:
      "La BCE [Bé-Cé-Euh] maintient son taux à 2,75 % dès le 4 févr. 2026, après 2,6 % en déc. 2025.",
  },
  {
    scenarioId: "c5-international-onu",
    category: "international",
    categoryLabelFr: "International",
    format: "short",
    aspectTargets: ["9:16", "16:9"],
    provenanceCompleteness: "complete",
    isSyntheticTestDataset: true,
    storyInput: {
      title: "Climat et financements : session extraordinaire entre l'ONU et Washington",
      publisher: "Dépêche Diplomatique Test",
      author: "Bureau International Test",
      pubdate: "2026-03-11T16:00:00Z",
      sourceUrl: "https://test-editorial.example.invalid/international/onu-washington-2026",
      importedAt: "2026-03-11T16:12:00.000Z",
      content:
        "Au siège des Nations unies à New York, M. António Guterres appelle les États membres à débloquer 18 milliards d'euros pour l'adaptation côtière avant oct. 2026. Des échanges bilatéraux ont lieu parallèlement avec la Maison-Blanche aux U.S.A. afin de sécuriser 60 % des engagements multilatéraux.",
      facts: [
        {
          id: "c5-int-f1",
          fact: "L'ONU demande 18 milliards d'euros pour l'adaptation côtière avant oct. 2026.",
          who: "ONU",
          where: "New York",
          when: "oct. 2026",
          number: "18 milliards d'euros",
          numbers: ["18 milliards d'euros"],
          sourceId: "src-primary",
          sourceTitle: "Dépêche Diplomatique Test",
          sourceTier: "official",
          epistemicStatus: "confirmed_fact",
        },
        {
          id: "c5-int-f2",
          fact: "Les U.S.A. examinent un mécanisme couvrant 60 % des contributions multilatérales.",
          who: "Maison-Blanche",
          where: "Washington",
          number: "60 %",
          numbers: ["60 %"],
          sourceId: "src-primary",
          sourceTitle: "Dépêche Diplomatique Test",
          sourceTier: "press",
          epistemicStatus: "official_explanation",
        },
      ],
    },
    sampleMedia: {
      licensedPrimary: makeFixtureImage({
        id: "c5-int-prim",
        url: "/assets/entities/onu_new_york.svg",
        sourceUrl: "https://commons.wikimedia.org/wiki/United_Nations_Headquarters",
        provider: "wikimedia",
        source: "Wikimedia Commons",
        author: "UN Archives",
        license: "Public Domain",
        licenseUrl: "https://creativecommons.org/publicdomain/mark/1.0/",
        byline: "Wikimedia Commons • UN Archives • Public Domain",
        retrievedAt: "2026-03-11T16:12:30.000Z",
        editorialUseAllowed: true,
        licenseValidated: true,
        mediaCategory: "documentary_archival",
      }),
      replacementCandidate: makeFixtureImage({
        id: "c5-int-repl",
        url: "/assets/entities/maison_blanche.svg",
        sourceUrl: "https://commons.wikimedia.org/wiki/White_House",
        provider: "wikimedia",
        source: "Wikimedia Commons",
        author: "White House Photo Office",
        license: "Public Domain",
        licenseUrl: "https://creativecommons.org/publicdomain/mark/1.0/",
        byline: "Wikimedia Commons • White House Photo Office • Public Domain",
        retrievedAt: "2026-03-11T16:13:00.000Z",
        editorialUseAllowed: true,
        licenseValidated: true,
        mediaCategory: "documentary_archival",
      }),
      incompleteProvenanceCandidate: makeFixtureImage({
        id: "c5-int-inc",
        url: "https://test-media.example.invalid/diplomatie-inconnu.png",
        provider: "openverse",
        source: "Openverse",
        author: "Auteur absent",
        license: "",
        editorialUseAllowed: false,
      }),
    },
    trickyNarrationText:
      "M. António Guterres [An-to-nio Gou-tè-rech] réunit les États à l'ONU et échange avec les U.S.A. avant oct. 2026.",
  },
  {
    scenarioId: "c5-tech-ia-strasbourg",
    category: "technologie",
    categoryLabelFr: "Tech",
    format: "long",
    aspectTargets: ["9:16", "16:9"],
    provenanceCompleteness: "incomplete",
    isSyntheticTestDataset: true,
    storyInput: {
      title: "Gouvernance de l'IA : audits obligatoires de la CNIL au Parlement européen",
      publisher: "Revue Numérique Synthétique",
      author: "Pôle Tech Test",
      pubdate: "2026-04-09T08:00:00Z",
      sourceUrl: "https://test-editorial.example.invalid/tech/cnil-ia-strasbourg-2026",
      importedAt: "2026-04-09T08:15:00.000Z",
      content:
        "À Strasbourg, le Parlement européen valide un référentiel technique appliqué par la CNIL dès sept. 2026. Les plateformes traitant plus de 45 millions d'utilisateurs devront publier un journal de traçabilité mensuel. L'agence spatiale NASA participe également à un groupe d'interopérabilité ouverte sur les métadonnées satellitaires.",
      facts: [
        {
          id: "c5-tech-f1",
          fact: "Le Parlement européen adopte un référentiel appliqué par la CNIL dès sept. 2026.",
          who: "Parlement européen",
          where: "Strasbourg",
          when: "sept. 2026",
          sourceId: "src-primary",
          sourceTitle: "Revue Numérique Synthétique",
          sourceTier: "official",
          epistemicStatus: "confirmed_fact",
        },
        {
          id: "c5-tech-f2",
          fact: "Les services dépassant 45 millions d'utilisateurs publient un journal de traçabilité mensuel.",
          who: "CNIL",
          number: "45 millions",
          numbers: ["45 millions"],
          sourceId: "src-primary",
          sourceTitle: "Revue Numérique Synthétique",
          sourceTier: "official",
          epistemicStatus: "confirmed_fact",
        },
      ],
    },
    sampleMedia: {
      licensedPrimary: makeFixtureImage({
        id: "c5-tech-prim",
        url: "/assets/entities/nasa_centre_spatial.svg",
        sourceUrl: "https://images.nasa.gov/",
        provider: "nasa",
        source: "NASA",
        author: "NASA",
        license: "Public Domain",
        licenseUrl: "https://www.nasa.gov/multimedia/guidelines/index.html",
        byline: "NASA • Public Domain",
        retrievedAt: "2026-04-09T08:16:00.000Z",
        editorialUseAllowed: true,
        licenseValidated: true,
        mediaCategory: "documentary_archival",
      }),
      replacementCandidate: makeFixtureImage({
        id: "c5-tech-repl",
        url: "/assets/entities/parlement_europeen.svg",
        sourceUrl: "https://commons.wikimedia.org/wiki/European_Parliament",
        provider: "wikimedia",
        source: "Wikimedia Commons",
        author: "Parlement européen",
        license: "CC BY 4.0",
        licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
        byline: "Wikimedia Commons • Parlement européen • CC BY 4.0",
        retrievedAt: "2026-04-09T08:17:00.000Z",
        editorialUseAllowed: true,
        licenseValidated: true,
        mediaCategory: "documentary_archival",
      }),
      incompleteProvenanceCandidate: makeFixtureImage({
        id: "c5-tech-inc",
        url: "https://test-media.example.invalid/datacenter-missing-license.jpg",
        sourceUrl: "https://openverse.org/image/c5-tech-missing",
        provider: "openverse",
        source: "Openverse",
        author: "Créateur non indiqué",
        license: "Unknown",
        editorialUseAllowed: false,
        width: 1600,
        height: 900,
      }),
    },
    trickyNarrationText:
      "La CNIL [Knil] et l'IA Act [I-A Act] encadrent 45 millions d'utilisateurs dès sept. 2026 à Strasbourg.",
  },
  {
    scenarioId: "c5-society-transports",
    category: "societe",
    categoryLabelFr: "Société",
    format: "short",
    aspectTargets: ["9:16", "16:9"],
    provenanceCompleteness: "incomplete",
    isSyntheticTestDataset: true,
    storyInput: {
      title: "Transports régionaux : tarification unifiée dans trois métropoles",
      publisher: "Observatoire Mobilités Test",
      author: "Rédaction Société Test",
      pubdate: "2026-05-02T07:00:00Z",
      sourceUrl: "",
      importedAt: "",
      content:
        "À Paris, Lyon et Marseille, un passe régional à 49 euros par mois remplace six abonnements distincts à compter du 1er juill. 2026. Plus de 820 000 usagers quotidiens sont concernés par cette simplification tarifaire selon les autorités organisatrices.",
      facts: [
        {
          id: "c5-soc-f1",
          fact: "Un passe mensuel à 49 euros couvre trois métropoles dès le 1er juill. 2026.",
          who: "Autorités de mobilité",
          where: "Paris",
          when: "1er juill. 2026",
          number: "49 euros",
          numbers: ["49 euros", "820 000"],
          sourceId: "src-primary",
          sourceTitle: "Observatoire Mobilités Test",
          sourceTier: "press",
          epistemicStatus: "confirmed_fact",
        },
      ],
    },
    sampleMedia: {
      licensedPrimary: makeFixtureImage({
        id: "c5-soc-prim",
        url: "/assets/entities/tour_eiffel.svg",
        sourceUrl: "https://commons.wikimedia.org/wiki/Tour_Eiffel",
        provider: "wikimedia",
        source: "Wikimedia Commons",
        author: "Archives Paris",
        license: "Public Domain",
        licenseUrl: "https://creativecommons.org/publicdomain/mark/1.0/",
        byline: "Wikimedia Commons • Archives Paris • Public Domain",
        retrievedAt: "2026-05-02T07:05:00.000Z",
        editorialUseAllowed: true,
        licenseValidated: true,
        mediaCategory: "documentary_archival",
      }),
      replacementCandidate: makeFixtureImage({
        id: "c5-soc-repl",
        url: "/assets/entities/assemblee_nationale.svg",
        sourceUrl: "https://commons.wikimedia.org/wiki/Palais_Bourbon",
        provider: "wikimedia",
        source: "Wikimedia Commons",
        author: "Archives parlementaires",
        license: "CC0 1.0",
        licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
        byline: "Wikimedia Commons • Archives parlementaires • CC0 1.0",
        retrievedAt: "2026-05-02T07:06:00.000Z",
        editorialUseAllowed: true,
        licenseValidated: true,
        mediaCategory: "documentary_archival",
      }),
      incompleteProvenanceCandidate: makeFixtureImage({
        id: "c5-soc-inc",
        url: "https://test-media.example.invalid/tramway-restricted.jpg",
        provider: "europeana",
        source: "Europeana",
        author: "Inconnu",
        license: "In Copyright",
        editorialUseAllowed: false,
      }),
    },
    trickyNarrationText:
      "Le tarif unique de 49 euros concerne 820 000 usagers dès le 1er juill. 2026 en Île-de-France.",
  },
  {
    scenarioId: "c5-environment-reseau",
    category: "europe",
    categoryLabelFr: "Environnement",
    format: "long",
    aspectTargets: ["9:16", "16:9"],
    provenanceCompleteness: "complete",
    isSyntheticTestDataset: true,
    storyInput: {
      title: "Interconnexions électriques : 6,5 GW supplémentaires raccordés en Europe",
      publisher: "Agence Énergie Climat Test",
      author: "Cellule Climat Test",
      pubdate: "2026-06-18T11:00:00Z",
      sourceUrl: "https://test-editorial.example.invalid/europe/interconnexions-reseau-2026",
      importedAt: "2026-06-18T11:10:00.000Z",
      content:
        "Le gestionnaire européen du réseau raccorde 6,5 GW de capacité transfrontalière entre nov. 2026 et déc. 2026, permettant de réduire de 18,2 % les pertes d'écrêtement renouvelable. L'investissement s'élève à 3,1 milliards d'euros cofinancés par le mécanisme européen pour l'interconnexion.",
      facts: [
        {
          id: "c5-env-f1",
          fact: "Le réseau européen ajoute 6,5 GW d'interconnexions entre nov. 2026 et déc. 2026.",
          who: "Gestionnaire européen du réseau",
          where: "Europe",
          when: "nov. 2026",
          numbers: ["6,5 GW", "18,2 %", "3,1 milliards d'euros"],
          sourceId: "src-primary",
          sourceTitle: "Agence Énergie Climat Test",
          sourceTier: "official",
          epistemicStatus: "confirmed_fact",
        },
      ],
    },
    sampleMedia: {
      licensedPrimary: makeFixtureImage({
        id: "c5-env-prim",
        url: "/assets/entities/parlement_europeen.svg",
        sourceUrl: "https://commons.wikimedia.org/wiki/European_Parliament",
        provider: "wikimedia",
        source: "Wikimedia Commons",
        author: "Parlement européen",
        license: "CC BY 4.0",
        licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
        byline: "Wikimedia Commons • Parlement européen • CC BY 4.0",
        retrievedAt: "2026-06-18T11:11:00.000Z",
        editorialUseAllowed: true,
        licenseValidated: true,
        mediaCategory: "documentary_archival",
      }),
      replacementCandidate: makeFixtureImage({
        id: "c5-env-repl",
        url: "/assets/entities/palais_elysee.svg",
        sourceUrl: "https://commons.wikimedia.org/wiki/Palais_de_l%27%C3%89lys%C3%A9e",
        provider: "wikimedia",
        source: "Wikimedia Commons",
        author: "Archives institutionnelles françaises",
        license: "Public Domain",
        licenseUrl: "https://creativecommons.org/publicdomain/mark/1.0/",
        byline: "Wikimedia Commons • Archives institutionnelles françaises • Public Domain",
        retrievedAt: "2026-06-18T11:12:00.000Z",
        editorialUseAllowed: true,
        licenseValidated: true,
        mediaCategory: "documentary_archival",
      }),
      incompleteProvenanceCandidate: makeFixtureImage({
        id: "c5-env-inc",
        url: "https://test-media.example.invalid/eoliennes-sans-droits.jpg",
        provider: "openverse",
        source: "Openverse",
        author: "Créateur non indiqué",
        license: "All Rights Reserved",
        editorialUseAllowed: false,
      }),
    },
    trickyNarrationText:
      "Entre nov. 2026 et déc. 2026, 6,5 GW réduisent de 18,2 % les pertes pour 3,1 milliards d'euros.",
  },
];

export function buildSyntheticTabFromScenario(
  scenario: Cycle5DatasetScenario,
  overrides: { useIncompleteMedia?: boolean; extraUnverifiedSegmentText?: string } = {}
): Tab {
  const { storyInput, sampleMedia } = scenario;
  const media = overrides.useIncompleteMedia
    ? sampleMedia.incompleteProvenanceCandidate
    : sampleMedia.licensedPrimary;

  const segments: Tab["manuscript"]["segments"] = [
    {
      id: `${scenario.scenarioId}-seg-1`,
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      text: storyInput.facts[0]?.fact || storyInput.content,
      texts: [
        {
          type: "text",
          line_id: 1,
          text: storyInput.facts[0]?.fact || storyInput.content,
          start: 0,
          end: 6,
          displayText: storyInput.facts[0]?.fact || storyInput.content,
        },
      ],
      mainMedia: media,
      images: [media],
      licenseValidated: !overrides.useIncompleteMedia,
      category: scenario.category,
      slotType: "QUOI",
      narrativeRole: "WHAT_HAPPENED",
      sourceFactIds: storyInput.facts[0]?.id ? [storyInput.facts[0].id] : [],
      sourceIds: ["src-primary"],
      start: 0,
      end: 6,
    },
  ];

  for (let i = 1; i < storyInput.facts.length; i++) {
    const fExtra = storyInput.facts[i];
    const isInterp = fExtra.epistemicStatus === "expert_interpretation";
    const startSec = i * 6;
    const endSec = (i + 1) * 6;
    segments.push({
      id: `${scenario.scenarioId}-seg-${i + 1}`,
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "pan-right",
      text: fExtra.fact,
      texts: [
        {
          type: "text",
          line_id: i + 1,
          text: fExtra.fact,
          start: startSec,
          end: endSec,
          displayText: fExtra.fact,
        },
      ],
      mainMedia: sampleMedia.replacementCandidate,
      images: [sampleMedia.replacementCandidate],
      licenseValidated: true,
      category: scenario.category,
      slotType: "POURQUOI",
      narrativeRole: isInterp ? "CONTEXT" : "WHY_HOW",
      sourceFactIds: fExtra.id ? [fExtra.id] : [],
      sourceIds: ["src-primary"],
      start: startSec,
      end: endSec,
    });
  }

  if (overrides.extraUnverifiedSegmentText) {
    segments.push({
      id: `${scenario.scenarioId}-seg-unverified`,
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "none",
      text: overrides.extraUnverifiedSegmentText,
      texts: [
        {
          type: "text",
          line_id: segments.length + 1,
          text: overrides.extraUnverifiedSegmentText,
          start: 12,
          end: 17,
          displayText: overrides.extraUnverifiedSegmentText,
        },
      ],
      mainMedia: sampleMedia.replacementCandidate,
      images: [sampleMedia.replacementCandidate],
      licenseValidated: true,
      category: scenario.category,
      slotType: "POURQUOI",
      narrativeRole: "CONCRETE_IMPACT",
      sourceFactIds: [],
      sourceIds: [],
      start: 12,
      end: 17,
    });
  }

  return {
    storyId: scenario.scenarioId,
    projectId: scenario.scenarioId,
    articleUrl: storyInput.sourceUrl,
    category: scenario.category,
    sources: storyInput.sourceUrl
      ? [{ name: storyInput.publisher, url: storyInput.sourceUrl }]
      : [],
    originalArticle: {
      title: storyInput.title,
      publisher: storyInput.publisher,
      author: storyInput.author,
      pubdate: storyInput.pubdate,
      url: storyInput.sourceUrl,
      content: storyInput.content,
      importedAt: storyInput.importedAt,
      fetcherId: "custom-text",
      extractionMethod: "manual",
    },
    sourceMetadata: {
      facts: storyInput.facts,
      extractedAt: storyInput.importedAt,
      sourceTitle: storyInput.title,
      ...(storyInput.sourceUrl ? { sourceUrl: storyInput.sourceUrl } : {}),
    },
    manuscript: {
      meta: {
        title: storyInput.title,
        pubdate: storyInput.pubdate,
        byline: storyInput.author,
        articleUrl: storyInput.sourceUrl,
        uniqueId: scenario.scenarioId,
        durationOption: scenario.format === "short" ? "court" : "long",
        sources: storyInput.sourceUrl
          ? [{ name: storyInput.publisher, url: storyInput.sourceUrl }]
          : [],
      },
      segments,
      media: segments.map((s) => s.mainMedia!).filter(Boolean),
    },
  };
}
