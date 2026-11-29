/**
 * Game icon resolution for the community game stats read
 * API (v8, #1095). A unified game's representative
 * application id maps to that Discord application's icon
 * on the CDN:
 *
 *   https://cdn.discordapp.com/app-icons/<applicationId>/<iconHash>.png
 *
 * The icon hash comes from Discord's public application
 * RPC lookup (`GET /api/v10/applications/<id>/rpc`, no
 * auth — the same endpoint that exposes the app's name
 * and bot avatar). Resolution happens here, on the
 * supply side, so consumers never talk to Discord
 * themselves.
 *
 * Fail-soft by design: an id-less game, an app without
 * an icon, a failed or slow lookup — everything degrades
 * to `iconUrl: null` and the read that carries it never
 * fails over an icon. Results are cached per process:
 * a successful resolution is kept for a day, a failure
 * for five minutes (so a Discord outage neither hammers
 * the API nor sticks forever), and concurrent lookups of
 * the same id share one in-flight request.
 */
export const COMMUNITY_GAME_ICON_TIMEOUT_MS = 1500;
export const COMMUNITY_GAME_ICON_SUCCESS_TTL_MS = 24 * 60 * 60 * 1000;
export const COMMUNITY_GAME_ICON_FAILURE_TTL_MS = 5 * 60 * 1000;

/** Returns the application's icon hash, or null. */
export type CommunityGameIconFetcher = (applicationId: string) => Promise<string | null>;

const iconHashPattern = /^[A-Za-z0-9_]{8,128}$/;

/**
 * Builds the CDN icon URL for one application. The id
 * must be a snowflake and the hash a plausible Discord
 * icon hash; anything else yields null rather than a
 * fabricated URL.
 */
export function communityGameIconUrl(
  applicationId: string | null,
  iconHash: string | null,
): string | null {
  if (applicationId === null || !/^\d{17,20}$/.test(applicationId)) return null;
  if (iconHash === null || !iconHashPattern.test(iconHash)) return null;
  return `https://cdn.discordapp.com/app-icons/${applicationId}/${iconHash}.png`;
}

async function fetchCommunityGameIconHash(applicationId: string): Promise<string | null> {
  const response = await fetch(`https://discord.com/api/v10/applications/${applicationId}/rpc`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(COMMUNITY_GAME_ICON_TIMEOUT_MS),
  });
  if (!response.ok) return null;
  const body: unknown = await response.json();
  if (typeof body !== 'object' || body === null) return null;
  const icon = (body as { icon?: unknown }).icon;
  return typeof icon === 'string' && iconHashPattern.test(icon) ? icon : null;
}

export interface CommunityGameIconResolver {
  resolveIconUrl: (applicationId: string | null) => Promise<string | null>;
  attachIcons: <T extends { applicationId: string | null }>(
    items: readonly T[],
  ) => Promise<Array<T & { iconUrl: string | null }>>;
}

/**
 * Creates a resolver with its own cache. The fetcher is
 * injectable so tests never touch the real Discord API;
 * production uses the shared default resolver below.
 */
export function createCommunityGameIconResolver(
  fetcher: CommunityGameIconFetcher = fetchCommunityGameIconHash,
  now: () => number = Date.now,
): CommunityGameIconResolver {
  const cache = new Map<string, { url: string | null; expiresAt: number }>();
  const inFlight = new Map<string, Promise<string | null>>();
  const resolveIconUrl = (applicationId: string | null): Promise<string | null> => {
    if (applicationId === null || !/^\d{17,20}$/.test(applicationId)) return Promise.resolve(null);
    const cached = cache.get(applicationId);
    if (cached && cached.expiresAt > now()) return Promise.resolve(cached.url);
    const pending = inFlight.get(applicationId);
    if (pending) return pending;
    const request = (async () => {
      let url: string | null;
      try {
        url = communityGameIconUrl(applicationId, await fetcher(applicationId));
      } catch {
        url = null;
      }
      cache.set(applicationId, {
        url,
        expiresAt:
          now() +
          (url !== null ? COMMUNITY_GAME_ICON_SUCCESS_TTL_MS : COMMUNITY_GAME_ICON_FAILURE_TTL_MS),
      });
      inFlight.delete(applicationId);
      return url;
    })();
    inFlight.set(applicationId, request);
    return request;
  };
  const attachIcons = async <T extends { applicationId: string | null }>(
    items: readonly T[],
  ): Promise<Array<T & { iconUrl: string | null }>> => {
    const urls = new Map<string, string | null>();
    await Promise.all(
      [...new Set(items.map((item) => item.applicationId).filter((id) => id !== null))].map(
        async (applicationId) => {
          urls.set(applicationId, await resolveIconUrl(applicationId));
        },
      ),
    );
    return items.map((item) => ({
      ...item,
      iconUrl: item.applicationId === null ? null : (urls.get(item.applicationId) ?? null),
    }));
  };
  return { resolveIconUrl, attachIcons };
}

const defaultResolver = createCommunityGameIconResolver();

/** Resolves one game's icon URL through the shared cache. */
export function resolveCommunityGameIconUrl(applicationId: string | null): Promise<string | null> {
  return defaultResolver.resolveIconUrl(applicationId);
}

/**
 * Attaches `iconUrl` to every game identity in the list
 * (the v8 wire shape), resolving each distinct
 * application id once. Order and all other fields are
 * preserved.
 */
export function attachCommunityGameIcons<T extends { applicationId: string | null }>(
  items: readonly T[],
): Promise<Array<T & { iconUrl: string | null }>> {
  return defaultResolver.attachIcons(items);
}
