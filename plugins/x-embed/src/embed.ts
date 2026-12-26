import type { TweetData, TweetMedia } from './service.js';

export const X_EMBED_COLOR = 0x000000;
export const DELETE_BUTTON_CUSTOM_ID_PREFIX = 'x-embed:delete:';
export const TRANSLATE_BUTTON_CUSTOM_ID_PREFIX = 'x-embed:translate:';
export const MEDIA_BUTTON_CUSTOM_ID_PREFIX = 'x-embed:media:';
export const QUOTE_BUTTON_CUSTOM_ID_PREFIX = 'x-embed:quote:';
export const REMIND_BUTTON_CUSTOM_ID_PREFIX = 'x-embed:remind:';
export const SAVE_BUTTON_CUSTOM_ID_PREFIX = 'x-embed:save:';
export const REMINDER_CHOICE_CUSTOM_ID_PREFIX = 'x-embed:remind-at:';
export const REMINDER_MODAL_CUSTOM_ID_PREFIX = 'x-embed:remind-modal:';
/** モーダル内の日時入力フィールドの custom_id */
export const REMINDER_CUSTOM_TIME_FIELD_ID = 'remind-at-text';
export const MAX_EMBED_IMAGES = 4;

const MAX_DESCRIPTION_LENGTH = 4096;
const MAX_AUTHOR_NAME_LENGTH = 256;
/**
 * Discord の Embed 合計文字数上限 (全 Embed の author/description/footer/fields の合計)。
 * 個別フィールドの切り詰めだけでは複数 Embed 合算で超過し得るため、配列全体で予算管理する。
 */
export const MAX_TOTAL_EMBED_TEXT_LENGTH = 6000;

/** Discord Embed のプレーン表現 (discord.js の EmbedBuilder と同じ形) */
export interface DiscordEmbedPayload {
  /** oEmbed 展開 (Spotify 等) では著者が取得できない場合があるため任意 */
  author?: { name: string; url: string; icon_url?: string };
  title?: string;
  description?: string;
  url: string;
  color: number;
  image?: { url: string };
  fields?: DiscordEmbedField[];
  footer: { text: string };
  timestamp?: string;
}

export interface DiscordEmbedField {
  name: string;
  value: string;
  inline?: boolean;
}

export interface DiscordActionRowPayload {
  type: 1;
  components: Array<{
    type: 2;
    /** Discord ButtonStyle: 1=Primary / 2=Secondary / 4=Danger */
    style: number;
    label: string;
    custom_id: string;
  }>;
}

/**
 * ツイートを Embed 配列へ変換する。
 * 複数画像は「同一URLの複数Embed」で Discord のギャラリー表示にする定石に従い、
 * 最大4枚まで Embed を分ける (動画はサムネイル画像として表示する)。
 * 引用ツイートはインライン表示せず、「引用元を見る」ボタンから
 * 押した人だけに表示する (S6)。
 */
export function buildTweetEmbeds(tweet: TweetData): DiscordEmbedPayload[] {
  const authorName = truncate(
    `${tweet.authorName} (@${tweet.authorScreenName})`,
    MAX_AUTHOR_NAME_LENGTH,
  );
  const footerText = buildFooterText(tweet);
  const images = tweet.media.slice(0, MAX_EMBED_IMAGES);
  const embedCount = Math.max(1, images.length);
  // フィールド (Media情報) はギャラリー表示で重複しないよう先頭の Embed にだけ付ける
  const fields = buildTweetFields(tweet);
  // 合計6000文字の予算配分: 著者・フッター (Embed ごとに重複する分も含む) と
  // フィールドを先に確保し、フィールドだけで予算を超える場合は末尾フィールド
  // の値から切り詰め、残りを本文 (description) に割り当てる
  let fixedTextLength =
    embedCount * (authorName.length + footerText.length) + fieldsTextLength(fields);
  if (fixedTextLength > MAX_TOTAL_EMBED_TEXT_LENGTH) {
    for (
      let index = fields.length - 1;
      index >= 0 && fixedTextLength > MAX_TOTAL_EMBED_TEXT_LENGTH;
      index -= 1
    ) {
      const field = fields[index];
      if (!field) continue;
      const excess = fixedTextLength - MAX_TOTAL_EMBED_TEXT_LENGTH;
      const newValue = truncate(field.value, Math.max(0, field.value.length - excess));
      fixedTextLength -= field.value.length - newValue.length;
      fields[index] = { ...field, value: newValue };
    }
  }
  const descriptionBudget = Math.max(
    0,
    Math.min(MAX_DESCRIPTION_LENGTH, MAX_TOTAL_EMBED_TEXT_LENGTH - fixedTextLength),
  );
  const description = truncate(tweet.text, descriptionBudget);
  const first: DiscordEmbedPayload = {
    author: {
      name: authorName,
      url: tweet.url,
      ...(tweet.authorAvatarUrl ? { icon_url: tweet.authorAvatarUrl } : {}),
    },
    ...(description ? { description } : {}),
    url: tweet.url,
    color: X_EMBED_COLOR,
    footer: { text: footerText },
    ...(tweet.createdAtEpochSeconds !== null
      ? { timestamp: new Date(tweet.createdAtEpochSeconds * 1000).toISOString() }
      : {}),
    ...(fields.length > 0 ? { fields } : {}),
  };
  if (images.length === 0) return [first];
  // 2枚目以降は本文・フィールドを持たせない (同一URLでギャラリー表示になる)
  return images.map((media, index) => ({
    ...(index === 0 ? first : baseWithoutText(first)),
    image: { url: media.imageUrl },
  }));
}

