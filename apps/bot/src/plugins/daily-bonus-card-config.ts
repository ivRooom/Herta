/**
 * Config contract for the themed login-bonus result card (Phase 2).
 *
 * This mirrors the existing result-card config pattern used by
 * daily-result-card-config.ts (fetch a published config, validate its shape,
 * fail closed to null) but is a separate purpose and a separate cache: the
 * quiz result card and the bonus card never share candidates, revisions or
 * feature flags.
 *
 * The real fetcher is createHertaDailyBonusCardConfigProvider below: it talks
 * to the Phase 3 ivrm-web endpoints (POST /v2/participation/herta/
 * bonus-card-config and .../bonus-card-media) through dailyServiceFetch, the
 * same HMAC-signed client the wallet and the result-card config use, so the
 * caller's guildId / discordUserId travel only in the POST body and the
 * signature headers — never in a URL, a file name or a log line. Candidates
 * are addressed only by their opaque config ids.
 */

import { dailyServiceFetch } from './daily-bonus-wallet.js';

export type DailyBonusCardThemeId = 'herta' | 'cyrene';

export const DAILY_BONUS_CARD_THEMES: readonly DailyBonusCardThemeId[] = ['herta', 'cyrene'];

export interface DailyBonusCardCandidateConfig {
  /** Opaque, stable candidate id from the published config. */
  id: string;
  theme: DailyBonusCardThemeId;
  /** Built-in renderer design id (see daily-bonus-card.ts). Must belong to `theme`. */
  designId: string;
  enabled: boolean;
  published: boolean;
  /** Optional opaque media id for a transparent character layer. Never a URL. */
  characterMediaId?: string | null;
  /**
   * Optional opaque media id of the design's background image. The current
   * renderer paints its background from the built-in theme artwork and has
   * no background-buffer input, so this id is carried for the media contract
   * (and a future renderer) only; it is not fetched on the reply path.
   */
  backgroundMediaId?: string | null;
  /** Media metadata from the config, used to validate media responses. */
  characterMimeType?: string | null;
  characterByteSize?: number | null;
  backgroundMimeType?: string | null;
  backgroundByteSize?: number | null;
  /** Focal point of the character layer, 0..1 (0 = left/top edge, 1 = right/bottom edge). */
  focalX?: number;
  focalY?: number;
}

export interface DailyBonusCardConfig {
  /** Published config revision. Part of the selection seed: a new revision may re-draw. */
  revision: string;
  resultCardEnabled: boolean;
  /** Fixed mode: pin this candidate id for every member (ops / preview use). */
  fixedCandidateId?: string | null;
  candidates: DailyBonusCardCandidateConfig[];
}

/**
 * Provider interface the reply path depends on. Implementations fetch the
 * published config and (optionally) character media by opaque id. Any failure
 * must surface as a throw or a null so the caller can fall back; a provider
 * must never fabricate a config.
 */
export interface DailyBonusCardConfigProvider {
  fetchConfig(): Promise<DailyBonusCardConfig | null>;
  fetchCharacterImage(candidate: DailyBonusCardCandidateConfig): Promise<Buffer | null>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asTheme = (value: unknown): DailyBonusCardThemeId | null =>
  value === 'herta' || value === 'cyrene' ? value : null;

const asUnitInterval = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : undefined;

function parseCandidate(raw: unknown): DailyBonusCardCandidateConfig | null {
  if (!isRecord(raw)) return null;
  const theme = asTheme(raw.theme);
  if (typeof raw.id !== 'string' || raw.id.length === 0) return null;
  if (typeof raw.designId !== 'string' || raw.designId.length === 0) return null;
  if (!theme) return null;
  return {
    id: raw.id,
    theme,
    designId: raw.designId,
    // Fail closed: anything not explicitly true is treated as off.
    enabled: raw.enabled === true,
    published: raw.published === true,
    characterMediaId: typeof raw.characterMediaId === 'string' ? raw.characterMediaId : null,
    focalX: asUnitInterval(raw.focalX),
    focalY: asUnitInterval(raw.focalY),
  };
}

interface BonusCardMediaMeta {
  mediaId: string;
  mimeType: string;
  byteSize: number;
}

const MAX_BONUS_CARD_MEDIA_BYTES = 10_485_760;

function parseMediaMeta(raw: unknown): BonusCardMediaMeta | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.mediaId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(raw.mediaId)) return null;
  if (typeof raw.mimeType !== 'string' || !raw.mimeType.startsWith('image/')) return null;
  if (
    !Number.isSafeInteger(raw.byteSize) ||
    (raw.byteSize as number) <= 0 ||
    (raw.byteSize as number) > MAX_BONUS_CARD_MEDIA_BYTES
  )
    return null;
  return {
    mediaId: raw.mediaId,
    mimeType: raw.mimeType,
    byteSize: raw.byteSize as number,
  };
}

