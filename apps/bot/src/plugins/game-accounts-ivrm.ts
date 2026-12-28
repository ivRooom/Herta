import { createHmac, randomUUID } from 'node:crypto';

export const GAME_ACCOUNTS_PATH = '/v2/herta/game-accounts';
export const GAME_ACCOUNTS_PURPOSE = 'herta-game-accounts-v2';

/**
 * Score responses carry every showcased character, so the body cap is much
 * larger than the fortune profile's 4 KiB. It stays bounded: a snapshot with
 * more data than this is treated as an upstream malfunction, not parsed.
 */
const MAX_RESPONSE_BYTES = 65_536;

/**
 * Card responses carry one base64 PNG (1600x900 for a build card,
 * 1600x960 for a ranking card, roughly 1.5 MiB raw), so the cap is
 * sized for a single card plus JSON overhead. The client only ever
 * requests one card at a time; anything larger than this is treated
 * as an upstream malfunction, not parsed.
 */
const MAX_CARD_RESPONSE_BYTES = 4 * 1024 * 1024;

const REQUEST_TIMEOUT_MS = 5_000;
/**
 * Rendering a card runs sharp plus CDN asset fetches on the API side.
 *
 * #1296 H-2 timeout review (kept at 20s, deliberately): the W-1
 * production measurement (2026-12-27) showed a single cold render
 * completing in a median of ~1.2s (max ~2.8s), i.e. about 1/17 of
 * this budget, with zero 502s in 21 trials. The canary failure mode
 * was not a slow single render but the API's process-wide serial
 * render queue: ~15 queued cold renders can exceed any per-request
 * budget the bot could pick, and raising this value would only make
 * the bot wait longer on a stuck queue (and hold the Discord
 * interaction open). The fix for that mode belongs to W-1 (queue /
 * warm-up on the API side); what the bot must do is surface and log
 * the failure instead of swallowing it — see CardFailureDiagnostic.
 */
const CARD_REQUEST_TIMEOUT_MS = 20_000;

/** Why a card (image) request failed, in log-safe terms (#1296 H-2). */
export type CardFailureReason =
  'timeout' | 'http_error' | 'network_error' | 'invalid_response' | 'unexpected_status';

/**
 * Diagnostic for a failed card request. Carries only operational
 * facts (action, reason, HTTP status, API error code, duration) —
 * never URLs, response bodies, UIDs or other member values.
 */
export interface CardFailureDiagnostic {
  action: 'card' | 'ranking_card';
  reason: CardFailureReason;
  httpStatus?: number;
  /** The API's machine-readable error code (e.g. card_render_failed), when it sent one. */
  errorCode?: string;
  /** The mapped client status, for non-HTTP failures of a parsed body. */
  resultStatus?: string;
  durationMs: number;
}

export type CardFailureReporter = (diagnostic: CardFailureDiagnostic) => void;

export interface GameAccountsConfig {
  apiBaseUrl: string;
  secret: string;
  guildId: string;
}

export type GameAccountsAction =
  'link' | 'unlink' | 'list' | 'score' | 'card' | 'progress' | 'ranking' | 'ranking_card';

export interface GameAccountsRequestInput {
  action: GameAccountsAction;
  gameCode?: string;
  uid?: string;
  region?: string;
  /** Card action only: which character's build card to render. */
  characterId?: string;
  /** Ranking / ranking_card actions (#1196 R3, card #1402 S2): axis / slot / formula / page size. The card action also takes formula (#1366 S3): which score formula the PNG is rendered with. */
  axis?: string;
  slot?: string;
  formula?: string;
  /** Ranking action only: the card renders the same top entries, so it takes no limit. */
  limit?: number;
  /**
   * Score / card actions (#3385 S6): the build-score formula
   * selection — "auto" or a formula ID from the score response's
   * buildScoreFormulas catalogue. The bot never computes with
   * it; the API validates and scores.
   */
  buildFormula?: string;
  /** Card action only (#3385 S6): target mode for the PNG build-score view. */
  buildScoreMode?: string;
  /** Card action only (#3385 S6): target build ID for the PNG build-score view. */
  buildScoreBuild?: string;
}

export interface GameCardPng {
  characterId: string;
  /** Japanese character name when the Web snapshot resolved one. */
  name: string | null;
  score: number | null;
  /** Additive build-score block (#3385 S6); null when absent or malformed. */
  buildScore?: BuildScore | null;
  png: Buffer;
}

