import type { TweetData } from './service.js';

export const X_EMBED_COLOR = 0x000000;
export const DELETE_BUTTON_CUSTOM_ID_PREFIX = 'x-embed:delete:';
export const MAX_EMBED_IMAGES = 4;

const MAX_DESCRIPTION_LENGTH = 4096;
const MAX_AUTHOR_NAME_LENGTH = 256;

/** Discord Embed のプレーン表現 (discord.js の EmbedBuilder と同じ形) */
export interface DiscordEmbedPayload {
  author: { name: string; url: string; icon_url?: string };
  description?: string;
  url: string;
  color: number;
  image?: { url: string };
  footer: { text: string };
  timestamp?: string;
}

export interface DiscordActionRowPayload {
  type: 1;
  components: Array<{
    type: 2;
    style: 4;
    label: string;
    custom_id: string;
  }>;
}

/**
 * ツイートを Embed 配列へ変換する。
 * 複数画像は「同一URLの複数Embed」で Discord のギャラリー表示にする定石に従い、
 * 最大4枚まで Embed を分ける (動画はサムネイル画像として表示する)。
 */
export function buildTweetEmbeds(tweet: TweetData): DiscordEmbedPayload[] {
  const base: DiscordEmbedPayload = {
    author: {
      name: truncate(`${tweet.authorName} (@${tweet.authorScreenName})`, MAX_AUTHOR_NAME_LENGTH),
      url: tweet.url,
      ...(tweet.authorAvatarUrl ? { icon_url: tweet.authorAvatarUrl } : {}),
    },
    description: truncate(tweet.text, MAX_DESCRIPTION_LENGTH),
    url: tweet.url,
    color: X_EMBED_COLOR,
    footer: { text: buildFooterText(tweet) },
    ...(tweet.createdAtEpochSeconds !== null
      ? { timestamp: new Date(tweet.createdAtEpochSeconds * 1000).toISOString() }
      : {}),
  };
  const images = tweet.media.slice(0, MAX_EMBED_IMAGES);
  if (images.length === 0) return [base];
  return images.map((media) => ({ ...base, image: { url: media.imageUrl } }));
}

export function buildFooterText(tweet: TweetData): string {
  const parts = [
    `❤️ ${formatCount(tweet.likes)}`,
    `🔁 ${formatCount(tweet.reposts)}`,
    `💬 ${formatCount(tweet.replies)}`,
  ];
  if (tweet.views !== null) parts.push(`👁 ${formatCount(tweet.views)}`);
  return parts.join(' · ');
}

/** 1234 → '1.2K' のように Discord 表示向けへ丸める */
export function formatCount(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0';
  const floored = Math.floor(value);
  if (floored < 1000) return String(floored);
  if (floored < 1_000_000) return `${trimDecimal(floored / 1000)}K`;
  return `${trimDecimal(floored / 1_000_000)}M`;
}

export function buildDeleteButtonRow(originalAuthorId: string): DiscordActionRowPayload {
  return {
    type: 1,
    components: [
      {
        type: 2,
        style: 4,
        label: '削除',
        custom_id: `${DELETE_BUTTON_CUSTOM_ID_PREFIX}${originalAuthorId}`,
      },
    ],
  };
}

/** customId から元投稿者のIDを取り出す。形式が違えば null */
export function parseDeleteButtonCustomId(customId: string): string | null {
  if (!customId.startsWith(DELETE_BUTTON_CUSTOM_ID_PREFIX)) return null;
  const authorId = customId.slice(DELETE_BUTTON_CUSTOM_ID_PREFIX.length);
  return /^\d{1,20}$/.test(authorId) ? authorId : null;
}

/** 展開を削除できるのは元投稿者本人かメッセージ管理権限者だけ */
export function canDeleteExpansion(input: {
  requesterId: string;
  originalAuthorId: string;
  canManageMessages: boolean;
}): boolean {
  return input.requesterId === input.originalAuthorId || input.canManageMessages;
}

function trimDecimal(value: number): string {
  const fixed = value.toFixed(1);
  return fixed.endsWith('.0') ? fixed.slice(0, -2) : fixed;
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength - 1)}…`;
}