/**
 * Map one Phase 3 design entry onto a candidate. The API only returns
 * designs that are enabled in the published revision and whose assets are
 * deliverable, so enabled/published are true by construction. The renderer
 * design id is the published designId: resolveDailyBonusCardDesign falls
 * back to the theme's built-in design for ids it does not know, so an
 * Admin-registered design still renders with its own theme, character and
 * focal point. The layout's character position (percent, 0..100) becomes
 * the character layer focal point (0..1).
 */
function parsePhase3Design(raw: unknown): DailyBonusCardCandidateConfig | null {
  if (!isRecord(raw)) return null;
  const theme = asTheme(raw.theme);
  if (typeof raw.designId !== 'string' || raw.designId.length === 0) return null;
  if (!theme) return null;
  const background = parseMediaMeta(raw.background);
  if (!background) return null;
  const character =
    raw.character === null || raw.character === undefined ? null : parseMediaMeta(raw.character);
  if (raw.character !== null && raw.character !== undefined && !character) return null;
  const layout = isRecord(raw.layout) ? raw.layout : {};
  const focal = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.min(1, Math.max(0, value / 100))
      : undefined;
  return {
    id: raw.designId,
    theme,
    designId: raw.designId,
    enabled: true,
    published: true,
    characterMediaId: character?.mediaId ?? null,
    backgroundMediaId: background.mediaId,
    characterMimeType: character?.mimeType ?? null,
    characterByteSize: character?.byteSize ?? null,
    backgroundMimeType: background.mimeType,
    backgroundByteSize: background.byteSize,
    focalX: focal(layout.characterX),
    focalY: focal(layout.characterY),
  };
}

/**
 * Map the Phase 3 Bot-facing config (buildHertaBonusCardConfig in ivrm-web)
 * onto the Phase 2 config shape:
 * - revision (number) is stringified so the selection seed stays stable.
 * - mode 'standard' yields no candidates: the reply path then keeps the
 *   standard built-in card, exactly as the API's fallback prescribes.
 * - mode 'fixed' maps fixedDesignId onto fixedCandidateId (candidate ids are
 *   the designIds), mode 'random' leaves it null for the hashed selection.
 * - designs outside the published theme list are dropped when the list is
 *   non-empty (the API already filters, this is defence in depth).
 */
function parsePhase3BonusCardConfig(raw: Record<string, unknown>): DailyBonusCardConfig | null {
  if (raw.contractVersion !== undefined && raw.contractVersion !== 1) return null;
  if (!Number.isSafeInteger(raw.revision) || (raw.revision as number) < 0) return null;
  if (raw.mode !== 'standard' && raw.mode !== 'fixed' && raw.mode !== 'random') return null;
  if (!Array.isArray(raw.designs)) return null;
  const revision = String(raw.revision);
  if (raw.mode === 'standard') {
    return { revision, resultCardEnabled: true, fixedCandidateId: null, candidates: [] };
  }
  const themes = Array.isArray(raw.themes)
    ? raw.themes.filter((t): t is DailyBonusCardThemeId => asTheme(t) !== null)
    : [];
  const candidates = raw.designs
    .map(parsePhase3Design)
    .filter((c): c is DailyBonusCardCandidateConfig => c !== null)
    .filter((c) => themes.length === 0 || themes.includes(c.theme));
  return {
    revision,
    resultCardEnabled: true,
    fixedCandidateId:
      raw.mode === 'fixed' && typeof raw.fixedDesignId === 'string' ? raw.fixedDesignId : null,
    candidates,
  };
}

/**
 * Validate an unknown payload into a DailyBonusCardConfig.
 *
 * Accepted shapes:
 * - current: { revision, resultCardEnabled, fixedCandidateId?, candidates: [...] }
 * - Phase 3 API: { contractVersion, purpose: 'login_bonus', revision: number,
 *   mode, themes, fixedDesignId, designs: [...] } (see parsePhase3BonusCardConfig)
 * - old API shape (pre-revision): { designs: [{ key, theme, design, active }] }
 *   mapped onto candidates with revision 'legacy-0' so selections stay stable
 *   for receipts issued while the old shape was live.
 *
 * Anything else returns null (caller falls back to the standard card).
 */