export interface LinkedGameAccount {
  gameCode: string;
  uid: string;
  region: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GameAccountListEntry extends LinkedGameAccount {
  showcaseStatus: string | null;
  showcaseFetchedAt: string | null;
}

export interface ArtifactScorePiece {
  cv: number;
  /** Effective-roll counts keyed by stat (e.g. critRate, critDmg). */
  rolls: Record<string, number>;
}

/**
 * Role-optimized score (#1366 S1), stored next to the CV score in the
 * same artifactScore object. Additive and optional: snapshots taken
 * before it existed simply have no role score.
 */
export interface ArtifactRoleScore {
  total: number;
  /** Per-piece roll values, in the same order as ArtifactScore.perPiece. */
  perPiece: number[];
  role: string;
  profile?: string;
  version: number;
}

export interface ArtifactScore {
  total: number;
  perPiece: ArtifactScorePiece[];
  version: number;
  roleScore?: ArtifactRoleScore;
}

/**
 * The additive build-score block (#3385 S2/S6): the API's
 * calculation-basis selection and per-piece contributions for
 * one character. The bot displays it verbatim — coefficients
 * and formulas are never replicated here.
 */
export interface BuildScoreContribution {
  key: string;
  value: number | null;
  coefficient: number;
  points: number;
}

export interface BuildScorePiece {
  score: number;
  contributions: BuildScoreContribution[];
}

export interface BuildScore {
  kind: string;
  selection: {
    state: string;
    formulaId: string | null;
    version: number | null;
    reason: string;
    provisional: boolean;
  };
  settingsVersion: number;
  formula: {
    id: string;
    version: number;
    labelJa: string;
    family: string;
    sourceUrl: string;
    descriptionJa: string;
  } | null;
  availableFormulaIds: string[];
  total: number | null;
  perPiece: BuildScorePiece[] | null;
  scoredPieceCount: number | null;
  historySupported: boolean;
}

export interface BuildScoreTargetSource {
  kind: string | null;
  name: string | null;
  url: string | null;
  timestamp: string | null;
  checkedOn: string | null;
}

export interface BuildScoreTargetRow {
  statId: string;
  targetBasis: string;
  unit: string;
  comparator: string;
  value: number;
  valueHigh: number | null;
  sortOrder: number;
  currentValue: number | null;
  comparison: {
    status: string;
    diff: number | null;
    diffUnit: string | null;
  };
  source: BuildScoreTargetSource;
}

/**
 * One published target profile (#3385 S5/S6), served only when
 * the game's published Admin settings carry one for the
 * character. An empty list means "no target section" — the bot
 * never invents a target.
 */
export interface BuildScoreTargetProfile {
  buildId: string;
  buildName: string;
  isDefaultBuild: boolean;
  mode: string;
  weaponConditionKind: string;
  weaponId: string;
  weaponMatch: string;
  levelRequirement: string | null;
  conditionNote: string | null;
  gameVersion: string | null;
  // Canonical weapon-condition notice owned by the API (#3491
  // S7-EXT5): e.g. the comparison wording for an explicitly
  // selected different weapon. Null when the API sent none
  // (older API deployments) — display falls back to the local
  // weaponMatch wording.
  weaponNotice: string | null;
  source: BuildScoreTargetSource;
  targets: BuildScoreTargetRow[];
}

/** One entry of the score response's build-score formula catalogue (#3385 S6). */
export interface BuildScoreFormulaCatalogueEntry {
  id: string;
  labelJa: string;
  version: number;
  family: string;
}

export interface ShowcaseCharacterScore {
  id: string;
  /** Japanese character name when the Web snapshot resolved one. */
  name: string | null;
  level: number;
  artifactScore: ArtifactScore | null;
  /** Additive build-score block (#3385 S6); null when absent or malformed. */
  buildScore?: BuildScore | null;
  /** Published target profiles (#3385 S6); empty when none are published. */
  targetProfiles?: BuildScoreTargetProfile[];
  /**
   * Whether the API can render a build card for this character
   * (#3385 S6). Absent on pre-S6 API responses; the switcher
   * falls back to the artifactScore condition then.
   */
  cardAvailable?: boolean;
}

export interface LinkShowcaseState {
  status: string;
  stale: boolean;
  fetchedAt: string | null;
}

/** One explored area of a HoYoLAB progress snapshot (Genshin only). */
export interface HoyolabExploration {
  id: number | null;
  /** Localized area name as returned by HoYoLAB. */
  name: string | null;
  /** Exploration percent, 0-100 with one decimal. */
  percent: number | null;
  /** Reputation / area level where the area carries one. */
  level: number | null;
  offerings: { name: string | null; level: number | null }[];
}

export type HoyolabEndgameKind =
  | 'spiral_abyss'
  | 'imaginarium_theater'
  | 'stygian_onslaught'
  | 'memory_of_chaos'
  | 'pure_fiction'
  | 'apocalyptic_shadow'
  | 'shiyu_defense'
  | 'deadly_assault';

export interface HoyolabEndgameEntry {
  kind: HoyolabEndgameKind;
  scheduleId: number | null;
  /** Deepest floor/stage label verbatim ("12-3" for the Abyss). */
  maxFloor: string | null;
  totalStars: number | null;
  totalScore: number | null;
  /** Whether the account has any recorded attempt this schedule. */
  hasData: boolean;
  /**
   * ZZZ Shiyu Defense only: clear ratings by grade, lifted from the
   * snapshot detail (e.g. { S: 6, A: 1 }). Other games never carry it.
   */
  ratings?: Record<string, number>;
  /** ZZZ Shiyu Defense only: fastest clear in seconds, from the snapshot detail. */
  fastestClearSeconds?: number | null;
  /** ZZZ Deadly Assault only: percentile label verbatim (e.g. "5.25%"), from the snapshot detail. */
  rankPercent?: string | null;
  /**
   * Genshin Imaginarium Theater only: deepest act reached, lifted from
   * the snapshot detail (the summary scalars stay null for this mode).
   */
  maxRoundId?: number | null;
  /** Genshin Imaginarium Theater only: medals earned, from the snapshot detail. */
  medalNum?: number | null;
  /** Genshin Imaginarium Theater only: difficulty id (1-5), from the snapshot detail. */
  difficultyId?: number | null;
  /** Genshin Imaginarium Theater only: heraldry count, from the snapshot detail. */
  heraldry?: number | null;
  /**
   * Genshin Stygian Onslaught only: highest difficulty cleared on the
   * single-player record, lifted from the snapshot detail.
   */
  bestDifficulty?: number | null;
  /** Genshin Stygian Onslaught only: best clear time in seconds, from the snapshot detail. */
  bestSeconds?: number | null;
}

/**
 * The display-relevant slice of the API's HoyolabProgressSnapshot
 * (ivrm-web integrations/hoyolab.ts). The stored snapshot also carries
 * provider/server/roster data the bot never renders; the parser keeps
 * only what the progress embed reads and drops the rest.
 */
export interface HoyolabProgressSnapshot {
  gameCode: string;
  uid: string;
  player: { nickname: string | null; level: number | null };
  stats: Record<string, number | string | null>;
  explorations: HoyolabExploration[];
  endgame: HoyolabEndgameEntry[];
}

export type GameRankingAxis = 'character' | 'piece' | 'formula';
export type GameRankingFormula = 'cv' | 'rolls';

/**
 * Build-card score formulas (#1366): the card action accepts one of
 * these in `formula` (omitted means 'cv'). 'role' is the role-optimized
 * score; the ranking formulas above have no 'role' because rankings
 * still aggregate CV / rolls only.
 */
export type GameScoreFormula = 'cv' | 'rolls' | 'role';

export interface GameRankingEntry {
  rank: number;
  /** Approved display name; the API never sends a UID or member id. */
  memberName: string;
  isSelf: boolean;
  characterId: string;
  characterNameJa: string | null;
  score: number;
  slot: string | null;
  rollsTotal: number;
  fetchedAt: string | null;
}

export interface GameRankingAvailableCharacter {
  characterId: string;
  characterNameJa: string | null;
  memberCount: number;
}

export type IvrmGameAccountsResult =
  | { status: 'ok'; action: 'link'; account: LinkedGameAccount; showcase: LinkShowcaseState }
  | { status: 'ok'; action: 'unlink'; gameCode: string }
  | { status: 'ok'; action: 'list'; accounts: GameAccountListEntry[] }
  | {
      status: 'ok';
      action: 'score';
      gameCode: string;
      uid: string;
      showcaseStatus: string | null;
      fetchedAt: string | null;
      hasSnapshot: boolean;
      /** Build-score formula catalogue for the game (#3385 S6); empty on pre-S6 responses. */
      buildScoreFormulas?: BuildScoreFormulaCatalogueEntry[];
      characters: ShowcaseCharacterScore[];
    }
  | {
      status: 'ok';
      action: 'card';
      gameCode: string;
      uid: string;
      fetchedAt: string | null;
      cards: GameCardPng[];
    }
  | {
      status: 'ok';
      action: 'progress';
      gameCode: string;
      uid: string;
      /** Stored progress status ("ok", "not_public", ...); null until the first refresh attempt. */
      progressStatus: string | null;
      fetchedAt: string | null;
      succeededAt: string | null;
      hasProgress: boolean;
      progress: HoyolabProgressSnapshot | null;
    }
  | {
      status: 'ok';
      action: 'ranking';
      gameCode: string;
      axis: GameRankingAxis;
      formula: GameRankingFormula;
      characterId: string | null;
      slot: string | null;
      limit: number;
      populationSize: number;
      viewerInPopulation: boolean;
      entries: GameRankingEntry[];
      selfEntries: GameRankingEntry[];
      availableCharacters: GameRankingAvailableCharacter[];
      availableSlots: string[];
    }
  | {
      status: 'ok';
      action: 'ranking_card';
      gameCode: string;
      axis: GameRankingAxis;
      formula: GameRankingFormula;
      characterId: string | null;
      slot: string | null;
      populationSize: number;
      /** How many entries the rendered card shows (top 10). */
      entryCount: number;
      /** The viewer's best rank, null when outside the population. */
      selfRank: number | null;
      png: Buffer;
    }
  | { status: 'card-unavailable' }
  | { status: 'ranking-card-unavailable' }
  | { status: 'progress-unsupported' }
  | { status: 'not-linked' }
  | { status: 'not-found'; error: 'game_not_found' | 'game_account_not_found' }
  | { status: 'invalid-input'; field: string | null; message: string }
  | { status: 'ineligible-guild' | 'unavailable' | 'unconfigured' };

export function resolveGameAccountsConfig(
  env: Partial<Record<string, string | undefined>>,
): GameAccountsConfig | null {
  const raw = env.IVRM_WEB_API_BASE_URL?.trim();
  const secret = env.HERTA_MBTI_SYNC_SECRET?.trim();
  if (!raw || !secret) return null;
  try {
    const url = new URL(raw);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !['', '/'].includes(url.pathname)
    )
      return null;
    const guildId = env.IVRM_INTEGRATION_GUILD_ID?.trim();
    if (!guildId || !/^\d{17,20}$/.test(guildId)) return null;
    return { apiBaseUrl: url.origin, secret, guildId };
  } catch {
    return null;
  }
}

