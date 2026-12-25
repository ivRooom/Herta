/**
 * Config contract for the themed login-bonus result card (Phase 2).
 *
 * This mirrors the existing result-card config pattern used by
 * daily-result-card-config.ts (fetch a published config, validate its shape,
 * fail closed to null) but is a separate purpose and a separate cache: the
 * quiz result card and the bonus card never share candidates, revisions or
 * feature flags.
 *
 * Phase 3 wires a real fetcher (Studio / ivrm-web API) into
 * DailyBonusCardConfigProvider. Until then the reply path only ever receives
 * a provider from its caller; with no provider it keeps the legacy behaviour.
 *
 * Nothing in this module may carry a member id, a receipt id or any other
 * identifier into a URL, a file name or a log line. Candidates are addressed
 * only by their opaque config ids.
 */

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

/**
 * Validate an unknown payload into a DailyBonusCardConfig.
 *
 * Accepted shapes:
 * - current: { revision, resultCardEnabled, fixedCandidateId?, candidates: [...] }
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
