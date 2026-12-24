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
}

export type OnboardingWelcomeTestSendResult =
  | { status: 'sent'; messageId: string; channelId: string; cardAttached: boolean }
  | { status: 'guild_not_found' }
  | { status: 'channel_not_sendable' }
  | { status: 'plugin_not_enabled' }
  | { status: 'deadline_exceeded' };

const DISCORD_ID_PATTERN = /^\d+$/;

export function parseOnboardingWelcomeTestSendInput(
  value: unknown,
): OnboardingWelcomeTestSendInput | null {
  if (!isRecord(value)) return null;
  const channelId = typeof value.channelId === 'string' ? value.channelId.trim() : '';
  if (!DISCORD_ID_PATTERN.test(channelId)) return null;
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
 * 現在保存されている設定でテスト送信する。プラグイン有効判定は
 * 呼び出し側 (bot.ts) が config を読み込んで済ませる前提で、ここは
 * config.enabled === false を plugin_not_enabled として弾く。
 * カード生成に失敗した場合は実参加時と同様にテキストのみで投稿し、
 * cardAttached: false を返す。
 */
export async function sendOnboardingWelcomeTestMessage(
  client: Client,
  guildId: string,
  input: { channelId: string; config: OnboardingConfig; deadlineAt?: number },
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
  let cardAttached = false;
  // ファイル添付には AttachFiles 権限が要る。無いチャンネルでは
  // 送信自体が失敗して 503 になるため、生成失敗時と同じく
  // テキストのみ (cardAttached: false) へフォールバックする。
  if (config.welcomeCardEnabled && permissions.has(PermissionFlagsBits.AttachFiles)) {
    try {
      const card = await renderWelcomeCard({
        username: WELCOME_TEST_DUMMY_USERNAME,
        memberCount: guild.memberCount,
        avatarUrl: null,
        backgroundPreset: config.welcomeCardBackgroundPreset,
        backgroundUrl: config.welcomeCardBackgroundUrl,
      });
      files = [{ attachment: card, name: 'welcome-card.png' }];
      cardAttached = true;
    } catch {
      files = undefined;
    }
  }

  // 送信直前に期限を確認する。期限切れ後に投稿すると、呼び出し側は
  // タイムアウト済みで結果を記録できず、リトライで二重投稿になる。
  if (input.deadlineAt !== undefined && Date.now() > input.deadlineAt) {
    return { status: 'deadline_exceeded' };
  }

  const message = await channel.send({
    content,
    allowedMentions: { parse: [] },
    ...(files ? { files } : {}),
  });
  return { status: 'sent', messageId: message.id, channelId: channel.id, cardAttached };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
