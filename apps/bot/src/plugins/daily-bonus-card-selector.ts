import { createHash } from 'node:crypto';
import {
  DAILY_BONUS_CARD_THEMES,
  type DailyBonusCardCandidateConfig,
  type DailyBonusCardThemeId,
} from './daily-bonus-card-config.js';

/**
 * Deterministic theme/design selector for the login-bonus result card.
 *
 * Modeled on daily-quiz-result-asset-selector.ts (stable, receipt-bound
 * selection over a published candidate pool) but a separate module with its
 * own purpose: the quiz selector picks one asset for a quiz outcome, this
 * selector picks a *theme first, then a design within the theme* for a
 * login-bonus receipt. The two never share pools or caches.
 *
 * Stability contract:
 * - The seed is exactly (memberKey, claimDateJst, config revision). The same
 *   triple always yields the same candidate: first view, re-display, retry
 *   and bot restart all agree, because the hash is SHA-256 based and the
 *   candidate order is a stable sort by id.
 * - The seed never contains the current time, the balance, a click/interaction
 *   id or the alreadyClaimed flag, so a re-display of an already-claimed
 *   receipt keeps the design chosen at first claim; only the state text
 *   changes.
 * - memberKey is an internal selection input only. It is hashed immediately
 *   and must never be written to a URL, an image, an attachment name or a log.
 *
 * Fairness contract:
 * - Appearance only. Selection never touches amounts, rank, probability,
 *   grading or streaks.
 * - Theme is chosen uniformly among the themes that have at least one
 *   eligible candidate, THEN a design is chosen uniformly within that theme.
 *   A 3-design Herta pool against a 1-design Cyrene pool therefore still
 *   yields 50/50 themes. Background and character always come from the same
 *   candidate, so themes are never mixed.
 */

export interface DailyBonusCardSelectionInput {
  /** Internal member key (e.g. the wallet member id). Hashed, never displayed. */
  memberKey: string;
  /** Receipt date, JST, 'YYYY-MM-DD' (receipt.claimDateJst). */
  claimDateJst: string;
  /** Published config revision the selection is made against. */
  revision: string;
  /** Fixed mode: pin this candidate id when it is eligible. */
  fixedCandidateId?: string | null;
}

export interface DailyBonusCardSelection {
  candidate: DailyBonusCardCandidateConfig;
  theme: DailyBonusCardThemeId;
  designId: string;
}

/** Eligible = published AND enabled. Everything else is invisible to selection. */
export function eligibleDailyBonusCardCandidates(
  candidates: readonly DailyBonusCardCandidateConfig[],
): DailyBonusCardCandidateConfig[] {
  return candidates
    .filter((c) => c.published && c.enabled)
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * The selection seed. Exported for tests and diagnostics; it is a hash input,
 * not a display value, and contains no reversible identifier beyond what the
 * caller already holds internally.
 */
export function buildDailyBonusCardSelectionSeed(input: DailyBonusCardSelectionInput): string {
  return `daily-bonus-card:v1:${input.revision}:${input.claimDateJst}:${input.memberKey}`;
}

function hashToIndex(seed: string, step: string, count: number): number {
  const digest = createHash('sha256').update(`${seed}:${step}`).digest();
  return digest.readUInt32BE(0) % count;
}

export function selectDailyBonusCardDesign(
  candidates: readonly DailyBonusCardCandidateConfig[],
  input: DailyBonusCardSelectionInput,
): DailyBonusCardSelection | null {
  const eligible = eligibleDailyBonusCardCandidates(candidates);
  if (eligible.length === 0) return null;

  // Fixed mode: a pinned candidate wins over hashing, but only while eligible.
  if (input.fixedCandidateId) {
    const fixed = eligible.find((c) => c.id === input.fixedCandidateId);
    if (fixed) return { candidate: fixed, theme: fixed.theme, designId: fixed.designId };
  }

  // A single candidate is used as-is (no hashing, no theme step).
  if (eligible.length === 1) {
    const only = eligible[0]!;
    return { candidate: only, theme: only.theme, designId: only.designId };
  }

  const seed = buildDailyBonusCardSelectionSeed(input);

  // Step 1 (separate hash): choose the theme uniformly among themes that
  // actually have candidates. Themes with no candidates are excluded.
  const themes = DAILY_BONUS_CARD_THEMES.filter((theme) =>
    eligible.some((c) => c.theme === theme),
  );
  const theme = themes[hashToIndex(seed, 'theme', themes.length)]!;

  // Step 2 (separate hash): choose the design uniformly within the theme.
  const within = eligible.filter((c) => c.theme === theme);
  const candidate = within[hashToIndex(seed, `design:${theme}`, within.length)]!;

  return { candidate, theme, designId: candidate.designId };
}