/** ギャラリー2枚目以降用に、本文とフィールドを除いた Embed を返す */
function baseWithoutText(embed: DiscordEmbedPayload): DiscordEmbedPayload {
  const { description: _description, fields: _fields, ...rest } = embed;
  return rest;
}

function fieldsTextLength(fields: DiscordEmbedField[]): number {
  return fields.reduce((sum, field) => sum + field.name.length + field.value.length, 0);
}

/** Embed 配列のテキスト総量 (Discord の合計6000文字上限の対象) */
export function totalEmbedTextLength(embeds: DiscordEmbedPayload[]): number {
  return embeds.reduce(
    (sum, embed) =>
      sum +
      (embed.author?.name.length ?? 0) +
      (embed.title?.length ?? 0) +
      (embed.description?.length ?? 0) +
      embed.footer.text.length +
      fieldsTextLength(embed.fields ?? []),
    0,
  );
}

/** Media count/type のフィールドを組み立てる (引用はボタン経由の表示のため含めない)。 */
export function buildTweetFields(tweet: TweetData): DiscordEmbedField[] {
  const fields: DiscordEmbedField[] = [];
  if (tweet.media.length > 0) {
    fields.push(
      { name: 'Media count', value: String(tweet.media.length), inline: true },
      { name: 'Media type', value: describeMediaTypes(tweet.media), inline: true },
    );
  }
  return fields;
}

const MEDIA_TYPE_LABEL: Record<TweetMedia['type'], string> = {
  photo: 'Image',
  video: 'Video',
  gif: 'GIF',
};

/** 'Image x2, Video x1' のように種別ごとの件数を並べる (ComebackTwitterEmbed の表示に倣う) */
export function describeMediaTypes(media: TweetMedia[]): string {
  const counts = new Map<TweetMedia['type'], number>();
  for (const item of media) counts.set(item.type, (counts.get(item.type) ?? 0) + 1);
  return [...counts.entries()]
    .map(([type, count]) => `${MEDIA_TYPE_LABEL[type]} x${count}`)
    .join(', ');
}

/**
 * 動画/GIF がある場合にインライン再生用リンクを返す。無ければ null。
 * ホストは o.fixupx.com (FxTwitter の旧カード形式) を使う (#1279)。
 * fixupx.com の新カード形式は og:video / twitter:player:stream を含まず
 * Discord で動画プレイヤーが出ないため、両タグを返す旧形式にする。
 * GIF は Fx/Vx とも MP4 として配信される動画メディア (正規化で type='gif')
 * であり、従来どおり再生導線の対象に含める。
 */
export function buildVideoPlaybackUrl(tweet: TweetData): string | null {
  const hasPlayable = tweet.media.some((media) => media.type === 'video' || media.type === 'gif');
  if (!hasPlayable) return null;
  return `https://o.fixupx.com/${tweet.authorScreenName}/status/${tweet.id}`;
}

