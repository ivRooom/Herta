import { createHash } from 'node:crypto';
import { ChannelType, PermissionFlagsBits, type Client, type GuildBasedChannel } from 'discord.js';
import {
  normalizeOnboardingConfig,
  renderOnboardingMessage,
  type OnboardingConfig,
} from '../plugins/onboarding.js';
import { renderWelcomeCard } from '../plugins/welcome-card.js';

/**
 * Onboarding ウェルカム設定の Bot 内部 API (Herta #1250) 用ロジック。
 * 呼び出し元は apps/api の Admin Onboarding API で、health/server.ts
 * の /internal/guilds/:guildId/onboarding/* から Bearer 認証
 * (BOT_INTERNAL_API_SECRET) 経由で呼ばれる。Studio の Message
 * Studio 送信・誕生日手動配信と同じ Bot 連携方式。
 *
 * テスト送信は実参加時と同じレンダリング部品
 * (renderOnboardingMessage / renderWelcomeCard) を使うが、本文・
 * カードとも実在メンバーを一切使わないダミー表示にし、本文の
 * 先頭に【テスト送信】を付ける。
 */

export const WELCOME_TEST_DUMMY_USERNAME = 'テストユーザー';
export const WELCOME_TEST_PREFIX = '【テスト送信】';

export interface OnboardingWelcomeChannelItem {
  id: string;
  name: string;
}

export interface OnboardingWelcomeTestSendInput {
  channelId: string;
  /**
   * 呼び出し側 (health route) が付けた送信期限 (epoch ms)。
   * チャンネル取得やカード生成が長引いて期限を過ぎたら、呼び出し側は
   * 既に応答を諦めているため投稿せず deadline_exceeded を返す
   * (監査の無い投稿と、リトライによる二重投稿を防ぐ)。
   */
  deadlineAt?: number;
  /**
   * 冪等キー。呼び出し側 (apps/api) が発行し、リトライでは同じ値が
   * 届く前提。送信済みのキーは結果を保持し、再送せずに保持した
   * 結果を返す (gateway のタイムアウト等で「Discord には届いたが
   * 呼び出し側は失敗と見た」ケースのリトライ二重投稿を防ぐ)。
   */
  requestId?: string;
}

/** requestId として受け付ける形式 (apps/api 側と同じ規則) */
export const WELCOME_TEST_SEND_REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export type OnboardingWelcomeTestSendResult =
  | { status: 'sent'; messageId: string; channelId: string; cardAttached: boolean }
  | { status: 'guild_not_found' }
  | { status: 'channel_not_sendable' }
  | { status: 'plugin_not_enabled' }
  | { status: 'channel_conflict' }
  | { status: 'deadline_exceeded' };

const DISCORD_ID_PATTERN = /^\d+$/;

export function parseOnboardingWelcomeTestSendInput(
  value: unknown,
): OnboardingWelcomeTestSendInput | null {
  if (!isRecord(value)) return null;
  const channelId = typeof value.channelId === 'string' ? value.channelId.trim() : '';
  if (!DISCORD_ID_PATTERN.test(channelId)) return null;
  if (value.requestId !== undefined) {
    if (
      typeof value.requestId !== 'string' ||
      !WELCOME_TEST_SEND_REQUEST_ID_PATTERN.test(value.requestId)
    ) {
      return null;
    }
    return { channelId, requestId: value.requestId };
  }
  return { channelId };
}

/**
 * テスト送信用の本文を組み立てる。{user} / {username} はテンプレート
 * 段階でダミー表示名へ置換するため、実メンバーへのメンションは
 * 生成されない (renderOnboardingMessage の {user} 置換は <@id> を
 * 作るが、置換済みテンプレートには {user} が残らない)。
 */
export function buildOnboardingWelcomeTestContent(
  config: OnboardingConfig,
  values: { serverName: string; memberCount: number },
): string {
  const template = config.welcomeMessage
    .split('{user}')
    .join(WELCOME_TEST_DUMMY_USERNAME)
    .split('{username}')
    .join(WELCOME_TEST_DUMMY_USERNAME);
  const rendered = renderOnboardingMessage(template, {
    userId: '0',
    username: WELCOME_TEST_DUMMY_USERNAME,
    serverName: values.serverName,
    memberCount: values.memberCount,
  });
  return `${WELCOME_TEST_PREFIX}\n${rendered}`;
}

export interface OnboardingWelcomeChannelCandidate {
  id: string;
  name: string;
  kind: 'text' | 'announcement' | 'other';
  position: number;
  viewable: boolean;
  sendable: boolean;
}