export function parseDailyBonusCardConfig(raw: unknown): DailyBonusCardConfig | null {
  if (!isRecord(raw)) return null;

  if (Array.isArray(raw.candidates)) {
    if (typeof raw.revision !== 'string' || raw.revision.length === 0) return null;
    const candidates = raw.candidates
      .map(parseCandidate)
      .filter((c): c is DailyBonusCardCandidateConfig => c !== null);
    return {
      revision: raw.revision,
      resultCardEnabled: raw.resultCardEnabled === true,
      fixedCandidateId: typeof raw.fixedCandidateId === 'string' ? raw.fixedCandidateId : null,
      candidates,
    };
  }

  // Phase 3 API shape: purpose-tagged, numeric revision, designs carry
  // deliverable media metadata instead of candidate flags.
  if (raw.purpose === 'login_bonus' && Array.isArray(raw.designs)) {
    return parsePhase3BonusCardConfig(raw);
  }

  // Old API shape: no revision, designs keyed by `key`, gated by `active`.
  if (Array.isArray(raw.designs)) {
    const candidates: DailyBonusCardCandidateConfig[] = [];
    for (const entry of raw.designs) {
      if (!isRecord(entry)) continue;
      const theme = asTheme(entry.theme);
      if (typeof entry.key !== 'string' || entry.key.length === 0) continue;
      if (typeof entry.design !== 'string' || entry.design.length === 0) continue;
      if (!theme) continue;
      candidates.push({
        id: entry.key,
        theme,
        designId: entry.design,
        enabled: entry.active === true,
        published: entry.active === true,
        characterMediaId: null,
      });
    }
    return {
      revision: 'legacy-0',
      resultCardEnabled: raw.enabled === true,
      fixedCandidateId: null,
      candidates,
    };
  }

  return null;
}

/**
 * Build a provider from injected fetchers, following the daily-result-card
 * config pattern (fetch -> parse -> null on any failure). Phase 3 supplies
 * the real fetchers; tests supply fakes. A corrupt or unreachable config
 * endpoint therefore degrades to "no themed card", never to a fabricated one.
 */
export function createDailyBonusCardConfigProvider(deps: {
  fetchConfigJson: () => Promise<unknown>;
  fetchMedia?: (mediaId: string) => Promise<Buffer | null>;
}): DailyBonusCardConfigProvider {
  return {
    async fetchConfig() {
      try {
        return parseDailyBonusCardConfig(await deps.fetchConfigJson());
      } catch {
        return null;
      }
    },
    async fetchCharacterImage(candidate) {
      if (!candidate.characterMediaId || !deps.fetchMedia) return null;
      try {
        return await deps.fetchMedia(candidate.characterMediaId);
      } catch {
        return null;
      }
    },
  };
}

/* ------------------------------------------------------------------ */
/* Real provider: Phase 3 ivrm-web endpoints via dailyServiceFetch     */
/* ------------------------------------------------------------------ */

const BONUS_CARD_CONFIG_PATH = '/v2/participation/herta/bonus-card-config';
const BONUS_CARD_MEDIA_PATH = '/v2/participation/herta/bonus-card-media';
export const DAILY_BONUS_CARD_CONFIG_TTL_MS = 60_000;

export type DailyBonusCardServiceFetch = (
  guildId: string,
  userId: string,
  path: string,
  extra?: Record<string, unknown>,
) => Promise<Response | null>;

/**
 * Provider backed by the Phase 3 Bot-facing endpoints, following the
 * daily-result-card-config.ts pattern:
 * - Config is cached per provider instance for DAILY_BONUS_CARD_CONFIG_TTL_MS;
 *   after expiry the cached numeric revision is sent as knownRevision and an
 *   { unchanged: true } reply simply refreshes the cache timestamp.
 * - Media bytes are cached per mediaId and invalidated when the config
 *   revision changes; responses are validated against the config metadata
 *   (Content-Type / Content-Length) and the private no-store cache headers,
 *   and read with the same byte cap as the result-card media path.
 * - Every failure (unconfigured client, HTTP error — including a 404 from an
 *   older API without these routes — malformed payload) returns null so the
 *   caller falls back to the standard card / legacy presentation.
 *
 * guildId / userId are only ever sent inside the signed POST body built by
 * dailyServiceFetch; they never appear in a URL, a file name or a log line.
 */
