import { createHash } from 'node:crypto';
import { PermissionFlagsBits, type Client, type GuildBasedChannel } from 'discord.js';
import { renderDailyBonusCard } from '../plugins/daily-bonus-card.js';
import {
  DAILY_BONUS_CARD_THEMES,
  type DailyBonusCardCandidateConfig,
  type DailyBonusCardThemeId,
} from '../plugins/daily-bonus-card-config.js';
import type { ConfirmedDailyBonus } from '../plugins/daily-bonus-presentation.js';
import {
  listOnboardingWelcomeChannels,
  type OnboardingWelcomeChannelItem,
} from './onboarding-welcome.js';

/**
 * ログインボーナスカードの Admin テスト送信 (Herta #1273) 用ロジック。
 * 呼び出し元は apps/api の Admin Daily Bonus API で、health/server.ts
 * の /internal/guilds/:guildId/daily-bonus/* から Bearer 認証
 * (BOT_INTERNAL_API_SECRET) 経由で呼ばれる。welcome テスト送信
 * (onboarding-welcome.ts) と同じ Bot 連携方式・冪等方式を踏襲する。
 *
 * 描画は実受取と同じレンダラ (renderDailyBonusCard) を使うが、receipt
 * は固定の合成データで、wallet・台帳には一切触れない。投稿本文の
 * 先頭には【テスト送信】を付け、合成データである旨を明記する
 * (メンバーが本物の受取と誤認しないため)。
 */

export const DAILY_BONUS_TEST_PREFIX = '【テスト送信】';

/** 合成 receipt の固定値 (Admin プレビューの合成値・Phase 2 サンプルと同一の内訳)。 */
export const DAILY_BONUS_TEST_BASE_POINTS = 80;
export const DAILY_BONUS_TEST_STREAK_POINTS = 30;
export const DAILY_BONUS_TEST_STREAK_DAY = 7;
export const DAILY_BONUS_TEST_RANK_POINTS = 10;
export const DAILY_BONUS_TEST_RANK = 1;
export const DAILY_BONUS_TEST_BALANCE = 12_480;
export const DAILY_BONUS_TEST_TOTAL_POINTS =
  DAILY_BONUS_TEST_BASE_POINTS + DAILY_BONUS_TEST_STREAK_POINTS + DAILY_BONUS_TEST_RANK_POINTS;

/** テスト送信の添付ファイル名 (実受取と同じ名前。文言側でテストと明示する)。 */
export const DAILY_BONUS_TEST_ATTACHMENT_NAME = 'herta-daily-bonus.png';

export type DailyBonusTestChannelItem = OnboardingWelcomeChannelItem;

/**
 * チャンネル picker 用一覧。welcome と同じ「Bot が閲覧・投稿できる
 * テキスト系チャンネルのみ・位置順」の規則をそのまま使う。
 */
export async function listDailyBonusTestChannels(
  client: Client,
  guildId: string,
): Promise<DailyBonusTestChannelItem[] | null> {
  return listOnboardingWelcomeChannels(client, guildId);
}

/** 固定の合成 receipt。金額・順位は全て合成値で、実データは混ざらない。 */
export function buildDailyBonusTestResult(now: Date = new Date()): ConfirmedDailyBonus {
  const claimDateJst = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(now);
  return {
    status: 'confirmed',
    receipt: {
      claimDateJst,
      // rewardPoints は合計、基本分は rollPoints に入る (実 receipt と同じ形)
      rewardPoints: DAILY_BONUS_TEST_TOTAL_POINTS,
      streakDay: DAILY_BONUS_TEST_STREAK_DAY,
      rollPoints: DAILY_BONUS_TEST_BASE_POINTS,
      quizBonusPoints: 0,
      channel: 'test-send',
      streakReward: {
        points: DAILY_BONUS_TEST_STREAK_POINTS,
        streakDay: DAILY_BONUS_TEST_STREAK_DAY,
      },
      firstClaimReward: {
        points: DAILY_BONUS_TEST_RANK_POINTS,
        rank: DAILY_BONUS_TEST_RANK,
        scope: 'global',
      },
    },
    balance: DAILY_BONUS_TEST_BALANCE,
    message: '',
    alreadyClaimed: false,
  };
}

/** 投稿本文。テストであることと合成データである旨を必ず含める。 */
export function buildDailyBonusTestContent(): string {
  return (
    `${DAILY_BONUS_TEST_PREFIX}\n` +
    `ログインボーナスカードのテスト送信です（合成データ: 合計 ${DAILY_BONUS_TEST_TOTAL_POINTS} pt / 保有 ${DAILY_BONUS_TEST_BALANCE.toLocaleString('ja-JP')} pt）。` +
    `実際のポイントは付与されていません。`
  );
}