/** picker 用: Bot が閲覧・投稿できるテキスト系チャンネルだけを位置順に並べる */
export function toOnboardingWelcomeChannelItems(
  candidates: OnboardingWelcomeChannelCandidate[],
): OnboardingWelcomeChannelItem[] {
  return candidates
    .filter(
      (channel) =>
        (channel.kind === 'text' || channel.kind === 'announcement') &&
        channel.viewable &&
        channel.sendable,
    )
    .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name, 'ja'))
    .map((channel) => ({ id: channel.id, name: channel.name }));
}

export async function listOnboardingWelcomeChannels(
  client: Client,
  guildId: string,
): Promise<OnboardingWelcomeChannelItem[] | null> {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return null;

  const [channels, me] = await Promise.all([
    guild.channels.fetch(),
    guild.members.me ? Promise.resolve(guild.members.me) : guild.members.fetchMe(),
  ]);

  const candidates: OnboardingWelcomeChannelCandidate[] = [];
  for (const channel of channels.values()) {
    if (!channel) continue;
    const permissions = 'permissionsFor' in channel ? channel.permissionsFor(me) : null;
    candidates.push({
      id: channel.id,
      name: channel.name,
      kind:
        channel.type === ChannelType.GuildText
          ? 'text'
          : channel.type === ChannelType.GuildAnnouncement
            ? 'announcement'
            : 'other',
      position: 'rawPosition' in channel ? channel.rawPosition : 0,
      viewable: permissions?.has(PermissionFlagsBits.ViewChannel) ?? false,
      sendable: permissions?.has(PermissionFlagsBits.SendMessages) ?? false,
    });
  }
  return toOnboardingWelcomeChannelItems(candidates);
}

/**
 * 送信済みテスト送信の結果保持期間。この間に同じ requestId が
 * 再度届いたら、投稿済みメッセージの結果をそのまま返す。
 * gateway の打ち切り (30秒) を跨いだ手動リトライを吸収する長さ。
 */
const TEST_SEND_RESULT_RETENTION_MS = 10 * 60 * 1000;

/**
 * 保持・実行中エントリは投稿先 channelId と一緒に記録する。冪等
 * キーは「1つの論理送信」を指すため、同じキーで別のチャンネルが
 * 指定されたら保持結果を流用せず channel_conflict を返す (別
 * チャンネルへ投稿されたことにされてしまうのを防ぐ)。
 */
const retainedTestSendResults = new Map<
  string,
  { channelId: string; result: OnboardingWelcomeTestSendResult; expiresAt: number }
>();
const inFlightTestSends = new Map<
  string,
  { channelId: string; promise: Promise<OnboardingWelcomeTestSendResult> }
>();
/**
 * 投稿開始後に応答が失われるなどして結果が不明になった送信の
 * チャンネル束縛。結果が保持されないため、この束縛だけが
 * 「同じキーで別のチャンネル」へのリトライを channel_conflict
 * として拒否する根拠になる。同チャンネルへのリトライは束縛では
 * 止めず、新規送信として nonce の冪等化に委ねる (Discord が
 * 既存メッセージを返す)。投稿前の失敗は束縛を作らないため、
 * どのチャンネルへも再試行できる。
 */
const uncertainTestSendBindings = new Map<string, { channelId: string; expiresAt: number }>();

type TestSendLookup =
  | { kind: 'result'; result: OnboardingWelcomeTestSendResult }
  | { kind: 'pending'; promise: Promise<OnboardingWelcomeTestSendResult> }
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
      // 結果不明の送信がある間は別チャンネルへの付け替えを拒否する。
      // 同チャンネルは miss として通し、nonce で既存メッセージへ寄せる。
      return uncertain.channelId === channelId ? { kind: 'miss' } : { kind: 'conflict' };
    }
    uncertainTestSendBindings.delete(key);
  }
  return { kind: 'miss' };
}

/**
 * 冪等リプレイの事前解決。保持済み・実行中の同一キーがあれば、
 * その結果 (実行中ならその完了) を返す。呼び出し側 (bot.ts) が
 * 保存済み設定の読込・有効判定より前にこれを確認することで、
 * 送信後にプラグインが無効化されたり DB 読込が失敗したりしても、
 * 投稿済みメッセージの結果をリトライへ返せる。該当が無ければ
 * null (新規送信として処理する)。
 */