export function buildGameAccountsRequest(
  config: GameAccountsConfig,
  guildId: string,
  userId: string,
  input: GameAccountsRequestInput,
  requestId: string,
  timestamp: string,
) {
  const payload: Record<string, unknown> = {
    schemaVersion: 2,
    requestId,
    guildId,
    discordUserId: userId,
    action: input.action,
  };
  if (input.gameCode !== undefined) payload.gameCode = input.gameCode;
  if (input.uid !== undefined) payload.uid = input.uid;
  if (input.region !== undefined) payload.region = input.region;
  if (input.characterId !== undefined) payload.characterId = input.characterId;
  if (input.axis !== undefined) payload.axis = input.axis;
  if (input.slot !== undefined) payload.slot = input.slot;
  if (input.formula !== undefined) payload.formula = input.formula;
  if (input.limit !== undefined) payload.limit = input.limit;
  if (input.buildFormula !== undefined) payload.buildFormula = input.buildFormula;
  if (input.buildScoreMode !== undefined) payload.buildScoreMode = input.buildScoreMode;
  if (input.buildScoreBuild !== undefined) payload.buildScoreBuild = input.buildScoreBuild;
  const body = JSON.stringify(payload);
  const key = createHmac('sha256', config.secret).update(GAME_ACCOUNTS_PURPOSE).digest();
  const signature = createHmac('sha256', key)
    .update(['POST', GAME_ACCOUNTS_PATH, timestamp, requestId, body].join('\n'))
    .digest('hex');
  return {
    url: `${config.apiBaseUrl}${GAME_ACCOUNTS_PATH}`,
    init: {
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/json',
        'X-IVRM-Timestamp': timestamp,
        'X-IVRM-Event-Id': requestId,
        'X-IVRM-Signature': signature,
      },
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function parseLinkedAccount(value: unknown): LinkedGameAccount | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.gameCode !== 'string' ||
    typeof value.uid !== 'string' ||
    !isStringOrNull(value.region) ||
    typeof value.createdAt !== 'string' ||
    typeof value.updatedAt !== 'string'
  )
    return null;
  return {
    gameCode: value.gameCode,
    uid: value.uid,
    region: value.region,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

const ROLE_SCORE_ROLES: readonly string[] = ['attacker', 'subAttacker', 'supporter', 'sustain'];
const ROLE_SCORE_PROFILES: readonly string[] = ['atk', 'hp', 'def', 'break'];

/**
 * Parses the optional roleScore block. Absent (undefined) is the
 * pre-#1366 shape and stays valid; a present-but-malformed block is
 * an upstream malfunction, so the whole score fails closed like
 * every other field here.
 */
function parseArtifactRoleScore(value: unknown): ArtifactRoleScore | null | undefined {
  if (value === undefined) return null;
  if (!isRecord(value)) return undefined;
  if (!isFiniteNumber(value.total) || !isFiniteNumber(value.version)) return undefined;
  if (typeof value.role !== 'string' || !ROLE_SCORE_ROLES.includes(value.role)) return undefined;
  if (
    value.profile !== undefined &&
    (typeof value.profile !== 'string' || !ROLE_SCORE_PROFILES.includes(value.profile))
  )
    return undefined;
  if (!Array.isArray(value.perPiece)) return undefined;
  const perPiece: number[] = [];
  for (const entry of value.perPiece) {
    if (!isFiniteNumber(entry)) return undefined;
    perPiece.push(entry);
  }
  return {
    total: value.total,
    perPiece,
    role: value.role,
    ...(value.profile !== undefined ? { profile: value.profile as string } : {}),
    version: value.version,
  };
}

function parseArtifactScore(value: unknown): ArtifactScore | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  if (!isFiniteNumber(value.total) || !isFiniteNumber(value.version)) return undefined;
  if (!Array.isArray(value.perPiece)) return undefined;
  const perPiece: ArtifactScorePiece[] = [];
  for (const piece of value.perPiece) {
    if (!isRecord(piece) || !isFiniteNumber(piece.cv) || !isRecord(piece.rolls)) return undefined;
    const rolls: Record<string, number> = {};
    for (const [stat, count] of Object.entries(piece.rolls)) {
      if (!isFiniteNumber(count)) return undefined;
      rolls[stat] = count;
    }
    perPiece.push({ cv: piece.cv, rolls });
  }
  const roleScore = parseArtifactRoleScore(value.roleScore);
  if (roleScore === undefined) return undefined;
  return {
    total: value.total,
    perPiece,
    version: value.version,
    ...(roleScore ? { roleScore } : {}),
  };
}

function isNumberOrNull(value: unknown): value is number | null {
  return value === null || isFiniteNumber(value);
}

/**
 * Parses the additive build-score block (#3385 S6). Unlike the
 * legacy fields, a malformed block never fails the response:
 * the block is display-only, so it degrades to null and the
 * character keeps its legacy score view.
 */
function parseBuildScore(value: unknown): BuildScore | null {
  if (!isRecord(value)) return null;
  if (typeof value.kind !== 'string' || !isRecord(value.selection)) return null;
  const selection = value.selection;
  if (
    typeof selection.state !== 'string' ||
    !isStringOrNull(selection.formulaId) ||
    !isNumberOrNull(selection.version) ||
    typeof selection.reason !== 'string' ||
    typeof selection.provisional !== 'boolean' ||
    !isFiniteNumber(value.settingsVersion) ||
    !Array.isArray(value.availableFormulaIds) ||
    !value.availableFormulaIds.every((id) => typeof id === 'string') ||
    !isNumberOrNull(value.total) ||
    !isNumberOrNull(value.scoredPieceCount) ||
    typeof value.historySupported !== 'boolean'
  )
    return null;
  let formula: BuildScore['formula'] = null;
  if (value.formula !== null) {
    if (!isRecord(value.formula)) return null;
    if (
      typeof value.formula.id !== 'string' ||
      !isFiniteNumber(value.formula.version) ||
      typeof value.formula.labelJa !== 'string' ||
      typeof value.formula.family !== 'string' ||
      typeof value.formula.sourceUrl !== 'string' ||
      typeof value.formula.descriptionJa !== 'string'
    )
      return null;
    formula = {
      id: value.formula.id,
      version: value.formula.version,
      labelJa: value.formula.labelJa,
      family: value.formula.family,
      sourceUrl: value.formula.sourceUrl,
      descriptionJa: value.formula.descriptionJa,
    };
  }
  let perPiece: BuildScorePiece[] | null = null;
  if (value.perPiece !== null) {
    if (!Array.isArray(value.perPiece)) return null;
    perPiece = [];
    for (const piece of value.perPiece) {
      if (!isRecord(piece) || !isFiniteNumber(piece.score) || !Array.isArray(piece.contributions))
        return null;
      const contributions: BuildScoreContribution[] = [];
      for (const line of piece.contributions) {
        if (
          !isRecord(line) ||
          typeof line.key !== 'string' ||
          !isNumberOrNull(line.value) ||
          !isFiniteNumber(line.coefficient) ||
          !isFiniteNumber(line.points)
        )
          return null;
        contributions.push({
          key: line.key,
          value: line.value,
          coefficient: line.coefficient,
          points: line.points,
        });
      }
      perPiece.push({ score: piece.score, contributions });
    }
  }
  return {
    kind: value.kind,
    selection: {
      state: selection.state,
      formulaId: selection.formulaId,
      version: selection.version,
      reason: selection.reason,
      provisional: selection.provisional,
    },
    settingsVersion: value.settingsVersion,
    formula,
    availableFormulaIds: value.availableFormulaIds as string[],
    total: value.total,
    perPiece,
    scoredPieceCount: value.scoredPieceCount,
    historySupported: value.historySupported,
  };
}

function parseTargetSource(value: unknown): BuildScoreTargetSource {
  const empty: BuildScoreTargetSource = {
    kind: null,
    name: null,
    url: null,
    timestamp: null,
    checkedOn: null,
  };
  if (!isRecord(value)) return empty;
  return {
    kind: isStringOrNull(value.kind) ? value.kind : null,
    name: isStringOrNull(value.name) ? value.name : null,
    url: isStringOrNull(value.url) ? value.url : null,
    timestamp: isStringOrNull(value.timestamp) ? value.timestamp : null,
    checkedOn: isStringOrNull(value.checkedOn) ? value.checkedOn : null,
  };
}

/**
 * Parses one character's target profiles (#3385 S6). Tolerant
 * by design: a malformed profile or row is skipped, never
 * fatal — targets are display data layered over the score.
 */
function parseTargetProfiles(value: unknown): BuildScoreTargetProfile[] {
  if (!Array.isArray(value)) return [];
  const profiles: BuildScoreTargetProfile[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    if (
      typeof entry.buildId !== 'string' ||
      typeof entry.buildName !== 'string' ||
      typeof entry.isDefaultBuild !== 'boolean' ||
      (entry.mode !== 'normal' && entry.mode !== 'hard') ||
      typeof entry.weaponConditionKind !== 'string' ||
      typeof entry.weaponId !== 'string' ||
      typeof entry.weaponMatch !== 'string' ||
      !Array.isArray(entry.targets)
    )
      continue;
    const targets: BuildScoreTargetRow[] = [];
    let malformed = false;
    for (const row of entry.targets) {
      if (
        !isRecord(row) ||
        typeof row.statId !== 'string' ||
        typeof row.targetBasis !== 'string' ||
        typeof row.unit !== 'string' ||
        typeof row.comparator !== 'string' ||
        !isFiniteNumber(row.value) ||
        !isNumberOrNull(row.valueHigh) ||
        !isFiniteNumber(row.sortOrder) ||
        !isNumberOrNull(row.currentValue) ||
        !isRecord(row.comparison) ||
        typeof row.comparison.status !== 'string' ||
        !isNumberOrNull(row.comparison.diff) ||
        !isStringOrNull(row.comparison.diffUnit)
      ) {
        malformed = true;
        break;
      }
      targets.push({
        statId: row.statId,
        targetBasis: row.targetBasis,
        unit: row.unit,
        comparator: row.comparator,
        value: row.value,
        valueHigh: row.valueHigh,
        sortOrder: row.sortOrder,
        currentValue: row.currentValue,
        comparison: {
          status: row.comparison.status,
          diff: row.comparison.diff,
          diffUnit: row.comparison.diffUnit,
        },
        source: parseTargetSource(row.source),
      });
    }
    if (malformed) continue;
    profiles.push({
      buildId: entry.buildId,
      buildName: entry.buildName,
      isDefaultBuild: entry.isDefaultBuild,
      mode: entry.mode,
      weaponConditionKind: entry.weaponConditionKind,
      weaponId: entry.weaponId,
      weaponMatch: entry.weaponMatch,
      levelRequirement: isStringOrNull(entry.levelRequirement) ? entry.levelRequirement : null,
      conditionNote: isStringOrNull(entry.conditionNote) ? entry.conditionNote : null,
      gameVersion: isStringOrNull(entry.gameVersion) ? entry.gameVersion : null,
      weaponNotice: isStringOrNull(entry.weaponNotice) ? entry.weaponNotice : null,
      source: parseTargetSource(entry.source),
      targets,
    });
  }
  return profiles;
}

/** Parses the score response's formula catalogue (#3385 S6); absent means empty. */
function parseBuildScoreFormulas(value: unknown): BuildScoreFormulaCatalogueEntry[] {
  if (!Array.isArray(value)) return [];
  const entries: BuildScoreFormulaCatalogueEntry[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    if (
      typeof entry.id !== 'string' ||
      typeof entry.labelJa !== 'string' ||
      !isFiniteNumber(entry.version) ||
      typeof entry.family !== 'string'
    )
      continue;
    entries.push({
      id: entry.id,
      labelJa: entry.labelJa,
      version: entry.version,
      family: entry.family,
    });
  }
  return entries;
}

const HOYOLAB_ENDGAME_KINDS: readonly string[] = [
  'spiral_abyss',
  'imaginarium_theater',
  'stygian_onslaught',
  'memory_of_chaos',
  'pure_fiction',
  'apocalyptic_shadow',
  'shiyu_defense',
  'deadly_assault',
];

/**
 * Lifts a Shiyu Defense ratings map ({ S: 6, A: 1 }) out of an endgame
 * detail. Returns undefined when the value is not a non-empty map of
 * finite counts, so a differently shaped detail is ignored rather
 * than rejecting the snapshot that carries it.
 */
function parseEndgameRatings(value: unknown): Record<string, number> | undefined {
  if (!isRecord(value)) return undefined;
  const ratings: Record<string, number> = {};
  for (const [grade, count] of Object.entries(value)) {
    if (!isFiniteNumber(count)) return undefined;
    ratings[grade] = count;
  }
  return Object.keys(ratings).length > 0 ? ratings : undefined;
}

/**
 * Validates a stored HoYoLAB progress snapshot. Returns null for the
 * explicit no-snapshot value and undefined for anything malformed, so
 * a corrupt upstream payload fails closed like every other action.
 */
function parseHoyolabProgress(value: unknown): HoyolabProgressSnapshot | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  if (typeof value.gameCode !== 'string' || typeof value.uid !== 'string') return undefined;
  if (
    !isRecord(value.player) ||
    !isStringOrNull(value.player.nickname) ||
    !isNumberOrNull(value.player.level)
  )
    return undefined;
  if (!isRecord(value.stats)) return undefined;
  const stats: Record<string, number | string | null> = {};
  for (const [key, entry] of Object.entries(value.stats)) {
    if (!(entry === null || typeof entry === 'string' || isFiniteNumber(entry))) return undefined;
    stats[key] = entry;
  }
  if (!Array.isArray(value.explorations) || !Array.isArray(value.endgame)) return undefined;
  const explorations: HoyolabExploration[] = [];
  for (const entry of value.explorations) {
    if (!isRecord(entry)) return undefined;
    if (
      !isNumberOrNull(entry.id) ||
      !isStringOrNull(entry.name) ||
      !isNumberOrNull(entry.percent) ||
      !isNumberOrNull(entry.level) ||
      !Array.isArray(entry.offerings)
    )
      return undefined;
    const offerings: HoyolabExploration['offerings'] = [];
    for (const offering of entry.offerings) {
      if (!isRecord(offering) || !isStringOrNull(offering.name) || !isNumberOrNull(offering.level))
        return undefined;
      offerings.push({ name: offering.name, level: offering.level });
    }
    explorations.push({
      id: entry.id,
      name: entry.name,
      percent: entry.percent,
      level: entry.level,
      offerings,
    });
  }
  const endgame: HoyolabEndgameEntry[] = [];
  for (const entry of value.endgame) {
    if (!isRecord(entry)) return undefined;
    if (
      typeof entry.kind !== 'string' ||
      !HOYOLAB_ENDGAME_KINDS.includes(entry.kind) ||
      !isNumberOrNull(entry.scheduleId) ||
      !isStringOrNull(entry.maxFloor) ||
      !isNumberOrNull(entry.totalStars) ||
      !isNumberOrNull(entry.totalScore) ||
      typeof entry.hasData !== 'boolean'
    )
      return undefined;
    const parsed: HoyolabEndgameEntry = {
      kind: entry.kind as HoyolabEndgameKind,
      scheduleId: entry.scheduleId,
      maxFloor: entry.maxFloor,
      totalStars: entry.totalStars,
      totalScore: entry.totalScore,
      hasData: entry.hasData,
    };
    // ZZZ and the newer Genshin endgame entries carry their display
    // metrics in the snapshot detail (the summary scalars stay null
    // for those modes). Lift only the well-typed fields and ignore the
    // rest of the detail: the with-data payload shapes are not
    // live-verified yet, so a differently shaped detail must not
    // reject the whole snapshot.
    if (isRecord(entry.detail)) {
      const ratings = parseEndgameRatings(entry.detail.ratings);
      if (ratings !== undefined) parsed.ratings = ratings;
      if (isNumberOrNull(entry.detail.fastestClearSeconds)) {
        parsed.fastestClearSeconds = entry.detail.fastestClearSeconds;
      }
      if (isStringOrNull(entry.detail.rankPercent)) {
        parsed.rankPercent = entry.detail.rankPercent;
      }
      if (isNumberOrNull(entry.detail.maxRoundId)) {
        parsed.maxRoundId = entry.detail.maxRoundId;
      }
      if (isNumberOrNull(entry.detail.medalNum)) {
        parsed.medalNum = entry.detail.medalNum;
      }
      if (isNumberOrNull(entry.detail.difficultyId)) {
        parsed.difficultyId = entry.detail.difficultyId;
      }
      if (isNumberOrNull(entry.detail.heraldry)) {
        parsed.heraldry = entry.detail.heraldry;
      }
      if (isNumberOrNull(entry.detail.bestDifficulty)) {
        parsed.bestDifficulty = entry.detail.bestDifficulty;
      }
      if (isNumberOrNull(entry.detail.bestSeconds)) {
        parsed.bestSeconds = entry.detail.bestSeconds;
      }
    }
    endgame.push(parsed);
  }
  return {
    gameCode: value.gameCode,
    uid: value.uid,
    player: { nickname: value.player.nickname, level: value.player.level },
    stats,
    explorations,
    endgame,
  };
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * Decodes a card PNG from base64, rejecting anything that is not a
 * well-formed base64 string carrying an actual PNG. A malformed or
 * non-PNG payload is an upstream malfunction, never an attachment.
 */
function decodePngBase64(value: string): Buffer | null {
  if (value.length === 0 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value))
    return null;
  const png = Buffer.from(value, 'base64');
  if (png.byteLength <= PNG_MAGIC.length) return null;
  if (!PNG_MAGIC.every((byte, index) => png[index] === byte)) return null;
  return png;
}