const DESIGN_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MEDIA_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const DISCORD_ID_PATTERN = /^\d+$/;
const MAX_CHARACTER_BYTE_SIZE = 10 * 1024 * 1024;

/** requestId として受け付ける形式 (welcome / apps/api 側と同じ規則) */
export const DAILY_BONUS_TEST_SEND_REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export interface DailyBonusTestDesignInput {
  designId: string;
  theme: DailyBonusCardThemeId;
  characterMediaId?: string | null;
  characterMimeType?: string | null;
  characterByteSize?: number | null;
  focalX?: number;
  focalY?: number;
}

export interface DailyBonusTestSendInput {
  channelId: string;
  design: DailyBonusTestDesignInput;
  /** 呼び出し側 (health route) が付けた送信期限 (epoch ms)。期限切れは投稿しない */
  deadlineAt?: number;
  /** 冪等キー。呼び出し側 (apps/api) が発行し、リトライでは同じ値が届く前提 */
  requestId?: string;
}

function parseDesign(value: unknown): DailyBonusTestDesignInput | null {
  if (!isRecord(value)) return null;
  const designId = typeof value.designId === 'string' ? value.designId.trim() : '';
  if (!DESIGN_ID_PATTERN.test(designId)) return null;
  const theme = value.theme;
  if (
    typeof theme !== 'string' ||
    !(DAILY_BONUS_CARD_THEMES as readonly string[]).includes(theme)
  ) {
    return null;
  }
  const design: DailyBonusTestDesignInput = {
    designId,
    theme: theme as DailyBonusCardThemeId,
  };
  if (value.characterMediaId !== undefined && value.characterMediaId !== null) {
    if (
      typeof value.characterMediaId !== 'string' ||
      !MEDIA_ID_PATTERN.test(value.characterMediaId)
    ) {
      return null;
    }
    design.characterMediaId = value.characterMediaId;
  }
  if (value.characterMimeType !== undefined && value.characterMimeType !== null) {
    if (typeof value.characterMimeType !== 'string' || value.characterMimeType.length > 128) {
      return null;
    }
    design.characterMimeType = value.characterMimeType;
  }
  if (value.characterByteSize !== undefined && value.characterByteSize !== null) {
    if (
      typeof value.characterByteSize !== 'number' ||
      !Number.isSafeInteger(value.characterByteSize) ||
      value.characterByteSize < 0 ||
      value.characterByteSize > MAX_CHARACTER_BYTE_SIZE
    ) {
      return null;
    }
    design.characterByteSize = value.characterByteSize;
  }
  for (const key of ['focalX', 'focalY'] as const) {
    const entry = value[key];
    if (entry !== undefined) {
      if (typeof entry !== 'number' || !Number.isFinite(entry) || entry < 0 || entry > 1) {
        return null;
      }
      design[key] = entry;
    }
  }
  return design;
}

export function parseDailyBonusTestSendInput(
  value: unknown,
): Omit<DailyBonusTestSendInput, 'deadlineAt'> | null {
  if (!isRecord(value)) return null;
  const channelId = typeof value.channelId === 'string' ? value.channelId.trim() : '';
  if (!DISCORD_ID_PATTERN.test(channelId)) return null;
  const design = parseDesign(value.design);
  if (!design) return null;
  if (value.requestId !== undefined) {
    if (
      typeof value.requestId !== 'string' ||
      !DAILY_BONUS_TEST_SEND_REQUEST_ID_PATTERN.test(value.requestId)
    ) {
      return null;
    }
    return { channelId, design, requestId: value.requestId };
  }
  return { channelId, design };
}

/** デザイン入力をレンダラ・media 取得が使う候補形へ写す。 */
export function toDailyBonusTestCandidate(
  design: DailyBonusTestDesignInput,
): DailyBonusCardCandidateConfig {
  return {
    id: design.designId,
    theme: design.theme,
    designId: design.designId,
    enabled: true,
    published: true,
    characterMediaId: design.characterMediaId ?? null,
    characterMimeType: design.characterMimeType ?? null,
    characterByteSize: design.characterByteSize ?? null,
    ...(design.focalX !== undefined ? { focalX: design.focalX } : {}),
    ...(design.focalY !== undefined ? { focalY: design.focalY } : {}),
  };
}