export async function findOnboardingWelcomeTestSendReplay(
  guildId: string,
  requestId: string,
  channelId: string,
): Promise<OnboardingWelcomeTestSendResult | null> {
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
 * 現在保存されている設定でテスト送信する。requestId が指定された
 * 場合は冪等に振る舞う: 実行中の同一キーは同じ送信へ合流し、
 * 送信済みの同一キーは保持した結果を返して再投稿しない。
 * requestId が無い場合は従来どおり毎回送信する。
 */
export async function sendOnboardingWelcomeTestMessage(
  client: Client,
  guildId: string,
  input: {
    channelId: string;
    config: OnboardingConfig;
    deadlineAt?: number;
    requestId?: string;
  },
): Promise<OnboardingWelcomeTestSendResult> {
  if (!input.requestId) return executeOnboardingWelcomeTestSend(client, guildId, input);

  const key = `${guildId}:${input.requestId}`;
  const lookup = lookupTestSend(key, input.channelId);
  if (lookup.kind === 'result') return lookup.result;
  if (lookup.kind === 'pending') return lookup.promise;
  if (lookup.kind === 'conflict') return { status: 'channel_conflict' };

  let postingStarted = false;
  const promise = executeOnboardingWelcomeTestSend(client, guildId, {
    ...input,
    onPostingStarted: () => {
      postingStarted = true;
    },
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
    // 投稿開始後の例外は「Discord に届いたが応答を失った」可能性を
    // 否定できない。結果は保持できないため、期限付きのチャンネル
    // 束縛だけを残し、別チャンネルへのリトライを conflict として
    // 拒否できるようにする。投稿前の例外では束縛を作らない。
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

/**
 * テスト送信の実処理。プラグイン有効判定は呼び出し側 (bot.ts) が
 * config を読み込んで済ませる前提で、ここは config.enabled ===
 * false を plugin_not_enabled として弾く。カード生成に失敗した
 * 場合は実参加時と同様にテキストのみで投稿し、
 * cardAttached: false を返す。
 */
async function executeOnboardingWelcomeTestSend(
  client: Client,
  guildId: string,
  input: {
    channelId: string;
    config: OnboardingConfig;
    deadlineAt?: number;
    requestId?: string;
    /**
     * channel.send を呼び出す直前に通知する。呼び出し側はこれを
     * 「投稿が始まった」印として使い、以降の例外を結果不明として
     * 扱う (それ以前の例外は投稿されていないことが確実)。
     */
    onPostingStarted?: () => void;
  },
): Promise<OnboardingWelcomeTestSendResult> {
  const config = normalizeOnboardingConfig(input.config);
  if (!config.enabled) return { status: 'plugin_not_enabled' };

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
  if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
    return { status: 'channel_not_sendable' };
  }

  const content = buildOnboardingWelcomeTestContent(config, {
    serverName: guild.name,
    memberCount: guild.memberCount,
  });

  let files: { attachment: Buffer; name: string }[] | undefined;
  // ファイル添付には AttachFiles 権限が要る。無いチャンネルでは
  // 送信自体が失敗して 503 になるため、生成失敗時と同じく
  // テキストのみへフォールバックする。
  if (config.welcomeCardEnabled && permissions.has(PermissionFlagsBits.AttachFiles)) {
    try {
      const card = await renderWelcomeCard({
        username: WELCOME_TEST_DUMMY_USERNAME,
        memberCount: guild.memberCount,
        avatarUrl: null,
        backgroundPreset: config.welcomeCardBackgroundPreset,
        backgroundUrl: config.welcomeCardBackgroundUrl,
        tagline: config.welcomeCardTagline,
        joinedDate: new Date(),
      });
      files = [{ attachment: card, name: 'welcome-card.png' }];
    } catch {
      files = undefined;
    }
  }

  // 送信直前に期限を確認する。期限切れ後に投稿すると、呼び出し側は
  // タイムアウト済みで結果を記録できず、リトライで二重投稿になる。
  if (input.deadlineAt !== undefined && Date.now() > input.deadlineAt) {
    return { status: 'deadline_exceeded' };
  }

  input.onPostingStarted?.();
  const message = await channel.send({
    content,
    allowedMentions: { parse: [] },
    ...(files ? { files } : {}),
    // requestId がある場合は Discord の nonce で冪等化する。POST が
    // 開始された後に応答が失われて送信が例外になると、結果が不明な
    // まま保持対象から外れるが、同じ requestId のリトライは同じ
    // nonce で送るため、Discord 側が既存メッセージを返して二重
    // 投稿を防ぐ (enforceNonce)。
    ...(input.requestId
      ? { nonce: deriveTestSendNonce(guildId, input.requestId), enforceNonce: true }
      : {}),
  });
  // cardAttached は今回の試行が用意したファイルではなく、Discord が
  // 返したメッセージ自体の添付で判定する。nonce リプレイでは元の
  // メッセージが返るため、リトライ側の生成可否と実際の添付が
  // 食い違うことがある (カード無効→有効、またはその逆の変更後)。
  return {
    status: 'sent',
    messageId: message.id,
    channelId: channel.id,
    cardAttached: message.attachments.size > 0,
  };
}

/** Discord の nonce は25文字以内のため、冪等キーから決定的に導く */
function deriveTestSendNonce(guildId: string, requestId: string): string {
  return createHash('sha256').update(`${guildId}:${requestId}`).digest('hex').slice(0, 25);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