export function createHertaDailyBonusCardConfigProvider(deps: {
  guildId: string;
  userId: string;
  /** Injectable for tests; defaults to the signed wallet service client. */
  serviceFetch?: DailyBonusCardServiceFetch;
  now?: () => number;
}): DailyBonusCardConfigProvider {
  const serviceFetch = deps.serviceFetch ?? dailyServiceFetch;
  const now = deps.now ?? Date.now;
  let cached: { config: DailyBonusCardConfig; revision: number; fetchedAt: number } | null = null;
  const mediaCache = new Map<string, Buffer>();

  async function fetchMediaBytes(
    mediaId: string,
    mimeType: string | null,
    byteSize: number | null,
  ): Promise<Buffer | null> {
    const hit = mediaCache.get(mediaId);
    if (hit) return hit;
    let response: Response | null;
    try {
      response = await serviceFetch(deps.guildId, deps.userId, BONUS_CARD_MEDIA_PATH, { mediaId });
    } catch {
      return null;
    }
    if (
      !response?.ok ||
      (mimeType !== null && response.headers.get('Content-Type') !== mimeType) ||
      (byteSize !== null && Number(response.headers.get('Content-Length')) !== byteSize) ||
      !response.headers.get('Cache-Control')?.includes('private') ||
      !response.headers.get('Cache-Control')?.includes('no-store') ||
      !response.body
    ) {
      return null;
    }
    try {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        total += part.value.length;
        if (total > MAX_BONUS_CARD_MEDIA_BYTES) {
          await reader.cancel();
          return null;
        }
        chunks.push(part.value);
      }
      if (byteSize !== null && total !== byteSize) return null;
      const buffer = Buffer.concat(chunks);
      mediaCache.set(mediaId, buffer);
      return buffer;
    } catch {
      return null;
    }
  }

  return {
    async fetchConfig() {
      if (cached && now() - cached.fetchedAt < DAILY_BONUS_CARD_CONFIG_TTL_MS) {
        return cached.config;
      }
      let response: Response | null;
      try {
        response = await serviceFetch(
          deps.guildId,
          deps.userId,
          BONUS_CARD_CONFIG_PATH,
          cached ? { knownRevision: cached.revision } : {},
        );
      } catch {
        return null;
      }
      if (!response?.ok) return null;
      let value: unknown;
      try {
        value = await response.json();
      } catch {
        return null;
      }
      if (!isRecord(value)) return null;
      if (value.unchanged === true) {
        if (!cached || value.revision !== cached.revision) return null;
        cached = { ...cached, fetchedAt: now() };
        return cached.config;
      }
      const config = parseDailyBonusCardConfig(value);
      if (!config) return null;
      const revision = Number.isSafeInteger(value.revision)
        ? (value.revision as number)
        : Number.parseInt(config.revision, 10);
      if (!Number.isSafeInteger(revision)) return null;
      if (!cached || cached.revision !== revision) {
        // Media bytes are only valid for the revision that listed them.
        mediaCache.clear();
      }
      cached = { config, revision, fetchedAt: now() };
      return config;
    },
    async fetchCharacterImage(candidate) {
      if (!candidate.characterMediaId) return null;
      return fetchMediaBytes(
        candidate.characterMediaId,
        candidate.characterMimeType ?? null,
        candidate.characterByteSize ?? null,
      );
    },
  };
}

/**
 * Process-wide shared providers, one per (guildId, userId) pair.
 *
 * A provider created per reply starts with an empty config cache and an
 * empty media cache, so the 60-second TTL and the knownRevision shortcut
 * would never actually be reused and every claim click would refetch the
 * config and the character media. Production callers therefore go through
 * this getter so the caches live across replies. Isolation is preserved:
 * the cache key includes both ids, each provider only ever talks to the
 * service as its own (guildId, userId) pair, and creating a provider
 * performs no I/O — fetches still happen only when the reply path's
 * env/Studio gates are open and it asks for the config. The map is bounded
 * (least-recently-used entries are evicted); an evicted provider is simply
 * recreated on the next reply, which only loses the cache, never data.
 */
const sharedProviders = new Map<string, DailyBonusCardConfigProvider>();
const MAX_SHARED_PROVIDERS = 256;

export function getHertaDailyBonusCardConfigProvider(deps: {
  guildId: string;
  userId: string;
}): DailyBonusCardConfigProvider {
  const key = `${deps.guildId}:${deps.userId}`;
  const existing = sharedProviders.get(key);
  if (existing) {
    // Refresh LRU order so active members are not evicted first.
    sharedProviders.delete(key);
    sharedProviders.set(key, existing);
    return existing;
  }
  const provider = createHertaDailyBonusCardConfigProvider(deps);
  sharedProviders.set(key, provider);
  if (sharedProviders.size > MAX_SHARED_PROVIDERS) {
    const oldest = sharedProviders.keys().next().value;
    if (oldest !== undefined) sharedProviders.delete(oldest);
  }
  return provider;
}