const RANKING_AXES: readonly string[] = ['character', 'piece', 'formula'];
const RANKING_FORMULAS: readonly string[] = ['cv', 'rolls'];

function parseRankingEntry(value: unknown): GameRankingEntry | undefined {
  if (!isRecord(value)) return undefined;
  if (
    typeof value.rank !== 'number' ||
    !Number.isInteger(value.rank) ||
    value.rank < 1 ||
    typeof value.memberName !== 'string' ||
    typeof value.isSelf !== 'boolean' ||
    typeof value.characterId !== 'string' ||
    !isStringOrNull(value.characterNameJa) ||
    !isFiniteNumber(value.score) ||
    !isStringOrNull(value.slot) ||
    !isFiniteNumber(value.rollsTotal) ||
    !isStringOrNull(value.fetchedAt)
  )
    return undefined;
  return {
    rank: value.rank,
    memberName: value.memberName,
    isSelf: value.isSelf,
    characterId: value.characterId,
    characterNameJa: value.characterNameJa,
    score: value.score,
    slot: value.slot,
    rollsTotal: value.rollsTotal,
    fetchedAt: value.fetchedAt,
  };
}

function parseRankingEntries(value: unknown): GameRankingEntry[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries: GameRankingEntry[] = [];
  for (const entry of value) {
    const parsed = parseRankingEntry(entry);
    if (!parsed) return undefined;
    entries.push(parsed);
  }
  return entries;
}

