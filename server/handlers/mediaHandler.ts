import type { IncomingMessage, ServerResponse } from 'node:http';
import { URL } from 'node:url';
import { loadEnvFiles } from '../env.ts';

export type MediaProviderId = 'pixabay' | 'unsplash' | 'europeana' | 'openverse' | 'wikimedia';

export interface MediaAsset {
  provider: MediaProviderId;
  mediaId: string;
  url: string;
  localPath?: string;
  license: string;
  attribution: string;
  sourceUrl: string;
  mediaType: 'image' | 'video';
  editorialUseAllowed: boolean;
}

export interface NormalizedMediaItem extends MediaAsset {
  id: string | number;
  type: 'image' | 'video';
  thumbnail: string;
  author: string;
  authorUrl?: string;
  width?: number;
  height?: number;
  duration?: number;
  licenseUrl: string;
  source: string;
  title?: string;
  description?: string;
  downloadLocation?: string;
}

export type OpenverseMediaItem = NormalizedMediaItem;

export interface MediaProviderStatus {
  openverse: boolean;
  wikimedia: boolean;
  pixabay: boolean;
  unsplash: boolean;
  europeana: boolean;
}

const PROVIDER_CACHE_TTL_MS = 15 * 60 * 1000;
const providerSearchCache = new Map<
  string,
  {
    items: NormalizedMediaItem[];
    timestamp: number;
  }
>();

let openverseQueue: Promise<void> = Promise.resolve();
let lastOpenverseRequestAt = 0;

function sanitizeMediaError(raw: string, secrets: Array<string | undefined>): string {
  let clean = raw;
  for (const secret of secrets) {
    if (!secret) continue;
    clean = clean.split(secret).join('[REDACTED]');
    clean = clean.split(encodeURIComponent(secret)).join('[REDACTED]');
  }
  return clean.replace(/([?&](?:key|wskey|access_key|client_id)=)[^&\s]+/gi, '$1[REDACTED]');
}

export function resolveMediaProviderKeys() {
  loadEnvFiles();
  return {
    pixabay: process.env.PIXABAY_API_KEY?.trim() || undefined,
    unsplash: process.env.UNSPLASH_ACCESS_KEY?.trim() || undefined,
    europeana: process.env.EUROPEANA_API_KEY?.trim() || undefined,
  };
}

export function getMediaProvidersStatus(): MediaProviderStatus {
  const keys = resolveMediaProviderKeys();
  return {
    openverse: true,
    wikimedia: true,
    pixabay: Boolean(keys.pixabay),
    unsplash: Boolean(keys.unsplash),
    europeana: Boolean(keys.europeana),
  };
}

export function resetMediaProviderCachesForTesting(): void {
  providerSearchCache.clear();
  lastOpenverseRequestAt = 0;
}

function getCachedProviderResults(cacheKey: string): NormalizedMediaItem[] | null {
  const entry = providerSearchCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > PROVIDER_CACHE_TTL_MS) {
    providerSearchCache.delete(cacheKey);
    return null;
  }
  return entry.items;
}

function setCachedProviderResults(cacheKey: string, items: NormalizedMediaItem[]): void {
  providerSearchCache.set(cacheKey, { items, timestamp: Date.now() });
}