/** 展開メッセージ本文に併記する動画再生リンク行。対象が無ければ null。 */
export function buildVideoPlaybackContent(tweet: TweetData): string | null {
  const url = buildVideoPlaybackUrl(tweet);
  return url ? `🎬 ${url}` : null;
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

export interface XEmbedButtonParams {
  originalAuthorId: string;
  screenName: string;
  tweetId: string;
  hasMedia: boolean;
  /**
   * 引用元ポストの参照 (引用があり、かつ引用表示が有効な場合だけボタンを付ける)。
   * customId には引用元の screenName / ツイート ID を保持する。
   */
  quote?: { screenName: string; tweetId: string } | null;
  /** 元メッセージ (リンク投稿) の ID。「後で通知」の元メッセージリンク生成に使う */
  sourceMessageId?: string;
  /** 「後で通知」ボタンを表示するか (プラグイン設定 enableReminders) */
  enableReminders?: boolean;
  /**
   * 「あとで見る」保存ボタンを1行目に含めるか (Bot API の env が揃っている場合だけ true)。
   * 保存ボタンの customId には sourceMessageId を使う。
   */
  showSaveButton?: boolean;
}

/**
 * 展開メッセージのボタン行 (1行目)。
 * 並びは [削除 (Danger), 翻訳 (Primary), メディア添付 (Secondary, メディアがある時だけ),
 * あとで見る (Secondary, 保存が有効な時だけ)] で、常時表示のボタンをここに固定する (#1280)。
 * 条件付きボタン (引用元を見る / 後で通知) は2行目 (buildXEmbedSecondaryButtonRow) に分ける。
 * 削除を先頭に置くのは S1 からの並びを維持するため。
 */
export function buildXEmbedButtonRow(params: XEmbedButtonParams): DiscordActionRowPayload {
  const components: DiscordActionRowPayload['components'] = [
    {
      type: 2,
      style: 4,
      label: '削除',
      custom_id: `${DELETE_BUTTON_CUSTOM_ID_PREFIX}${params.originalAuthorId}`,
    },
    {
      type: 2,
      style: 1,
      label: '翻訳',
      custom_id: buildTranslateButtonCustomId(params),
    },
  ];
  if (params.hasMedia) {
    components.push({
      type: 2,
      style: 2,
      label: 'メディア添付',
      custom_id: buildMediaButtonCustomId(params),
    });
  }
  if (params.showSaveButton && params.sourceMessageId) {
    components.push({
      type: 2,
      style: 2,
      label: 'あとで見る',
      custom_id: buildSaveButtonCustomId({
        originalAuthorId: params.originalAuthorId,
        sourceMessageId: params.sourceMessageId,
      }),
    });
  }
  return { type: 1, components };
}

/**
 * 展開メッセージのボタン行 (2行目、#1280)。
 * 並びは [引用元を見る (Secondary, 引用がある時だけ), 後で通知 (Secondary, 有効な時だけ)]。
 * 条件付きボタンだけを集め、どちらも無ければ行自体を出さない (null)。
 */
export function buildXEmbedSecondaryButtonRow(
  params: XEmbedButtonParams,
): DiscordActionRowPayload | null {
  const components: DiscordActionRowPayload['components'] = [];
  if (params.quote) {
    components.push({
      type: 2,
      style: 2,
      label: '引用元を見る',
      custom_id: buildQuoteButtonCustomId(params, params.quote),
    });
  }
  if (params.enableReminders && params.sourceMessageId) {
    components.push({
      type: 2,
      style: 2,
      label: '後で通知',
      custom_id: buildRemindButtonCustomId({ ...params, sourceMessageId: params.sourceMessageId }),
    });
  }
  return components.length > 0 ? { type: 1, components } : null;
}

export function buildTranslateButtonCustomId(
  params: Pick<XEmbedButtonParams, 'originalAuthorId' | 'screenName' | 'tweetId'>,
): string {
  return `${TRANSLATE_BUTTON_CUSTOM_ID_PREFIX}${params.originalAuthorId}:${params.screenName}:${params.tweetId}`;
}

export function buildMediaButtonCustomId(
  params: Pick<XEmbedButtonParams, 'originalAuthorId' | 'screenName' | 'tweetId'>,
): string {
  return `${MEDIA_BUTTON_CUSTOM_ID_PREFIX}${params.originalAuthorId}:${params.screenName}:${params.tweetId}`;
}

export function buildQuoteButtonCustomId(
  params: Pick<XEmbedButtonParams, 'originalAuthorId'>,
  quote: { screenName: string; tweetId: string },
): string {
  return `${QUOTE_BUTTON_CUSTOM_ID_PREFIX}${params.originalAuthorId}:${quote.screenName}:${quote.tweetId}`;
}

export function buildRemindButtonCustomId(
  params: Pick<XEmbedButtonParams, 'originalAuthorId' | 'screenName' | 'tweetId'> & {
    sourceMessageId: string;
  },
): string {
  return `${REMIND_BUTTON_CUSTOM_ID_PREFIX}${params.originalAuthorId}:${params.screenName}:${params.tweetId}:${params.sourceMessageId}`;
}

export function buildSaveButtonCustomId(
  params: Pick<XEmbedButtonParams, 'originalAuthorId'> & { sourceMessageId: string },
): string {
  return `${SAVE_BUTTON_CUSTOM_ID_PREFIX}${params.originalAuthorId}:${params.sourceMessageId}`;
}

/**
 * 「あとで見る」保存ボタンだけの行 (S3)。X 展開では保存ボタンを1行目に
 * 統合するため (buildXEmbedButtonRow の showSaveButton)、この行は
 * oEmbed / API 展開 (削除ボタンのみの行と組み合わせる) 専用になった。
 * 保存先は押した本人のポータルライブラリで、権限チェックはない
 * (誰が押しても「押した本人」の保存になる)。保存対象の URL とタイトルは
 * customId に載せず、押下時に展開メッセージ自身の Embed から読む
 * (Bot 再起動後も古い展開メッセージから保存できるようにするため)。
 */
export function buildSaveButtonRow(
  params: Pick<XEmbedButtonParams, 'originalAuthorId'> & { sourceMessageId: string },
): DiscordActionRowPayload {
  return {
    type: 1,
    components: [
      {
        type: 2,
        style: 2,
        label: 'あとで見る',
        custom_id: buildSaveButtonCustomId(params),
      },
    ],
  };
}

export type XEmbedButtonAction = 'delete' | 'translate' | 'media' | 'quote' | 'remind' | 'save';

export interface ParsedXEmbedButtonCustomId {
  action: XEmbedButtonAction;
  originalAuthorId: string;
  /** translate / media / quote / remind のときのみ (再取得に使う。quote では引用元の値) */
  screenName: string | null;
  tweetId: string | null;
  /** remind / save のときのみ (元メッセージの参照に使う) */
  sourceMessageId: string | null;
}

/** x-embed のボタン customId を解析する。形式が違えば null */
export function parseXEmbedButtonCustomId(customId: string): ParsedXEmbedButtonCustomId | null {
  const deleteAuthorId = parseDeleteButtonCustomId(customId);
  if (deleteAuthorId) {
    return {
      action: 'delete',
      originalAuthorId: deleteAuthorId,
      screenName: null,
      tweetId: null,
      sourceMessageId: null,
    };
  }
  if (customId.startsWith(SAVE_BUTTON_CUSTOM_ID_PREFIX)) {
    const parts = customId.slice(SAVE_BUTTON_CUSTOM_ID_PREFIX.length).split(':');
    if (parts.length !== 2) return null;
    const [originalAuthorId, sourceMessageId] = parts as [string, string];
    if (!/^\d{1,20}$/.test(originalAuthorId)) return null;
    if (!/^\d{1,20}$/.test(sourceMessageId)) return null;
    return { action: 'save', originalAuthorId, screenName: null, tweetId: null, sourceMessageId };
  }
  if (customId.startsWith(REMIND_BUTTON_CUSTOM_ID_PREFIX)) {
    const parts = customId.slice(REMIND_BUTTON_CUSTOM_ID_PREFIX.length).split(':');
    if (parts.length !== 4) return null;
    const [originalAuthorId, screenName, tweetId, sourceMessageId] = parts as [
      string,
      string,
      string,
      string,
    ];
    if (!/^\d{1,20}$/.test(originalAuthorId)) return null;
    if (!/^[A-Za-z0-9_]{1,15}$/.test(screenName)) return null;
    if (!/^\d{1,25}$/.test(tweetId)) return null;
    if (!/^\d{1,20}$/.test(sourceMessageId)) return null;
    return { action: 'remind', originalAuthorId, screenName, tweetId, sourceMessageId };
  }
  for (const [prefix, action] of [
    [TRANSLATE_BUTTON_CUSTOM_ID_PREFIX, 'translate'],
    [MEDIA_BUTTON_CUSTOM_ID_PREFIX, 'media'],
    [QUOTE_BUTTON_CUSTOM_ID_PREFIX, 'quote'],
  ] as const) {
    if (!customId.startsWith(prefix)) continue;
    const parts = customId.slice(prefix.length).split(':');
    if (parts.length !== 3) return null;
    const [originalAuthorId, screenName, tweetId] = parts as [string, string, string];
    if (!/^\d{1,20}$/.test(originalAuthorId)) return null;
    if (!/^[A-Za-z0-9_]{1,15}$/.test(screenName)) return null;
    if (!/^\d{1,25}$/.test(tweetId)) return null;
    return { action, originalAuthorId, screenName, tweetId, sourceMessageId: null };
  }
  return null;
}

export type ReminderChoice = '1h' | '21' | 'custom';

export interface ParsedReminderChoiceCustomId {
  choice: ReminderChoice;
  /** 「後で通知」ボタン押下時に発行した保留セレクションのトークン */
  token: string;
}

/**
 * 時刻選択ボタン (ephemeral) の行。[1時間後] [今日21時] [日時を指定]。
 * 選択肢はトークンで保留セレクションと紐づく (対象ツイート等の情報は customId に載せない)。
 */
export function buildReminderChoiceRow(token: string): DiscordActionRowPayload {
  return {
    type: 1,
    components: [
      {
        type: 2,
        style: 1,
        label: '1時間後',
        custom_id: `${REMINDER_CHOICE_CUSTOM_ID_PREFIX}1h:${token}`,
      },
      {
        type: 2,
        style: 1,
        label: '今日21時',
        custom_id: `${REMINDER_CHOICE_CUSTOM_ID_PREFIX}21:${token}`,
      },
      {
        type: 2,
        style: 2,
        label: '日時を指定',
        custom_id: `${REMINDER_CHOICE_CUSTOM_ID_PREFIX}custom:${token}`,
      },
    ],
  };
}

/** 時刻選択ボタンの customId を解析する。形式が違えば null */
export function parseReminderChoiceCustomId(customId: string): ParsedReminderChoiceCustomId | null {
  if (!customId.startsWith(REMINDER_CHOICE_CUSTOM_ID_PREFIX)) return null;
  const rest = customId.slice(REMINDER_CHOICE_CUSTOM_ID_PREFIX.length);
  const separatorIndex = rest.indexOf(':');
  if (separatorIndex < 0) return null;
  const choice = rest.slice(0, separatorIndex);
  const token = rest.slice(separatorIndex + 1);
  if (choice !== '1h' && choice !== '21' && choice !== 'custom') return null;
  if (!/^[A-Za-z0-9-]{1,64}$/.test(token)) return null;
  return { choice, token };
}

/** Discord モーダルのプレーン表現 (discord.js の ModalBuilder と同じ形) */
export interface DiscordModalPayload {
  custom_id: string;
  title: string;
  components: Array<{
    type: 1;
    components: Array<{
      type: 4;
      custom_id: string;
      label: string;
      style: 1;
      placeholder?: string;
      required: boolean;
    }>;
  }>;
}

/** 「日時を指定」モーダル。日時は JST として解釈する */
export function buildReminderCustomTimeModal(token: string): DiscordModalPayload {
  return {
    custom_id: `${REMINDER_MODAL_CUSTOM_ID_PREFIX}${token}`,
    title: '後で通知する日時を指定',
    components: [
      {
        type: 1,
        components: [
          {
            type: 4,
            custom_id: REMINDER_CUSTOM_TIME_FIELD_ID,
            label: '通知する日時 (日本時間)',
            style: 1,
            placeholder: '2026/12/25 21:00',
            required: true,
          },
        ],
      },
    ],
  };
}

/** モーダル送信の customId からトークンを取り出す。形式が違えば null */
export function parseReminderModalCustomId(customId: string): string | null {
  if (!customId.startsWith(REMINDER_MODAL_CUSTOM_ID_PREFIX)) return null;
  const token = customId.slice(REMINDER_MODAL_CUSTOM_ID_PREFIX.length);
  return /^[A-Za-z0-9-]{1,64}$/.test(token) ? token : null;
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
  if (maxLength <= 0) return '';
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength - 1)}…`;
}