function parseSuccessBody(
  value: unknown,
  input: GameAccountsRequestInput,
  requestId: string,
  userId: string,
): IvrmGameAccountsResult {
  if (
    !isRecord(value) ||
    value.schemaVersion !== 2 ||
    value.requestId !== requestId ||
    value.discordUserId !== userId ||
    value.action !== input.action
  )
    return { status: 'unavailable' };
  switch (input.action) {
    case 'link': {
      const account = parseLinkedAccount(value.account);
      if (!account || !isRecord(value.showcase)) return { status: 'unavailable' };
      if (
        typeof value.showcase.status !== 'string' ||
        typeof value.showcase.stale !== 'boolean' ||
        !isStringOrNull(value.showcase.fetchedAt)
      )
        return { status: 'unavailable' };
      return {
        status: 'ok',
        action: 'link',
        account,
        showcase: {
          status: value.showcase.status,
          stale: value.showcase.stale,
          fetchedAt: value.showcase.fetchedAt,
        },
      };
    }
    case 'unlink': {
      if (typeof value.gameCode !== 'string' || value.deleted !== true)
        return { status: 'unavailable' };
      return { status: 'ok', action: 'unlink', gameCode: value.gameCode };
    }
    case 'list': {
      if (!Array.isArray(value.accounts)) return { status: 'unavailable' };
      const accounts: GameAccountListEntry[] = [];
      for (const entry of value.accounts) {
        const account = parseLinkedAccount(entry);
        if (!account || !isRecord(entry)) return { status: 'unavailable' };
        if (!isStringOrNull(entry.showcaseStatus) || !isStringOrNull(entry.showcaseFetchedAt))
          return { status: 'unavailable' };
        accounts.push({
          ...account,
          showcaseStatus: entry.showcaseStatus,
          showcaseFetchedAt: entry.showcaseFetchedAt,
        });
      }
      return { status: 'ok', action: 'list', accounts };
    }
    case 'score': {
      if (
        typeof value.gameCode !== 'string' ||
        typeof value.uid !== 'string' ||
        !isStringOrNull(value.showcaseStatus) ||
        !isStringOrNull(value.fetchedAt) ||
        typeof value.hasSnapshot !== 'boolean' ||
        !Array.isArray(value.characters)
      )
        return { status: 'unavailable' };
      const characters: ShowcaseCharacterScore[] = [];
      for (const character of value.characters) {
        if (!isRecord(character)) return { status: 'unavailable' };
        if (
          !(typeof character.id === 'string' || isFiniteNumber(character.id)) ||
          !isStringOrNull(character.name) ||
          !isFiniteNumber(character.level)
        )
          return { status: 'unavailable' };
        const artifactScore = parseArtifactScore(character.artifactScore);
        if (artifactScore === undefined) return { status: 'unavailable' };
        characters.push({
          id: String(character.id),
          name: character.name,
          level: character.level,
          artifactScore,
          // #3385 S6 additive keys: only present when the API
          // sent them, so pre-S6 responses parse to the exact
          // pre-S6 shape.
          ...(character.buildScore !== undefined
            ? { buildScore: parseBuildScore(character.buildScore) }
            : {}),
          ...(character.targetProfiles !== undefined
            ? { targetProfiles: parseTargetProfiles(character.targetProfiles) }
            : {}),
          ...(typeof character.cardAvailable === 'boolean'
            ? { cardAvailable: character.cardAvailable }
            : {}),
        });
      }
      return {
        status: 'ok',
        action: 'score',
        gameCode: value.gameCode,
        uid: value.uid,
        showcaseStatus: value.showcaseStatus,
        fetchedAt: value.fetchedAt,
        hasSnapshot: value.hasSnapshot,
        ...(Array.isArray(value.buildScoreFormulas)
          ? { buildScoreFormulas: parseBuildScoreFormulas(value.buildScoreFormulas) }
          : {}),
        characters,
      };
    }
    case 'card': {
      if (
        typeof value.gameCode !== 'string' ||
        typeof value.uid !== 'string' ||
        !isStringOrNull(value.fetchedAt) ||
        !Array.isArray(value.cards)
      )
        return { status: 'unavailable' };
      const cards: GameCardPng[] = [];
      for (const card of value.cards) {
        if (!isRecord(card)) return { status: 'unavailable' };
        if (
          !(typeof card.characterId === 'string' || isFiniteNumber(card.characterId)) ||
          !isStringOrNull(card.name) ||
          !(card.score === null || isFiniteNumber(card.score)) ||
          typeof card.pngBase64 !== 'string'
        )
          return { status: 'unavailable' };
        const png = decodePngBase64(card.pngBase64);
        if (!png) return { status: 'unavailable' };
        cards.push({
          characterId: String(card.characterId),
          name: card.name,
          score: card.score,
          ...(card.buildScore !== undefined
            ? { buildScore: parseBuildScore(card.buildScore) }
            : {}),
          png,
        });
      }
      return {
        status: 'ok',
        action: 'card',
        gameCode: value.gameCode,
        uid: value.uid,
        fetchedAt: value.fetchedAt,
        cards,
      };
    }
    case 'ranking': {
      if (
        typeof value.gameCode !== 'string' ||
        typeof value.axis !== 'string' ||
        !RANKING_AXES.includes(value.axis) ||
        typeof value.formula !== 'string' ||
        !RANKING_FORMULAS.includes(value.formula) ||
        !isStringOrNull(value.characterId) ||
        !isStringOrNull(value.slot) ||
        !isFiniteNumber(value.limit) ||
        !isFiniteNumber(value.populationSize) ||
        typeof value.viewerInPopulation !== 'boolean' ||
        !Array.isArray(value.availableSlots)
      )
        return { status: 'unavailable' };
      const entries = parseRankingEntries(value.entries);
      const selfEntries = parseRankingEntries(value.selfEntries);
      if (!entries || !selfEntries) return { status: 'unavailable' };
      const availableCharacters: GameRankingAvailableCharacter[] = [];
      if (!Array.isArray(value.availableCharacters)) return { status: 'unavailable' };
      for (const character of value.availableCharacters) {
        if (!isRecord(character)) return { status: 'unavailable' };
        if (
          typeof character.characterId !== 'string' ||
          !isStringOrNull(character.characterNameJa) ||
          !isFiniteNumber(character.memberCount)
        )
          return { status: 'unavailable' };
        availableCharacters.push({
          characterId: character.characterId,
          characterNameJa: character.characterNameJa,
          memberCount: character.memberCount,
        });
      }
      const availableSlots: string[] = [];
      for (const slot of value.availableSlots) {
        if (typeof slot !== 'string') return { status: 'unavailable' };
        availableSlots.push(slot);
      }
      return {
        status: 'ok',
        action: 'ranking',
        gameCode: value.gameCode,
        axis: value.axis as GameRankingAxis,
        formula: value.formula as GameRankingFormula,
        characterId: value.characterId,
        slot: value.slot,
        limit: value.limit,
        populationSize: value.populationSize,
        viewerInPopulation: value.viewerInPopulation,
        entries,
        selfEntries,
        availableCharacters,
        availableSlots,
      };
    }
    case 'ranking_card': {
      if (
        typeof value.gameCode !== 'string' ||
        typeof value.axis !== 'string' ||
        !RANKING_AXES.includes(value.axis) ||
        typeof value.formula !== 'string' ||
        !RANKING_FORMULAS.includes(value.formula) ||
        !isStringOrNull(value.characterId) ||
        !isStringOrNull(value.slot) ||
        !isFiniteNumber(value.populationSize) ||
        !Number.isInteger(value.populationSize) ||
        value.populationSize < 0 ||
        !isFiniteNumber(value.entryCount) ||
        !Number.isInteger(value.entryCount) ||
        value.entryCount < 0 ||
        !(
          value.selfRank === null ||
          (isFiniteNumber(value.selfRank) &&
            Number.isInteger(value.selfRank) &&
            value.selfRank >= 1)
        ) ||
        typeof value.pngBase64 !== 'string'
      )
        return { status: 'unavailable' };
      const png = decodePngBase64(value.pngBase64);
      if (!png) return { status: 'unavailable' };
      return {
        status: 'ok',
        action: 'ranking_card',
        gameCode: value.gameCode,
        axis: value.axis as GameRankingAxis,
        formula: value.formula as GameRankingFormula,
        characterId: value.characterId,
        slot: value.slot,
        populationSize: value.populationSize,
        entryCount: value.entryCount,
        selfRank: value.selfRank,
        png,
      };
    }
    case 'progress': {
      if (
        typeof value.gameCode !== 'string' ||
        typeof value.uid !== 'string' ||
        !isStringOrNull(value.status) ||
        !isStringOrNull(value.fetchedAt) ||
        !isStringOrNull(value.succeededAt) ||
        typeof value.hasProgress !== 'boolean'
      )
        return { status: 'unavailable' };
      const progress = parseHoyolabProgress(value.progress);
      // The API's hasProgress is exactly "a snapshot is stored"; a body
      // that disagrees with itself is an upstream malfunction.
      if (progress === undefined || value.hasProgress !== (progress !== null))
        return { status: 'unavailable' };
      return {
        status: 'ok',
        action: 'progress',
        gameCode: value.gameCode,
        uid: value.uid,
        progressStatus: value.status,
        fetchedAt: value.fetchedAt,
        succeededAt: value.succeededAt,
        hasProgress: value.hasProgress,
        progress,
      };
    }
  }
}