export type DailyBonusTestSendResult =
  | { status: 'sent'; messageId: string; channelId: string; characterAttached: boolean }
  | { status: 'guild_not_found' }
  | { status: 'channel_not_sendable' }
  | { status: 'channel_conflict' }
  | { status: 'deadline_exceeded' };

export interface DailyBonusTestSendDeps {
  /**
   * キャラ素材の取得 (通常は bonus-card-media 経由の provider)。
   * 取得できない場合 (下書きデザインの素材など) は null を返し、
   * キャラなしで描画する。
   */
  fetchCharacterImage?: (candidate: DailyBonusCardCandidateConfig) => Promise<Buffer | null>;
  /** テスト用の差し替え。未指定なら実レンダラを使う */
  renderCard?: (
    result: ConfirmedDailyBonus,
    candidate: DailyBonusCardCandidateConfig,
    characterImage: Buffer | null,
  ) => Promise<Buffer>;
  now?: () => Date;
}

async function renderTestCard(
  result: ConfirmedDailyBonus,
  candidate: DailyBonusCardCandidateConfig,
  characterImage: Buffer | null,
  deps: DailyBonusTestSendDeps,
): Promise<{ png: Buffer; characterAttached: boolean }> {
  const render =
    deps.renderCard ??
    ((res, cand, image) =>
      renderDailyBonusCard(res, {
        designId: cand.designId,
        theme: cand.theme,
        characterImage: image,
        ...(cand.focalX !== undefined ? { focalX: cand.focalX } : {}),
        ...(cand.focalY !== undefined ? { focalY: cand.focalY } : {}),
      }));
  if (characterImage) {
    try {
      const png = await render(result, candidate, characterImage);
      return { png, characterAttached: true };
    } catch {
      // 破損したキャラ素材では実受取経路は標準カードへ落ちるが、
      // テスト送信では「キャラなしで描画できた」こと自体が有用な
      // 結果なので、キャラなしで一度だけ描き直す。
      const png = await render(result, candidate, null);
      return { png, characterAttached: false };
    }
  }
  const png = await render(result, candidate, null);
  return { png, characterAttached: false };
}

/**
 * 送信済みテスト送信の結果保持期間 (welcome と同じ 10 分)。
 * 同じ requestId のリトライは保持した結果を返して再投稿しない。
 */
const TEST_SEND_RESULT_RETENTION_MS = 10 * 60 * 1000;

const retainedTestSendResults = new Map<
  string,
  { channelId: string; result: DailyBonusTestSendResult; expiresAt: number }
>();
const inFlightTestSends = new Map<
  string,
  { channelId: string; promise: Promise<DailyBonusTestSendResult> }
>();
const uncertainTestSendBindings = new Map<string, { channelId: string; expiresAt: number }>();

type TestSendLookup =
  | { kind: 'result'; result: DailyBonusTestSendResult }
  | { kind: 'pending'; promise: Promise<DailyBonusTestSendResult> }
  | { kind: 'conflict' }
  | { kind: 'miss' };

function lookupTestSend(key: string, channelId: string): TestSendLookup {
  const retained = retainedTestSendResults.get(key);
  if (retained) {
    if (retained.expiresAt > Date.now()) {
      return retained.channelId === channelId
        ? { kind: 'result', result: retained.result }
        : { kind: 'conflict' };
    }
    retainedTestSendResults.delete(key);
  }
  const inFlight = inFlightTestSends.get(key);
  if (inFlight) {
    return inFlight.channelId === channelId
      ? { kind: 'pending', promise: inFlight.promise }
      : { kind: 'conflict' };
  }
  const uncertain = uncertainTestSendBindings.get(key);
  if (uncertain) {
    if (uncertain.expiresAt > Date.now()) {
      return uncertain.channelId === channelId ? { kind: 'miss' } : { kind: 'conflict' };
    }
    uncertainTestSendBindings.delete(key);
  }
  return { kind: 'miss' };
}

/**
 * 冪等リプレイの事前解決 (welcome と同じ方式)。保持済み・実行中の
 * 同一キーがあればその結果を返す。該当が無ければ null。
 */
export async function findDailyBonusTestSendReplay(
  guildId: string,
  requestId: string,
  channelId: string,
): Promise<DailyBonusTestSendResult | null> {
  const lookup = lookupTestSend(`${guildId}:${requestId}`, channelId);
  switch (lookup.kind) {
    case 'result':
      return lookup.result;
    case 'pending':
      return lookup.promise;
    case 'conflict':
      return { status: 'channel_conflict' };
    case 'miss':
      return null;
  }
}

/**
 * 合成データのボーナスカードを指定チャンネルへテスト送信する。
 * requestId がある場合は冪等に振る舞う (welcome と同じ方式)。
 */