function fetchOpenverseQueued(url: string): Promise<Response> {
  const request = openverseQueue.then(async () => {
    for (let attempt = 0; attempt <= 2; attempt++) {
      const delay = Math.max(0, 1000 - (Date.now() - lastOpenverseRequestAt));
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      lastOpenverseRequestAt = Date.now();

      const response = await fetch(url, {
        headers: {
          'User-Agent': 'AINewsStudio/1.0 (contact@example.com)',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(15000),
      });
      if (response.status !== 429 || attempt === 2) return response;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error('Échec inattendu de la requête Openverse.');
  });
  openverseQueue = request.then(() => undefined, () => undefined);
  return request;
}

function cleanHtml(htmlStr: string): string {
  if (!htmlStr) return '';
  return htmlStr
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
    .replace(/<[^>]*>?/gm, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;|&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function classifyEuropeanaRights(rawRights?: string | null): {
  license: string;
  licenseUrl: string;
  editorialUseAllowed: boolean;
} {
  const uri = (rawRights || '').trim();
  const lower = uri.toLowerCase();

  if (!uri) {
    return {
      license: 'Non spécifiée',
      licenseUrl: 'https://www.europeana.eu/en/rights',
      editorialUseAllowed: false,
    };
  }
  if (lower.includes('publicdomain/zero')) {
    return {
      license: 'CC0 1.0',
      licenseUrl: uri,
      editorialUseAllowed: true,
    };
  }
  if (lower.includes('publicdomain/mark')) {
    return {
      license: 'Public Domain Mark 1.0',
      licenseUrl: uri,
      editorialUseAllowed: true,
    };
  }
  if (lower.includes('/licenses/by-sa/')) {
    return {
      license: 'CC-BY-SA',
      licenseUrl: uri,
      editorialUseAllowed: true,
    };
  }
  if (lower.includes('/licenses/by-nc')) {
    return {
      license: lower.includes('by-nc-nd')
        ? 'CC-BY-NC-ND'
        : lower.includes('by-nc-sa')
          ? 'CC-BY-NC-SA'
          : 'CC-BY-NC',
      licenseUrl: uri,
      editorialUseAllowed: false,
    };
  }
  if (lower.includes('/licenses/by-nd')) {
    return {
      license: 'CC-BY-ND',
      licenseUrl: uri,
      editorialUseAllowed: false,
    };
  }
  if (lower.includes('/licenses/by/')) {
    return {
      license: 'CC-BY',
      licenseUrl: uri,
      editorialUseAllowed: true,
    };
  }
  if (lower.includes('/vocab/inc/') || lower.includes('in-copyright')) {
    return {
      license: 'In Copyright',
      licenseUrl: uri,
      editorialUseAllowed: false,
    };
  }
  if (lower.includes('/vocab/cne/')) {
    return {
      license: 'Copyright Not Evaluated',
      licenseUrl: uri,
      editorialUseAllowed: false,
    };
  }
  if (lower.includes('/vocab/noc-oklr/')) {
    return {
      license: 'No Copyright - Non-Commercial',
      licenseUrl: uri,
      editorialUseAllowed: false,
    };
  }
  if (lower.includes('/vocab/noc-nc/')) {
    return {
      license: 'No Copyright - Non-Commercial',
      licenseUrl: uri,
      editorialUseAllowed: false,
    };
  }
  if (lower.includes('creativecommons.org') || lower.includes('publicdomain')) {
    return {
      license: 'Creative Commons',
      licenseUrl: uri,
      editorialUseAllowed: true,
    };
  }

  return {
    license: 'Rights Reserved / Restricted',
    licenseUrl: uri,
    editorialUseAllowed: false,
  };
}

function isWikimediaEditorialAllowed(license: string): boolean {
  const normalized = license.toLowerCase();
  if (!normalized || /unknown|inconnue?|copyright|rights reserved|non-commercial|nc\b/i.test(normalized)) {
    return false;
  }
  return /^(cc|public domain|pd|pdm|gfdl|fal|mit|bsd|apache|etalab)/i.test(normalized);
}

export async function searchOpenverseServer(
  query: string,
  limit = 5
): Promise<{ ok: boolean; items: NormalizedMediaItem[]; status?: number; error?: string }> {
  const safeLimit = Math.min(20, Math.max(1, limit));
  const cacheKey = `openverse::${safeLimit}::${query.toLowerCase()}`;
  const cached = getCachedProviderResults(cacheKey);
  if (cached) {
    return { ok: true, items: cached };
  }

  const endpoint = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&license=cc0,pdm,by&license_type=commercial,modification&page_size=${safeLimit}&filter_dead=true`;
  const openverseRes = await fetchOpenverseQueued(endpoint);
  if (!openverseRes.ok) {
    return {
      ok: false,
      items: [],
      status: openverseRes.status === 429 ? 429 : 502,
      error: `Erreur API Openverse : HTTP ${openverseRes.status}`,
    };
  }

  const data = (await openverseRes.json()) as {
    results?: Array<{
      id?: string;
      url?: string;
      foreign_landing_url?: string;
      thumbnail?: string;
      creator?: string;
      creator_url?: string;
      license?: string;
      license_url?: string;
      title?: string;
      width?: number;
      height?: number;
    }>;
  };

  const items: NormalizedMediaItem[] = (data.results || [])
    .filter((item) => typeof item.url === 'string' && /^https?:\/\//i.test(item.url))
    .map((item): NormalizedMediaItem => {
      const author = item.creator?.trim() || 'Créateur non indiqué';
      const license = item.license?.trim().toUpperCase() || 'CC BY';
      const licenseUrl = item.license_url || 'https://creativecommons.org/licenses/';
      const mediaId = String(item.id || item.url!);
      const sourceUrl =
        (typeof item.foreign_landing_url === 'string' && /^https?:\/\//i.test(item.foreign_landing_url)
          ? item.foreign_landing_url
          : item.creator_url) || item.url!;

      return {
        provider: 'openverse',
        mediaId,
        id: mediaId,
        type: 'image',
        mediaType: 'image',
        url: item.url!,
        thumbnail: item.thumbnail || item.url!,
        author,
        authorUrl: item.creator_url,
        license,
        licenseUrl,
        attribution: `Photo : ${author} / ${license} / Openverse`,
        sourceUrl,
        editorialUseAllowed: true,
        width: item.width,
        height: item.height,
        title: item.title,
        source: 'Openverse',
      };
    })
    .sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0));

  setCachedProviderResults(cacheKey, items);
  return { ok: true, items };
}

export async function searchWikimediaServer(
  query: string,
  limit = 10
): Promise<{ ok: boolean; items: NormalizedMediaItem[]; status?: number; error?: string }> {
  const safeLimit = Math.min(20, Math.max(1, limit));
  const cacheKey = `wikimedia::${safeLimit}::${query.toLowerCase()}`;
  const cached = getCachedProviderResults(cacheKey);
  if (cached) {
    return { ok: true, items: cached };
  }

  const endpoint = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrnamespace=6&prop=imageinfo&iiprop=url|extmetadata|dimensions&iiurlwidth=800&gsrlimit=${safeLimit}&format=json`;
  const wikiRes = await fetch(endpoint, {
    headers: {
      'User-Agent': 'AINewsStudio/1.0 (editorial-compliance@ainewsstudio.org)',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(10000),
  });

  if (!wikiRes.ok) {
    return {
      ok: false,
      items: [],
      status: wikiRes.status >= 400 && wikiRes.status < 600 ? wikiRes.status : 502,
      error: `Erreur API Wikimedia : HTTP ${wikiRes.status}`,
    };
  }

  const data = (await wikiRes.json()) as { query?: { pages?: Record<string, any> } };
  const pages = data?.query?.pages ? Object.values(data.query.pages) : [];

  const items: NormalizedMediaItem[] = pages
    .map((page: any): NormalizedMediaItem | null => {
      const info = page.imageinfo?.[0];
      if (!info || !info.url) return null;

      const cleanUrl = info.url.split('?')[0].toLowerCase();
      const isSupported =
        cleanUrl.endsWith('.jpg') ||
        cleanUrl.endsWith('.jpeg') ||
        cleanUrl.endsWith('.png') ||
        cleanUrl.endsWith('.webp') ||
        cleanUrl.endsWith('.svg') ||
        cleanUrl.endsWith('.mp4') ||
        cleanUrl.endsWith('.webm');
      if (!isSupported) return null;

      const meta = info.extmetadata || {};
      const rawArtist = meta.Artist?.value || meta.Credit?.value || '';
      const artist = cleanHtml(rawArtist) || 'Contributeur Wikimedia Commons';
      const license =
        cleanHtml(
          meta.LicenseShortName?.value ||
            meta.License?.value ||
            meta.UsageTerms?.value ||
            'Creative Commons'
        ) || 'Creative Commons';
      const licenseUrl = meta.LicenseUrl?.value || 'https://creativecommons.org/licenses/';
      const desc = cleanHtml(
        meta.ImageDescription?.value ||
          meta.ObjectName?.value ||
          page.title?.replace(/^File:/, '') ||
          ''
      );
      const cleanTitle = cleanHtml(page.title?.replace(/^File:/, '') || 'Média Wikimedia');
      const isVideo = cleanUrl.endsWith('.mp4') || cleanUrl.endsWith('.webm');
      const mediaId = String(page.pageid || info.url);
      const sourceUrl =
        (typeof info.descriptionurl === 'string' && /^https?:\/\//i.test(info.descriptionurl)
          ? info.descriptionurl
          : info.url) || info.url;

      return {
        provider: 'wikimedia',
        mediaId,
        id: mediaId,
        title: cleanTitle,
        type: isVideo ? 'video' : 'image',
        mediaType: isVideo ? 'video' : 'image',
        url: info.url,
        thumbnail: info.thumburl || info.url,
        author: artist,
        license,
        licenseUrl,
        attribution: `${isVideo ? 'Vidéo' : 'Photo'} : ${artist} / ${license} / Wikimedia Commons`,
        sourceUrl,
        editorialUseAllowed: isWikimediaEditorialAllowed(license),
        description: desc,
        width: info.width,
        height: info.height,
        source: 'Wikimedia Commons',
      };
    })
    .filter((item): item is NormalizedMediaItem => Boolean(item));

  setCachedProviderResults(cacheKey, items);
  return { ok: true, items };
}

export async function searchPixabayServer(
  query: string,
  options: { type?: 'image' | 'video' | 'all'; limit?: number } = {}
): Promise<{
  ok: boolean;
  configured: boolean;
  items: NormalizedMediaItem[];
  status?: number;
  error?: string;
}> {
  const { pixabay: apiKey } = resolveMediaProviderKeys();
  if (!apiKey) {
    return {
      ok: false,
      configured: false,
      items: [],
      error: 'PIXABAY_API_KEY non configurée sur le serveur.',
    };
  }

  const mediaFilter = options.type || 'image';
  const safeLimit = Math.min(20, Math.max(3, options.limit || 10));
  const cacheKey = `pixabay::${mediaFilter}::${safeLimit}::${query.toLowerCase()}`;
  const cached = getCachedProviderResults(cacheKey);
  if (cached) {
    return { ok: true, configured: true, items: cached };
  }

  try {
    const collected: NormalizedMediaItem[] = [];

    if (mediaFilter === 'image' || mediaFilter === 'all') {
      const imgUrl = new URL('https://pixabay.com/api/');
      imgUrl.searchParams.set('key', apiKey);
      imgUrl.searchParams.set('q', query);
      imgUrl.searchParams.set('lang', 'fr');
      imgUrl.searchParams.set('per_page', String(safeLimit));
      imgUrl.searchParams.set('safesearch', 'true');
      imgUrl.searchParams.set('image_type', 'photo');

      const res = await fetch(imgUrl.toString(), {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(12000),
      });

      if (!res.ok) {
        return {
          ok: false,
          configured: true,
          items: [],
          status: res.status === 429 ? 429 : 502,
          error: sanitizeMediaError(`Erreur API Pixabay : HTTP ${res.status}`, [apiKey]),
        };
      }

      const data = (await res.json()) as { hits?: Array<Record<string, any>> };
      for (const hit of data.hits || []) {
        const url = hit.largeImageURL || hit.webformatURL;
        if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) continue;
        const author = (typeof hit.user === 'string' && hit.user.trim()) || 'Contributeur Pixabay';
        const mediaId = String(hit.id);
        const title =
          (typeof hit.tags === 'string' && hit.tags.trim()) || 'Photographie Pixabay';

        collected.push({
          provider: 'pixabay',
          mediaId,
          id: `pixabay-img-${mediaId}`,
          type: 'image',
          mediaType: 'image',
          url,
          thumbnail: hit.previewURL || hit.webformatURL || url,
          author,
          license: 'Pixabay Content License',
          licenseUrl: 'https://pixabay.com/service/license-summary/',
          attribution: `Photo : ${author} / Pixabay Content License / Pixabay`,
          sourceUrl:
            typeof hit.pageURL === 'string' && /^https?:\/\//i.test(hit.pageURL)
              ? hit.pageURL
              : 'https://pixabay.com/',
          editorialUseAllowed: true,
          width: typeof hit.imageWidth === 'number' ? hit.imageWidth : hit.webformatWidth,
          height: typeof hit.imageHeight === 'number' ? hit.imageHeight : hit.webformatHeight,
          title,
          description: title,
          source: 'Pixabay',
        });
      }
    }

    if (mediaFilter === 'video' || mediaFilter === 'all') {
      const vidUrl = new URL('https://pixabay.com/api/videos/');
      vidUrl.searchParams.set('key', apiKey);
      vidUrl.searchParams.set('q', query);
      vidUrl.searchParams.set('lang', 'fr');
      vidUrl.searchParams.set('per_page', String(mediaFilter === 'all' ? Math.max(3, Math.floor(safeLimit / 2)) : safeLimit));
      vidUrl.searchParams.set('safesearch', 'true');

      const res = await fetch(vidUrl.toString(), {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(12000),
      });

      if (res.ok) {
        const data = (await res.json()) as { hits?: Array<Record<string, any>> };
        for (const hit of data.hits || []) {
          const videos = hit.videos || {};
          const chosen = videos.medium || videos.small || videos.large || videos.tiny;
          const url = chosen?.url;
          if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) continue;
          const author = (typeof hit.user === 'string' && hit.user.trim()) || 'Contributeur Pixabay';
          const mediaId = String(hit.id);
          const title = (typeof hit.tags === 'string' && hit.tags.trim()) || 'Vidéo Pixabay';
          const thumbnail =
            chosen?.thumbnail ||
            (typeof hit.picture_id === 'string'
              ? `https://i.vimeocdn.com/video/${hit.picture_id}_640x360.jpg`
              : '');

          collected.push({
            provider: 'pixabay',
            mediaId,
            id: `pixabay-vid-${mediaId}`,
            type: 'video',
            mediaType: 'video',
            url,
            thumbnail: thumbnail || url,
            author,
            license: 'Pixabay Content License',
            licenseUrl: 'https://pixabay.com/service/license-summary/',
            attribution: `Vidéo : ${author} / Pixabay Content License / Pixabay`,
            sourceUrl:
              typeof hit.pageURL === 'string' && /^https?:\/\//i.test(hit.pageURL)
                ? hit.pageURL
                : 'https://pixabay.com/',
            editorialUseAllowed: true,
            width: typeof chosen?.width === 'number' ? chosen.width : undefined,
            height: typeof chosen?.height === 'number' ? chosen.height : undefined,
            duration: typeof hit.duration === 'number' ? hit.duration : undefined,
            title,
            description: title,
            source: 'Pixabay',
          });
        }
      }
    }

    setCachedProviderResults(cacheKey, collected);
    return { ok: true, configured: true, items: collected };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      items: [],
      status: 502,
      error: sanitizeMediaError(
        `Erreur API Pixabay : ${err instanceof Error ? err.message : String(err)}`,
        [apiKey]
      ),
    };
  }
}

export async function searchUnsplashServer(
  query: string,
  limit = 10
): Promise<{
  ok: boolean;
  configured: boolean;
  items: NormalizedMediaItem[];
  status?: number;
  error?: string;
}> {
  const { unsplash: accessKey } = resolveMediaProviderKeys();
  if (!accessKey) {
    return {
      ok: false,
      configured: false,
      items: [],
      error: 'UNSPLASH_ACCESS_KEY non configurée sur le serveur.',
    };
  }

  const safeLimit = Math.min(20, Math.max(1, limit));
  const cacheKey = `unsplash::${safeLimit}::${query.toLowerCase()}`;
  const cached = getCachedProviderResults(cacheKey);
  if (cached) {
    return { ok: true, configured: true, items: cached };
  }

  try {
    const endpoint = new URL('https://api.unsplash.com/search/photos');
    endpoint.searchParams.set('query', query);
    endpoint.searchParams.set('per_page', String(safeLimit));
    endpoint.searchParams.set('lang', 'fr');

    const res = await fetch(endpoint.toString(), {
      headers: {
        Authorization: `Client-ID ${accessKey}`,
        'Accept-Version': 'v1',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(12000),
    });

    if (!res.ok) {
      return {
        ok: false,
        configured: true,
        items: [],
        status: res.status === 429 ? 429 : 502,
        error: sanitizeMediaError(`Erreur API Unsplash : HTTP ${res.status}`, [accessKey]),
      };
    }

    const data = (await res.json()) as { results?: Array<Record<string, any>> };
    const items: NormalizedMediaItem[] = (data.results || [])
      .map((photo): NormalizedMediaItem | null => {
        const url = photo.urls?.regular || photo.urls?.full;
        if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null;
        const author =
          (typeof photo.user?.name === 'string' && photo.user.name.trim()) ||
          (typeof photo.user?.username === 'string' && photo.user.username.trim()) ||
          'Photographe Unsplash';
        const rawHtmlUrl =
          typeof photo.links?.html === 'string' && /^https?:\/\//i.test(photo.links.html)
            ? photo.links.html
            : 'https://unsplash.com/';
        const sourceUrlObj = new URL(rawHtmlUrl);
        sourceUrlObj.searchParams.set('utm_source', 'ai_news_studio');
        sourceUrlObj.searchParams.set('utm_medium', 'referral');

        const downloadLocation =
          typeof photo.links?.download_location === 'string' &&
          photo.links.download_location.startsWith('https://api.unsplash.com/')
            ? photo.links.download_location
            : undefined;
        const title =
          (typeof photo.description === 'string' && photo.description.trim()) ||
          (typeof photo.alt_description === 'string' && photo.alt_description.trim()) ||
          `Photo Unsplash (${photo.id})`;

        return {
          provider: 'unsplash',
          mediaId: String(photo.id),
          id: `unsplash-${photo.id}`,
          type: 'image',
          mediaType: 'image',
          url,
          thumbnail: photo.urls?.small || photo.urls?.thumb || url,
          author,
          authorUrl: photo.user?.links?.html,
          license: 'Unsplash License',
          licenseUrl: 'https://unsplash.com/license',
          attribution: `Photo : ${author} / Unsplash`,
          sourceUrl: sourceUrlObj.toString(),
          editorialUseAllowed: true,
          width: typeof photo.width === 'number' ? photo.width : undefined,
          height: typeof photo.height === 'number' ? photo.height : undefined,
          title,
          description: title,
          source: 'Unsplash',
          ...(downloadLocation ? { downloadLocation } : {}),
        };
      })
      .filter((item): item is NormalizedMediaItem => Boolean(item));

    setCachedProviderResults(cacheKey, items);
    return { ok: true, configured: true, items };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      items: [],
      status: 502,
      error: sanitizeMediaError(
        `Erreur API Unsplash : ${err instanceof Error ? err.message : String(err)}`,
        [accessKey]
      ),
    };
  }
}

export async function searchEuropeanaServer(
  query: string,
  options: { limit?: number; reusability?: 'open' | 'all' } = {}
): Promise<{
  ok: boolean;
  configured: boolean;
  items: NormalizedMediaItem[];
  status?: number;
  error?: string;
}> {
  const { europeana: apiKey } = resolveMediaProviderKeys();
  if (!apiKey) {
    return {
      ok: false,
      configured: false,
      items: [],
      error: 'EUROPEANA_API_KEY non configurée sur le serveur.',
    };
  }

  const safeLimit = Math.min(20, Math.max(1, options.limit || 10));
  const reusability = options.reusability || 'open';
  const cacheKey = `europeana::${reusability}::${safeLimit}::${query.toLowerCase()}`;
  const cached = getCachedProviderResults(cacheKey);
  if (cached) {
    return { ok: true, configured: true, items: cached };
  }

  try {
    const endpoint = new URL('https://api.europeana.eu/record/v2/search.json');
    endpoint.searchParams.set('wskey', apiKey);
    endpoint.searchParams.set('query', query);
    endpoint.searchParams.set('rows', String(safeLimit));
    endpoint.searchParams.set('media', 'true');
    if (reusability === 'open') {
      endpoint.searchParams.set('reusability', 'open');
    }

    const res = await fetch(endpoint.toString(), {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    });

    if (!res.ok) {
      return {
        ok: false,
        configured: true,
        items: [],
        status: res.status === 429 ? 429 : 502,
        error: sanitizeMediaError(`Erreur API Europeana : HTTP ${res.status}`, [apiKey]),
      };
    }

    const data = (await res.json()) as { items?: Array<Record<string, any>> };
    const items: NormalizedMediaItem[] = (data.items || [])
      .map((item): NormalizedMediaItem | null => {
        const rawShownBy = Array.isArray(item.edmIsShownBy) ? item.edmIsShownBy[0] : item.edmIsShownBy;
        const rawPreview = Array.isArray(item.edmPreview) ? item.edmPreview[0] : item.edmPreview;
        const url =
          typeof rawShownBy === 'string' && /^https?:\/\//i.test(rawShownBy)
            ? rawShownBy
            : typeof rawPreview === 'string' && /^https?:\/\//i.test(rawPreview)
              ? rawPreview
              : '';
        if (!url) return null;

        const recordType = typeof item.type === 'string' ? item.type.toUpperCase() : 'IMAGE';
        if (recordType !== 'IMAGE' && recordType !== 'VIDEO') return null;

        const rightsUri = Array.isArray(item.rights) ? item.rights[0] : item.rights;
        const { license, licenseUrl, editorialUseAllowed } = classifyEuropeanaRights(rightsUri);
        const creator = Array.isArray(item.dcCreator)
          ? item.dcCreator[0]
          : typeof item.dcCreator === 'string'
            ? item.dcCreator
            : undefined;
        const dataProvider = Array.isArray(item.dataProvider)
          ? item.dataProvider[0]
          : typeof item.dataProvider === 'string'
            ? item.dataProvider
            : undefined;
        const author =
          (typeof creator === 'string' && creator.trim()) ||
          (typeof dataProvider === 'string' && dataProvider.trim()) ||
          'Institution Europeana';
        const rawTitle = Array.isArray(item.title) ? item.title[0] : item.title;
        const title =
          (typeof rawTitle === 'string' && rawTitle.trim()) || 'Archive culturelle Europeana';
        const mediaId = String(item.id || url);
        const sourceUrl =
          typeof item.guid === 'string' && /^https?:\/\//i.test(item.guid)
            ? item.guid
            : `https://www.europeana.eu/item${mediaId.startsWith('/') ? mediaId : `/${mediaId}`}`;
        const thumbnail =
          typeof rawPreview === 'string' && /^https?:\/\//i.test(rawPreview) ? rawPreview : url;
        const mediaType = recordType === 'VIDEO' ? 'video' : 'image';

        return {
          provider: 'europeana',
          mediaId,
          id: `europeana-${mediaId}`,
          type: mediaType,
          mediaType,
          url,
          thumbnail,
          author,
          license,
          licenseUrl,
          attribution:
            dataProvider && dataProvider !== author
              ? `Archive : ${author} (${dataProvider}) / ${license} / Europeana`
              : `Archive : ${author} / ${license} / Europeana`,
          sourceUrl,
          editorialUseAllowed,
          title,
          description: title,
          source: 'Europeana',
        };
      })
      .filter((item): item is NormalizedMediaItem => Boolean(item));

    setCachedProviderResults(cacheKey, items);
    return { ok: true, configured: true, items };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      items: [],
      status: 502,
      error: sanitizeMediaError(
        `Erreur API Europeana : ${err instanceof Error ? err.message : String(err)}`,
        [apiKey]
      ),
    };
  }
}

function readJsonBody(req: IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 64 * 1024) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

export async function handleMediaRequest(
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  if (!req.url) return false;
  const fullUrl = new URL(req.url, 'http://127.0.0.1:3000');

  if (fullUrl.pathname === '/api/media/providers') {
    if (req.method !== 'GET') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, error: 'Méthode non autorisée. Utilisez GET.' }));
      return true;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ success: true, providers: getMediaProvidersStatus() }));
    return true;
  }

  if (fullUrl.pathname === '/api/media/unsplash/download') {
    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, error: 'Méthode non autorisée. Utilisez POST.' }));
      return true;
    }
    try {
      const body = await readJsonBody(req);
      const rawLoc = typeof body?.downloadLocation === 'string' ? body.downloadLocation.trim() : '';
      let parsedLoc: URL;
      try {
        parsedLoc = new URL(rawLoc);
      } catch {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: false, error: 'downloadLocation invalide.' }));
        return true;
      }

      // Strict SSRF allowlist: only Unsplash download_location endpoints
      if (
        parsedLoc.protocol !== 'https:' ||
        parsedLoc.hostname !== 'api.unsplash.com' ||
        !parsedLoc.pathname.startsWith('/photos/')
      ) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: false, error: 'URL Unsplash non autorisée.' }));
        return true;
      }

      const { unsplash: accessKey } = resolveMediaProviderKeys();
      if (!accessKey) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: false, configured: false }));
        return true;
      }

      const dlRes = await fetch(parsedLoc.toString(), {
        headers: {
          Authorization: `Client-ID ${accessKey}`,
          'Accept-Version': 'v1',
        },
        signal: AbortSignal.timeout(8000),
      });
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: dlRes.ok, configured: true }));
    } catch {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, error: 'Requête invalide.' }));
    }
    return true;
  }

  if (fullUrl.pathname === '/api/media/openverse') {
    if (req.method !== 'GET') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, error: 'Méthode non autorisée. Utilisez GET.' }));
      return true;
    }

    const query = (fullUrl.searchParams.get('query') || '').trim();
    const limit = Math.min(20, Math.max(1, parseInt(fullUrl.searchParams.get('limit') || '5', 10)));
    if (!query) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, error: "Le paramètre 'query' est requis." }));
      return true;
    }

    try {
      const result = await searchOpenverseServer(query, limit);
      if (!result.ok) {
        res.statusCode = result.status || 502;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: false, error: result.error }));
        return true;
      }
      const item = result.items[0] || null;
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: true, query, count: result.items.length, item, items: result.items }));
    } catch (err: unknown) {
      console.error('[Openverse Proxy] Erreur de communication avec l’API :', err);
      res.statusCode = 502;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          success: false,
          error: `Erreur API Openverse : ${err instanceof Error ? err.message : String(err)}`,
        })
      );
    }
    return true;
  }

  if (fullUrl.pathname === '/api/media/wikimedia') {
    if (req.method !== 'GET') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, error: 'Méthode non autorisée. Utilisez GET.' }));
      return true;
    }

    const query = (fullUrl.searchParams.get('query') || '').trim();
    const limit = Math.min(20, Math.max(1, parseInt(fullUrl.searchParams.get('limit') || '10', 10)));
    if (!query) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, error: "Le paramètre 'query' est requis." }));
      return true;
    }

    try {
      const result = await searchWikimediaServer(query, limit);
      if (!result.ok) {
        res.statusCode = result.status || 502;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: false, error: result.error }));
        return true;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: true, query, count: result.items.length, items: result.items }));
    } catch (err: any) {
      console.error('[Wikimedia Search] Error:', err);
      res.statusCode = 502;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          success: false,
          error: `Erreur lors de la recherche Wikimedia : ${err?.message || String(err)}`,
        })
      );
    }
    return true;
  }

  if (fullUrl.pathname === '/api/media/pixabay') {
    if (req.method !== 'GET') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, error: 'Méthode non autorisée. Utilisez GET.' }));
      return true;
    }
    const query = (fullUrl.searchParams.get('query') || '').trim();
    if (!query) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, error: "Le paramètre 'query' est requis." }));
      return true;
    }
    const rawType = fullUrl.searchParams.get('type');
    const type: 'image' | 'video' | 'all' =
      rawType === 'video' || rawType === 'all' ? rawType : 'image';
    const limit = Math.min(20, Math.max(3, parseInt(fullUrl.searchParams.get('limit') || '10', 10)));

    const result = await searchPixabayServer(query, { type, limit });
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        success: result.ok,
        configured: result.configured,
        query,
        count: result.items.length,
        items: result.items,
        ...(result.error ? { error: result.error } : {}),
      })
    );
    return true;
  }

  if (fullUrl.pathname === '/api/media/unsplash') {
    if (req.method !== 'GET') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, error: 'Méthode non autorisée. Utilisez GET.' }));
      return true;
    }
    const query = (fullUrl.searchParams.get('query') || '').trim();
    if (!query) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, error: "Le paramètre 'query' est requis." }));
      return true;
    }
    const limit = Math.min(20, Math.max(1, parseInt(fullUrl.searchParams.get('limit') || '10', 10)));

    const result = await searchUnsplashServer(query, limit);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        success: result.ok,
        configured: result.configured,
        query,
        count: result.items.length,
        items: result.items,
        ...(result.error ? { error: result.error } : {}),
      })
    );
    return true;
  }

  if (fullUrl.pathname === '/api/media/europeana') {
    if (req.method !== 'GET') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, error: 'Méthode non autorisée. Utilisez GET.' }));
      return true;
    }
    const query = (fullUrl.searchParams.get('query') || '').trim();
    if (!query) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, error: "Le paramètre 'query' est requis." }));
      return true;
    }
    const limit = Math.min(20, Math.max(1, parseInt(fullUrl.searchParams.get('limit') || '10', 10)));
    const reusability = fullUrl.searchParams.get('reusability') === 'all' ? 'all' : 'open';

    const result = await searchEuropeanaServer(query, { limit, reusability });
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        success: result.ok,
        configured: result.configured,
        query,
        count: result.items.length,
        items: result.items,
        ...(result.error ? { error: result.error } : {}),
      })
    );
    return true;
  }

  if (fullUrl.pathname === '/api/media/search') {
    if (req.method !== 'GET') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, error: 'Méthode non autorisée. Utilisez GET.' }));
      return true;
    }
    const query = (fullUrl.searchParams.get('query') || '').trim();
    if (!query) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, error: "Le paramètre 'query' est requis." }));
      return true;
    }

    const rawProviders = (fullUrl.searchParams.get('providers') || '')
      .split(',')
      .map((p) => p.trim().toLowerCase())
      .filter((p): p is MediaProviderId =>
        p === 'pixabay' ||
        p === 'unsplash' ||
        p === 'europeana' ||
        p === 'openverse' ||
        p === 'wikimedia'
      );

    const requestedProviders: MediaProviderId[] =
      rawProviders.length > 0
        ? Array.from(new Set(rawProviders))
        : ['pixabay', 'unsplash', 'europeana', 'openverse', 'wikimedia'];

    const rawType = fullUrl.searchParams.get('type');
    const mediaTypeFilter: 'image' | 'video' | 'all' =
      rawType === 'image' || rawType === 'video' ? rawType : 'all';
    const limitPerProvider = Math.min(
      12,
      Math.max(3, parseInt(fullUrl.searchParams.get('limit') || '6', 10))
    );

    const status = getMediaProvidersStatus();
    const activeProviders = requestedProviders.filter((p) => status[p]);

    const providerStatus: Record<
      string,
      { configured: boolean; ok: boolean; count: number; error?: string }
    > = {};
    for (const p of requestedProviders) {
      if (!status[p]) {
        providerStatus[p] = {
          configured: false,
          ok: false,
          count: 0,
          error: 'Clé API non configurée sur le serveur.',
        };
      }
    }

    const perProviderLists: NormalizedMediaItem[][] = [];
    await Promise.all(
      activeProviders.map(async (provider) => {
        if (provider === 'pixabay') {
          const r = await searchPixabayServer(query, {
            type: mediaTypeFilter,
            limit: limitPerProvider,
          });
          providerStatus.pixabay = {
            configured: r.configured,
            ok: r.ok,
            count: r.items.length,
            ...(r.error ? { error: r.error } : {}),
          };
          if (r.items.length > 0) perProviderLists.push(r.items);
        } else if (provider === 'unsplash') {
          if (mediaTypeFilter === 'video') {
            providerStatus.unsplash = { configured: true, ok: true, count: 0 };
            return;
          }
          const r = await searchUnsplashServer(query, limitPerProvider);
          providerStatus.unsplash = {
            configured: r.configured,
            ok: r.ok,
            count: r.items.length,
            ...(r.error ? { error: r.error } : {}),
          };
          if (r.items.length > 0) perProviderLists.push(r.items);
        } else if (provider === 'europeana') {
          const r = await searchEuropeanaServer(query, { limit: limitPerProvider });
          const filtered =
            mediaTypeFilter === 'all'
              ? r.items
              : r.items.filter((it) => it.mediaType === mediaTypeFilter);
          providerStatus.europeana = {
            configured: r.configured,
            ok: r.ok,
            count: filtered.length,
            ...(r.error ? { error: r.error } : {}),
          };
          if (filtered.length > 0) perProviderLists.push(filtered);
        } else if (provider === 'openverse') {
          if (mediaTypeFilter === 'video') {
            providerStatus.openverse = { configured: true, ok: true, count: 0 };
            return;
          }
          const r = await searchOpenverseServer(query, limitPerProvider);
          providerStatus.openverse = {
            configured: true,
            ok: r.ok,
            count: r.items.length,
            ...(r.error ? { error: r.error } : {}),
          };
          if (r.items.length > 0) perProviderLists.push(r.items);
        } else if (provider === 'wikimedia') {
          const r = await searchWikimediaServer(query, limitPerProvider);
          const filtered =
            mediaTypeFilter === 'all'
              ? r.items
              : r.items.filter((it) => it.mediaType === mediaTypeFilter);
          providerStatus.wikimedia = {
            configured: true,
            ok: r.ok,
            count: filtered.length,
            ...(r.error ? { error: r.error } : {}),
          };
          if (filtered.length > 0) perProviderLists.push(filtered);
        }
      })
    );

    // Round-robin interleave across providers for visual diversity
    const interleaved: NormalizedMediaItem[] = [];
    const seenUrls = new Set<string>();
    const maxLen = perProviderLists.reduce((m, list) => Math.max(m, list.length), 0);
    for (let i = 0; i < maxLen; i++) {
      for (const list of perProviderLists) {
        const item = list[i];
        if (!item || seenUrls.has(item.url)) continue;
        seenUrls.add(item.url);
        interleaved.push(item);
      }
    }

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        success: true,
        query,
        count: interleaved.length,
        items: interleaved,
        providers: status,
        providerStatus,
      })
    );
    return true;
  }

  return false;
}