async function readBoundedJson(
  response: Response,
  maxBytes: number,
): Promise<{ parsed: boolean; value: unknown }> {
  if (!response.headers.get('content-type')?.includes('application/json') || !response.body)
    return { parsed: false, value: undefined };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return { parsed: false, value: undefined };
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return { parsed: true, value: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { parsed: false, value: undefined };
  }
}

function mapErrorResponse(
  status: number,
  value: unknown,
  input: GameAccountsRequestInput,
): IvrmGameAccountsResult {
  const error = isRecord(value) && typeof value.error === 'string' ? value.error : null;
  // Card-specific failures (no snapshot/build for the character, an
  // unsupported game, a render failure) are not user-facing errors: the
  // caller falls back to the text score view, so they share one status.
  // An invalid_formula 422 can only mean this client sent a formula the
  // API does not know — a client bug, not a member mistake — so it
  // degrades the same way instead of surfacing as an input error.
  if (input.action === 'card') {
    if (
      (status === 404 && (error === 'card_unavailable' || error === 'character_not_found')) ||
      (status === 422 && (error === 'card_not_supported' || error === 'invalid_formula'))
    )
      return { status: 'card-unavailable' };
  }
  // Progress on a game without a HoYoLAB record is a display concern,
  // not an input error: the plugin answers with its unsupported embed.
  if (input.action === 'progress' && status === 422 && error === 'progress_not_supported')
    return { status: 'progress-unsupported' };
  // Ranking-card failures (empty ranking, renderer down) are not
  // user-facing errors: the caller falls back to the text ranking
  // view, so they share one status. A member error (not-linked)
  // keeps its own status via the generic branches below.
  if (input.action === 'ranking_card') {
    if (
      (status === 404 && error === 'ranking_empty') ||
      (status === 502 && error === 'card_render_failed') ||
      (status === 503 && error === 'card_renderer_unavailable')
    )
      return { status: 'ranking-card-unavailable' };
  }
  if (status === 404) {
    if (error === 'game_not_found' || error === 'game_account_not_found')
      return { status: 'not-found', error };
    // member_not_linked and any other 404 keep the fortune client's semantics:
    // the invoking member has no linked ivrm-web account to act on.
    return { status: 'not-linked' };
  }
  if (status === 403) return { status: 'ineligible-guild' };
  if (status === 422) {
    const field = isRecord(value) && typeof value.field === 'string' ? value.field : null;
    const message =
      isRecord(value) && typeof value.message === 'string'
        ? value.message
        : '入力内容が正しくありません。';
    return { status: 'invalid-input', field, message };
  }
  return { status: 'unavailable' };
}