export async function sendDailyBonusTestMessage(
  client: Client,
  guildId: string,
  input: DailyBonusTestSendInput,
  deps: DailyBonusTestSendDeps = {},
): Promise<DailyBonusTestSendResult> {
  if (!input.requestId) return executeDailyBonusTestSend(client, guildId, input, deps);

  const key = `${guildId}:${input.requestId}`;
  const lookup = lookupTestSend(key, input.channelId);
  if (lookup.kind === 'result') return lookup.result;
  if (lookup.kind === 'pending') return lookup.promise;
  if (lookup.kind === 'conflict') return { status: 'channel_conflict' };

  let postingStarted = false;
  const promise = executeDailyBonusTestSend(client, guildId, input, deps, () => {
    postingStarted = true;
  });
  inFlightTestSends.set(key, { channelId: input.channelId, promise });
  try {
    const result = await promise;
    if (result.status === 'sent') {
      uncertainTestSendBindings.delete(key);
      pruneRetainedTestSendResults();
      retainedTestSendResults.set(key, {
        channelId: input.channelId,
        result,
        expiresAt: Date.now() + TEST_SEND_RESULT_RETENTION_MS,
      });
    }
    return result;
  } catch (error) {
    if (postingStarted) {
      pruneRetainedTestSendResults();
      uncertainTestSendBindings.set(key, {
        channelId: input.channelId,
        expiresAt: Date.now() + TEST_SEND_RESULT_RETENTION_MS,
      });
    }
    throw error;
  } finally {
    inFlightTestSends.delete(key);
  }
}

function pruneRetainedTestSendResults(): void {
  const now = Date.now();
  for (const [key, entry] of retainedTestSendResults) {
    if (entry.expiresAt <= now) retainedTestSendResults.delete(key);
  }
  for (const [key, entry] of uncertainTestSendBindings) {
    if (entry.expiresAt <= now) uncertainTestSendBindings.delete(key);
  }
}

async function executeDailyBonusTestSend(
  client: Client,
  guildId: string,
  input: DailyBonusTestSendInput,
  deps: DailyBonusTestSendDeps,
  onPostingStarted?: () => void,
): Promise<DailyBonusTestSendResult> {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return { status: 'guild_not_found' };

  let channel: GuildBasedChannel | null;
  try {
    channel = await guild.channels.fetch(input.channelId);
  } catch {
    return { status: 'channel_not_sendable' };
  }
  if (!channel?.isTextBased()) return { status: 'channel_not_sendable' };

  const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
  const permissions = me && 'permissionsFor' in channel ? channel.permissionsFor(me) : null;
  if (
    !permissions?.has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.AttachFiles,
    ])
  ) {
    return { status: 'channel_not_sendable' };
  }

  const candidate = toDailyBonusTestCandidate(input.design);
  let characterImage: Buffer | null = null;
  if (candidate.characterMediaId && deps.fetchCharacterImage) {
    characterImage = await deps.fetchCharacterImage(candidate).catch(() => null);
  }

  const result = buildDailyBonusTestResult(deps.now?.() ?? new Date());
  const { png, characterAttached } = await renderTestCard(result, candidate, characterImage, deps);

  // 送信直前に期限を確認する。期限切れ後に投稿すると、呼び出し側は
  // タイムアウト済みで結果を記録できず、リトライで二重投稿になる。
  if (input.deadlineAt !== undefined && Date.now() > input.deadlineAt) {
    return { status: 'deadline_exceeded' };
  }

  onPostingStarted?.();
  const message = await channel.send({
    content: buildDailyBonusTestContent(),
    allowedMentions: { parse: [] },
    files: [{ attachment: png, name: DAILY_BONUS_TEST_ATTACHMENT_NAME }],
    ...(input.requestId
      ? { nonce: deriveTestSendNonce(guildId, input.requestId), enforceNonce: true }
      : {}),
  });
  return {
    status: 'sent',
    messageId: message.id,
    channelId: channel.id,
    // characterAttached は「今回の試行でキャラ素材を合成できたか」で
    // 判定する (nonce リプレイ時は元のメッセージが返るため、添付の
    // 有無とは別に、呼び出し側へ合成可否を正確に伝える)。
    characterAttached,
  };
}

/** Discord の nonce は25文字以内のため、冪等キーから決定的に導く */
function deriveTestSendNonce(guildId: string, requestId: string): string {
  return createHash('sha256')
    .update(`daily-bonus:${guildId}:${requestId}`)
    .digest('hex')
    .slice(0, 25);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