export async function callIvrmGameAccounts(
  guildId: string,
  userId: string,
  input: GameAccountsRequestInput,
  config = resolveGameAccountsConfig(process.env),
  onCardFailure?: CardFailureReporter,
): Promise<IvrmGameAccountsResult> {
  if (!config) return { status: 'unconfigured' };
  if (config.guildId !== guildId) return { status: 'ineligible-guild' };
  if (!/^\d{17,20}$/.test(guildId) || !/^\d{17,20}$/.test(userId)) return { status: 'unavailable' };
  const requestId = randomUUID();
  const request = buildGameAccountsRequest(
    config,
    guildId,
    userId,
    input,
    requestId,
    new Date().toISOString(),
  );
  // Both card actions render on the API side, so both get the
  // longer timeout and the larger response cap.
  const isImage = input.action === 'card' || input.action === 'ranking_card';
  const startedAt = Date.now();
  // #1296 H-2: card failures used to collapse into a silent
  // 'unavailable', indistinguishable from each other. Report the
  // operational shape of the failure (never the body or any member
  // value) so the caller can log why the card is missing. Reporting
  // itself must never break the call.
  const reportCardFailure = (diagnostic: Omit<CardFailureDiagnostic, 'action' | 'durationMs'>) => {
    if (!isImage || !onCardFailure) return;
    try {
      onCardFailure({
        action: input.action as 'card' | 'ranking_card',
        durationMs: Date.now() - startedAt,
        ...diagnostic,
      });
    } catch {
      // A broken reporter is not a failed API call.
    }
  };
  try {
    const response = await fetch(request.url, {
      ...request.init,
      signal: AbortSignal.timeout(isImage ? CARD_REQUEST_TIMEOUT_MS : REQUEST_TIMEOUT_MS),
      redirect: 'error',
      cache: 'no-store',
    });
    if (!response.ok) {
      const { value } = await readBoundedJson(response, 4096);
      const errorCode =
        isRecord(value) && typeof value.error === 'string' ? value.error : undefined;
      reportCardFailure({
        reason: 'http_error',
        httpStatus: response.status,
        ...(errorCode ? { errorCode } : {}),
      });
      return mapErrorResponse(response.status, value, input);
    }
    const { parsed, value } = await readBoundedJson(
      response,
      isImage ? MAX_CARD_RESPONSE_BYTES : MAX_RESPONSE_BYTES,
    );
    if (!parsed) {
      reportCardFailure({ reason: 'invalid_response' });
      return { status: 'unavailable' };
    }
    const result = parseSuccessBody(value, input, requestId, userId);
    if (isImage && result.status !== 'ok') {
      reportCardFailure({
        reason: result.status === 'unavailable' ? 'invalid_response' : 'unexpected_status',
        resultStatus: result.status,
      });
    }
    return result;
  } catch (error) {
    const errorName = error instanceof Error ? error.name : 'UnknownError';
    reportCardFailure({
      reason:
        errorName === 'TimeoutError' || errorName === 'AbortError' ? 'timeout' : 'network_error',
    });
    return { status: 'unavailable' };
  } // Never log URLs, response bodies, UIDs or other member values.
}
