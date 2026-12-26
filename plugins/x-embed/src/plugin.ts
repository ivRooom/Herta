import { randomUUID } from 'node:crypto';
import { definePlugin } from '@herta/plugin-sdk';
import type { PluginEventHandler, PluginRuntimeContext } from '@herta/plugin-sdk';
import {
  isChannelAllowed,
  isNativeEmbedPreserved,
  normalizeXEmbedConfig,
  type XEmbedConfig,
} from './config.js';
import {
  REMINDER_CUSTOM_TIME_FIELD_ID,
  buildDeleteButtonRow,
  buildReminderChoiceRow,
  buildReminderCustomTimeModal,
  buildSaveButtonRow,
  buildTweetEmbeds,
  buildVideoPlaybackContent,
  buildXEmbedButtonRow,
  buildXEmbedSecondaryButtonRow,
  canDeleteExpansion,
  parseReminderChoiceCustomId,
  parseReminderModalCustomId,
  parseXEmbedButtonCustomId,
  type DiscordActionRowPayload,
  type DiscordEmbedPayload,
  type DiscordModalPayload,
  type ParsedReminderChoiceCustomId,
  type ParsedXEmbedButtonCustomId,
} from './embed.js';
import {
  computeRemindAt,
  createXEmbedReminderStore,
  formatRemindAtJst,
  parseCustomRemindAt,
  processDueReminders,
  type XEmbedReminderPrismaClient,
  type XEmbedReminderStore,
} from './reminders.js';
import { extractTweetRefs, type TweetRef } from './extract.js';
import { xEmbedManifest } from './manifest.js';
import { downloadMediaFile, type DownloadMediaResult } from './media.js';
import {
  buildOEmbedEmbed,
  buildPlaybackCompanionContent,
  extractOEmbedRefs,
  fetchOEmbed,
  type OEmbedData,
  type OEmbedRef,
} from './oembed.js';
import {
  buildApiEmbed,
  extractApiRefs,
  fetchApiData,
  type ApiRef,
  type LinkEmbedData,
} from './providers.js';
import {
  formatSaveLinkMessage,
  resolveSavedLinksApiConfig,
  saveLinkViaBotApi,
  type SaveLinkInput,
  type SaveLinkResult,
  type SavedLinksApiConfig,
} from './saved-links.js';
import { fetchTweet, type TweetData, type TweetMedia } from './service.js';
import { isJapaneseLanguage, translateText, type TranslateResult } from './translate.js';

const EPHEMERAL_FLAG = 64;
const MANAGE_MESSAGES_PERMISSION = 8192n;
/** 翻訳・メディア添付・引用元表示ボタンの連打抑止 (ユーザ単位) */
export const BUTTON_COOLDOWN_MS = 5000;
const MAX_TRANSLATION_MESSAGE_LENGTH = 1900;
const MAX_MEDIA_FILES_PER_POST = 4;
/**
 * 1メッセージあたりの取得試行回数の上限 (X / oEmbed / 公開 API 合算)。
 * 成功数の上限 (maxEmbedsPerMessage) とは別枠で持つ。取得失敗は成功枠を消費しないため、
 * 失敗するリンクが大量にあるメッセージでも試行回数で打ち止めになり、
 * 後続リンクや後続のメッセージハンドラを無制限に待たせない。
 */
export const MAX_FETCH_ATTEMPTS_PER_MESSAGE = 6;

interface XEmbedFilePayload {
  attachment: Uint8Array;
  name: string;
}

interface XEmbedReplyOptions {
  content?: string;
  embeds: DiscordEmbedPayload[];
  components?: DiscordActionRowPayload[];
  allowedMentions: { parse: [] };
}

interface XEmbedMessage {
  id: string;
  guildId: string | null;
  channelId: string;
  content: string;
  webhookId?: string | null;
  system?: boolean;
  author: { id: string; bot: boolean };
  suppressEmbeds(suppress?: boolean): Promise<unknown>;
  reply(options: XEmbedReplyOptions): Promise<unknown>;
}

interface XEmbedInteractionReplyOptions {
  content?: string;
  embeds?: DiscordEmbedPayload[];
  files?: XEmbedFilePayload[];
  components?: DiscordActionRowPayload[];
  flags?: number;
  allowedMentions: { parse: [] };
}

interface XEmbedComponentInteraction {
  guildId: string | null;
  channelId?: string | null;
  customId?: string;
  user: { id: string };
  memberPermissions?: { has(permission: bigint): boolean } | null;
  member?: { permissions?: { has(permission: bigint): boolean } | null } | null;
  message: {
    channelId?: string;
    /** 「あとで見るに保存」で保存対象 (URL / タイトル) を読むために使う */
    embeds?: Array<{ url?: string | null; title?: string | null }>;
    delete(): Promise<unknown>;
  };
  isButton?(): boolean;
  isModalSubmit?(): boolean;
  /** discord.js の Interaction の応答状態 (defer 済みかどうかで後続の応答方法が変わる) */
  deferred?: boolean;
  replied?: boolean;
  reply(options: XEmbedInteractionReplyOptions): Promise<unknown>;
  deferReply?(options?: { flags?: number }): Promise<unknown>;
  followUp?(options: XEmbedInteractionReplyOptions): Promise<unknown>;
  showModal?(modal: DiscordModalPayload): Promise<unknown>;
  fields?: { getTextInputValue(id: string): string };
}

/** DM 送信に使う Discord クライアントの最小構造 (discord.js Client の users.fetch → send) */
export interface XEmbedDiscordClient {
  users: {
    fetch(userId: string): Promise<{
      send(options: { content: string; allowedMentions: { parse: [] } }): Promise<unknown>;
    }>;
  };
}

type XEmbedRuntimeContext = PluginRuntimeContext<
  XEmbedConfig,
  XEmbedDiscordClient,
  XEmbedReminderPrismaClient
>;

export interface XEmbedDependencies {
  fetchTweet?: (ref: TweetRef) => Promise<TweetData | null>;
  fetchOEmbed?: (ref: OEmbedRef) => Promise<OEmbedData | null>;
  fetchApiData?: (ref: ApiRef) => Promise<LinkEmbedData | null>;
  translateText?: (text: string) => Promise<TranslateResult | null>;
  downloadMedia?: (media: TweetMedia, tweetId: string) => Promise<DownloadMediaResult>;
  /** 後で通知の永続化ストア (未指定なら context.prisma から生成する) */
  reminderStore?: XEmbedReminderStore;
  /** 後で通知の選択セレクション用トークン生成 (テスト用に差し替え可能) */
  createReminderToken?: () => string;
  /**
   * 「あとで見る」Bot API の設定 (未指定なら env から解決する)。
   * null を渡すと機能オフを強制する (テスト用)
   */
  savedLinksApiConfig?: SavedLinksApiConfig | null;
  /** 「あとで見る」保存の実行関数 (テスト用に差し替え可能) */
  saveLink?: (config: SavedLinksApiConfig, input: SaveLinkInput) => Promise<SaveLinkResult>;
  now?: () => number;
}

export const xEmbedPlugin = definePlugin<
  XEmbedConfig,
  XEmbedDiscordClient,
  XEmbedReminderPrismaClient
>({
  manifest: xEmbedManifest,

  async onEnable(context) {
    context.logger.info('X Embed Pluginを有効化しました');
    startReminderScheduler(context as XEmbedRuntimeContext);
  },

  async onDisable(context) {
    context.logger.info('X Embed Pluginを無効化しました');
    stopReminderScheduler(context as XEmbedRuntimeContext);
  },

  provideEvents() {
    return [
      {
        event: 'messageCreate',
        async handler(context, ...args) {
          await handleXEmbedMessage(
            context as XEmbedRuntimeContext,
            args[0] as XEmbedMessage | undefined,
          );
        },
      },
      {
        event: 'interactionCreate',
        async handler(context, ...args) {
          await handleXEmbedComponent(
            context as XEmbedRuntimeContext,
            args[0] as XEmbedComponentInteraction | undefined,
          );
        },
      },
    ] as PluginEventHandler<XEmbedConfig>[];
  },
});

export async function handleXEmbedMessage(
  context: XEmbedRuntimeContext,
  message: XEmbedMessage | undefined,
  dependencies: XEmbedDependencies = {},
): Promise<void> {
  if (!message || !message.guildId || message.guildId !== context.guildId) return;
  if (message.author.bot || message.webhookId || message.system) return;
  if (!message.content) return;

  const config = normalizeXEmbedConfig(context.config);
  if (!config.enabled) return;
  if (!isChannelAllowed(config, message.channelId)) return;

  // 「あとで見るに保存」ボタンは Bot API の env が揃っている場合だけ付ける。
  // 未設定の間はボタン自体を出さない (inert) ため、既存の展開の見た目も変わらない
  const savedLinksApiConfig = resolveSavedLinksConfig(dependencies);
  const saveButtonRows: DiscordActionRowPayload[] = savedLinksApiConfig
    ? [buildSaveButtonRow({ originalAuthorId: message.author.id, sourceMessageId: message.id })]
    : [];

  const tweetRefs = extractTweetRefs(message.content);
  const oembedRefs = extractOEmbedRefs(message.content, config.providers);
  const apiRefs = extractApiRefs(message.content, config.providers);
  if (tweetRefs.length === 0 && oembedRefs.length === 0 && apiRefs.length === 0) return;

  // 展開数の上限は全プロバイダ合算 (X を先に処理し、残り枠で oEmbed を処理する)。
  // 取得試行回数にも別枠の上限を設け、失敗リンクの連続で処理が長引かないようにする
  let remaining = config.maxEmbedsPerMessage;
  let fetchAttemptsLeft = MAX_FETCH_ATTEMPTS_PER_MESSAGE;
  let suppressed = false;
  // 抑制対象プロバイダの展開が1件でも成功したか。公式埋め込みの抑制は
  // メッセージ単位でしかできないため、保持対象 (preserveNativeEmbeds) の
  // 展開だけでは抑制せず、抑制対象の展開が成功した時点でまとめて適用する。
  // 例: YouTube のみの投稿はネイティブ埋め込み (動画プレイヤー) が残り、
  // X と YouTube が混在する投稿では X の展開成功時に元投稿ごと抑制される
  let hasSuppressibleExpansion = false;
  const noteSuppressibleExpansion = (): void => {
    hasSuppressibleExpansion = true;
  };
  // 公式埋め込みの抑制は「実際に展開できた場合だけ」元投稿へ適用する
  const suppressOriginalIfNeeded = async (): Promise<void> => {
    if (!config.suppressOriginal || suppressed || !hasSuppressibleExpansion) return;
    suppressed = true;
    try {
      await message.suppressEmbeds(true);
    } catch {
      // 権限不足等で抑制できなくても展開は続行する
    }
  };

  const fetchTweetFn = dependencies.fetchTweet ?? ((ref: TweetRef) => fetchTweet(ref));
  for (const ref of tweetRefs) {
    if (remaining <= 0 || fetchAttemptsLeft <= 0) break;
    fetchAttemptsLeft -= 1;
    const tweet = await fetchTweetFn(ref).catch(() => null);
    if (!tweet) continue;
    remaining -= 1;

    const videoContent = config.linkVideoWithFixupx ? buildVideoPlaybackContent(tweet) : null;
    // ボタン配置 (#1280): 1行目は常時表示系 (削除/翻訳/メディア添付/あとで見る) を固定し、
    // 2行目は条件付き (引用元を見る/後で通知) だけにする。2行目が空なら行自体を付けない
    const buttonParams = {
      originalAuthorId: message.author.id,
      screenName: tweet.authorScreenName,
      tweetId: tweet.id,
      hasMedia: tweet.media.length > 0,
      // 引用はインライン表示せず、ボタンから押した人だけが見られるようにする (S6)。
      // showQuotedTweet は「引用元表示機能の ON/OFF」としてボタン表示を制御する
      quote:
        config.showQuotedTweet && tweet.quote
          ? { screenName: tweet.quote.authorScreenName, tweetId: tweet.quote.id }
          : null,
      sourceMessageId: message.id,
      enableReminders: config.enableReminders,
      showSaveButton: saveButtonRows.length > 0,
    };
    const secondaryButtonRow = buildXEmbedSecondaryButtonRow(buttonParams);
    try {
      await message.reply({
        ...(videoContent ? { content: videoContent } : {}),
        embeds: buildTweetEmbeds(tweet),
        components: [
          buildXEmbedButtonRow(buttonParams),
          ...(secondaryButtonRow ? [secondaryButtonRow] : []),
        ],
        allowedMentions: { parse: [] },
      });
      // 抑制は reply の成功後にだけ行う (失敗時に公式埋め込みだけ消えて代替が出ない状態を防ぐ)
      noteSuppressibleExpansion();
      await suppressOriginalIfNeeded();
    } catch (error) {
      context.logger.warn(
        {
          err: error,
          guildId: context.guildId,
          channelId: message.channelId,
          tweetId: ref.tweetId,
        },
        'X Embedの送信に失敗しました',
      );
    }
  }

  const fetchOEmbedFn = dependencies.fetchOEmbed ?? ((ref: OEmbedRef) => fetchOEmbed(ref));
  for (const ref of oembedRefs) {
    if (remaining <= 0 || fetchAttemptsLeft <= 0) break;
    fetchAttemptsLeft -= 1;
    const data = await fetchOEmbedFn(ref).catch(() => null);
    if (!data) continue;
    remaining -= 1;

    // Shorts / Live はネイティブ埋め込みにプレイヤーが付かないため、watch 形式の
    // URL を返信本文に併記して Discord に unfurl させる (X の fixupx 併記と同型)
    const playbackContent = buildPlaybackCompanionContent(ref);
    try {
      await message.reply({
        ...(playbackContent ? { content: playbackContent } : {}),
        embeds: [buildOEmbedEmbed(data)],
        // oEmbed 展開のボタンは削除のみ (X 展開と同じ権限モデルで処理される)
        components: [buildDeleteButtonRow(message.author.id), ...saveButtonRows],
        allowedMentions: { parse: [] },
      });
      // 抑制は reply の成功後にだけ行う (X 側と同じ)。
      // ネイティブ埋め込みを保持するプロバイダ (YouTube 等) の展開だけでは抑制しない
      if (!isNativeEmbedPreserved(config, ref.provider)) {
        noteSuppressibleExpansion();
        await suppressOriginalIfNeeded();
      }
    } catch (error) {
      context.logger.warn(
        {
          err: error,
          guildId: context.guildId,
          channelId: message.channelId,
          url: ref.url,
        },
        'リンク展開 (oEmbed) の送信に失敗しました',
      );
    }
  }

  const fetchApiFn = dependencies.fetchApiData ?? ((ref: ApiRef) => fetchApiData(ref));
  for (const ref of apiRefs) {
    if (remaining <= 0 || fetchAttemptsLeft <= 0) break;
    fetchAttemptsLeft -= 1;
    const data = await fetchApiFn(ref).catch(() => null);
    if (!data) continue;
    remaining -= 1;

    try {
      await message.reply({
        embeds: [buildApiEmbed(data)],
        // 公開 API 展開のボタンは削除のみ (X / oEmbed 展開と同じ権限モデルで処理される)
        components: [buildDeleteButtonRow(message.author.id), ...saveButtonRows],
        allowedMentions: { parse: [] },
      });
      // 抑制は reply の成功後にだけ行う (X / oEmbed 側と同じ)
      noteSuppressibleExpansion();
      await suppressOriginalIfNeeded();
    } catch (error) {
      context.logger.warn(
        {
          err: error,
          guildId: context.guildId,
          channelId: message.channelId,
          url: ref.url,
        },
        'リンク展開 (公開 API) の送信に失敗しました',
      );
    }
  }
}

export async function handleXEmbedComponent(
  context: XEmbedRuntimeContext,
  interaction: XEmbedComponentInteraction | undefined,
  dependencies: XEmbedDependencies = {},
): Promise<void> {
  if (!interaction?.customId) return;
  if (!interaction.guildId || interaction.guildId !== context.guildId) return;

  // 「日時を指定」モーダルの送信はボタンではないため、先に振り分ける
  if (interaction.isModalSubmit?.()) {
    const token = parseReminderModalCustomId(interaction.customId);
    if (!token) return;
    const config = normalizeXEmbedConfig(context.config);
    if (!config.enabled) {
      await replyEphemeral(interaction, 'X Embed Pluginは現在無効です。');
      return;
    }
    await handleReminderModalSubmit(context, interaction, token, dependencies);
    return;
  }

  if (!interaction.isButton?.()) return;

  const config = normalizeXEmbedConfig(context.config);
  if (!config.enabled) {
    await replyEphemeral(interaction, 'X Embed Pluginは現在無効です。');
    return;
  }

  // 後で通知の時刻選択ボタン (ephemeral 内) は対象情報をトークンで引くため別系統で解析する
  const choice = parseReminderChoiceCustomId(interaction.customId);
  if (choice) {
    await handleReminderChoice(context, interaction, choice, config, dependencies);
    return;
  }

  const parsed = parseXEmbedButtonCustomId(interaction.customId);
  if (!parsed) return;

  if (parsed.action === 'delete') {
    await handleDeleteButton(context, interaction, parsed);
    return;
  }
  if (parsed.action === 'translate') {
    await handleTranslateButton(context, interaction, parsed, dependencies);
    return;
  }
  if (parsed.action === 'quote') {
    await handleQuoteButton(context, interaction, parsed, dependencies);
    return;
  }
  if (parsed.action === 'remind') {
    await handleRemindButton(context, interaction, parsed, config, dependencies);
    return;
  }
  if (parsed.action === 'save') {
    await handleSaveButton(context, interaction, parsed, dependencies);
    return;
  }
  await handleMediaButton(context, interaction, parsed, dependencies);
}

async function handleDeleteButton(
  context: XEmbedRuntimeContext,
  interaction: XEmbedComponentInteraction,
  parsed: ParsedXEmbedButtonCustomId,
): Promise<void> {
  if (!canActOnExpansion(interaction, parsed.originalAuthorId)) {
    await replyEphemeral(
      interaction,
      'この展開を削除できるのは投稿者本人かメッセージ管理権限者だけです。',
    );
    return;
  }

  try {
    await interaction.message.delete();
  } catch (error) {
    context.logger.warn({ err: error, guildId: context.guildId }, 'X Embedの削除に失敗しました');
    await replyEphemeral(interaction, '展開の削除に失敗しました。');
  }
}

async function handleTranslateButton(
  context: XEmbedRuntimeContext,
  interaction: XEmbedComponentInteraction,
  parsed: ParsedXEmbedButtonCustomId,
  dependencies: XEmbedDependencies,
): Promise<void> {
  // 翻訳は誰でも押せる。ただし連打抑止のためユーザ単位のクールダウンを入れる
  if (!consumeButtonCooldown(`translate:${context.guildId}:${interaction.user.id}`, dependencies)) {
    await replyEphemeral(interaction, '翻訳ボタンは少し時間を空けてから押してください。');
    return;
  }

  // 再取得と翻訳は数秒かかり得るため、ネットワーク処理の前に ephemeral で応答を保留する
  // (Discord は初回応答が3秒を超えるとインタラクショントークンを無効化する)
  await deferInteraction(interaction, { flags: EPHEMERAL_FLAG });

  const tweet = await refetchTweet(parsed, dependencies);
  if (!tweet) {
    await replyEphemeral(interaction, 'ツイートを取得できなかったため翻訳できませんでした。');
    return;
  }
  if (isJapaneseLanguage(tweet.language)) {
    await replyEphemeral(interaction, 'このツイートは日本語です。');
    return;
  }

  const translate = dependencies.translateText ?? ((text: string) => translateText(text));
  const result = await translate(tweet.text).catch(() => null);
  if (!result) {
    await replyEphemeral(interaction, '翻訳に失敗しました。時間をおいて再度お試しください。');
    return;
  }
  if (isJapaneseLanguage(result.detectedLanguage)) {
    await replyEphemeral(interaction, 'このツイートは日本語です。');
    return;
  }
  await replyEphemeral(interaction, truncateForMessage(`🌐 日本語訳:\n${result.translatedText}`));
}

async function handleQuoteButton(
  context: XEmbedRuntimeContext,
  interaction: XEmbedComponentInteraction,
  parsed: ParsedXEmbedButtonCustomId,
  dependencies: XEmbedDependencies,
): Promise<void> {
  // 引用元表示は誰でも押せる。ただし連打抑止のためユーザ単位のクールダウンを入れる
  if (!consumeButtonCooldown(`quote:${context.guildId}:${interaction.user.id}`, dependencies)) {
    await replyEphemeral(
      interaction,
      '引用元ポストを見るボタンは少し時間を空けてから押してください。',
    );
    return;
  }

  // 再取得は数秒かかり得るため、ネットワーク処理の前に ephemeral で応答を保留する
  await deferInteraction(interaction, { flags: EPHEMERAL_FLAG });

  // customId の screenName / tweetId は引用元のもの (refetchTweet はそのまま使える)
  const quoted = await refetchTweet(parsed, dependencies);
  if (!quoted) {
    await replyEphemeral(interaction, '引用元ポストを取得できませんでした。');
    return;
  }
  // 引用元は通常の展開形式で、押した人にだけ (ephemeral) 表示する
  await replyEphemeralWithEmbeds(interaction, buildTweetEmbeds(quoted));
}

async function handleMediaButton(
  context: XEmbedRuntimeContext,
  interaction: XEmbedComponentInteraction,
  parsed: ParsedXEmbedButtonCustomId,
  dependencies: XEmbedDependencies,
): Promise<void> {
  // 権限モデルは削除ボタンに倣う (元投稿者本人かメッセージ管理権限者)
  if (!canActOnExpansion(interaction, parsed.originalAuthorId)) {
    await replyEphemeral(
      interaction,
      'メディアを表示できるのは投稿者本人かメッセージ管理権限者だけです。',
    );
    return;
  }
  if (!consumeButtonCooldown(`media:${context.guildId}:${interaction.user.id}`, dependencies)) {
    await replyEphemeral(interaction, 'メディア添付ボタンは少し時間を空けてから押してください。');
    return;
  }

  // 再取得とダウンロードは数秒かかり得るため、ネットワーク処理の前に応答を保留する
  await deferInteraction(interaction);

  const tweet = await refetchTweet(parsed, dependencies);
  if (!tweet) {
    await replyEphemeral(interaction, 'ツイートを取得できなかったためメディアを表示できません。');
    return;
  }
  if (tweet.media.length === 0) {
    await replyEphemeral(interaction, 'このツイートにメディアはありません。');
    return;
  }

  const download =
    dependencies.downloadMedia ??
    ((media: TweetMedia, tweetId: string) => downloadMediaFile(media, tweetId));
  const files: XEmbedFilePayload[] = [];
  let tooLargeCount = 0;
  for (const media of tweet.media.slice(0, MAX_MEDIA_FILES_PER_POST)) {
    const result = await download(media, tweet.id).catch((): DownloadMediaResult => ({
      status: 'unavailable',
    }));
    if (result.status === 'ok') {
      // discord.js のファイル解決は Buffer を要求する (素の Uint8Array は弾かれる) ため境界で変換する
      files.push({ attachment: Buffer.from(result.file.attachment), name: result.file.name });
    } else if (result.status === 'too-large') {
      tooLargeCount += 1;
    }
  }

  if (files.length === 0) {
    await replyEphemeral(
      interaction,
      tooLargeCount > 0
        ? 'メディアが添付上限 (25MB) を超えているため表示できませんでした。'
        : 'メディアの取得に失敗しました。時間をおいて再度お試しください。',
    );
    return;
  }

  const note =
    tooLargeCount > 0
      ? `📎 メディアを添付ファイルで表示します（一部は添付上限を超えたため省略）`
      : '📎 メディアを添付ファイルで表示します';
  try {
    // 冒頭で defer 済みのため followUp で投稿する (defer が無い環境では reply にフォールバック)
    if (interaction.followUp && (interaction.deferred || interaction.deferReply)) {
      await interaction.followUp({ content: note, files, allowedMentions: { parse: [] } });
    } else {
      await interaction.reply({ content: note, files, allowedMentions: { parse: [] } });
    }
  } catch (error) {
    context.logger.warn(
      { err: error, guildId: context.guildId },
      'X Embedのメディア添付に失敗しました',
    );
    await replyEphemeral(interaction, 'メディアの表示に失敗しました。').catch(() => undefined);
  }
}

/** 「後で通知」の時刻選択セレクションの保持時間。これを過ぎた選択は期限切れとして扱う */
export const REMINDER_SELECTION_TTL_MS = 10 * 60 * 1000;

interface PendingReminderSelection {
  userId: string;
  guildId: string;
  tweetUrl: string;
  sourceMessageUrl: string;
  createdAt: number;
}

/**
 * 時刻選択の保留状態。対象ツイート等の情報は customId に載せず、トークンで引く。
 * 選択 UI は短時間の対話であり、プロセス再起動で消えても実害が小さいため
 * 永続化しない (永続化対象は登録済みリマインダーのみ)。消えた場合は期限切れを案内する。
 */
const pendingReminderSelections = new Map<string, PendingReminderSelection>();

export function resetPendingReminderSelections(): void {
  pendingReminderSelections.clear();
}

function prunePendingReminderSelections(now: number): void {
  for (const [token, selection] of pendingReminderSelections) {
    if (now - selection.createdAt >= REMINDER_SELECTION_TTL_MS) {
      pendingReminderSelections.delete(token);
    }
  }
}

type PendingSelectionLookup =
  | { status: 'ok'; selection: PendingReminderSelection }
  | { status: 'expired' }
  | { status: 'forbidden' };

function lookupPendingReminderSelection(
  token: string,
  userId: string,
  now: number,
): PendingSelectionLookup {
  const selection = pendingReminderSelections.get(token);
  if (!selection || now - selection.createdAt >= REMINDER_SELECTION_TTL_MS) {
    pendingReminderSelections.delete(token);
    return { status: 'expired' };
  }
  if (selection.userId !== userId) return { status: 'forbidden' };
  return { status: 'ok', selection };
}

async function handleRemindButton(
  context: XEmbedRuntimeContext,
  interaction: XEmbedComponentInteraction,
  parsed: ParsedXEmbedButtonCustomId,
  config: XEmbedConfig,
  dependencies: XEmbedDependencies,
): Promise<void> {
  // 後で通知は誰でも押せる (翻訳ボタンと同じ)。連打抑止のクールダウンだけ入れる
  if (!config.enableReminders) {
    await replyEphemeral(interaction, '後で通知は現在無効です。');
    return;
  }
  if (!parsed.screenName || !parsed.tweetId || !parsed.sourceMessageId) return;
  if (!consumeButtonCooldown(`remind:${context.guildId}:${interaction.user.id}`, dependencies)) {
    await replyEphemeral(interaction, '後で通知ボタンは少し時間を空けてから押してください。');
    return;
  }

  const now = (dependencies.now ?? Date.now)();
  prunePendingReminderSelections(now);
  const channelId = interaction.channelId ?? interaction.message.channelId;
  if (!channelId) {
    await replyEphemeral(interaction, '後で通知を設定できませんでした。');
    return;
  }
  const token = (dependencies.createReminderToken ?? randomUUID)();
  pendingReminderSelections.set(token, {
    userId: interaction.user.id,
    guildId: context.guildId,
    tweetUrl: `https://x.com/${parsed.screenName}/status/${parsed.tweetId}`,
    sourceMessageUrl: `https://discord.com/channels/${context.guildId}/${channelId}/${parsed.sourceMessageId}`,
    createdAt: now,
  });

  try {
    await interaction.reply({
      content: 'いつ見返しますか？通知は自分へのDMに届きます。',
      components: [buildReminderChoiceRow(token)],
      flags: EPHEMERAL_FLAG,
      allowedMentions: { parse: [] },
    });
  } catch {
    // 応答失敗は握りつぶす (他のハンドラと同じ)
  }
}

async function handleReminderChoice(
  context: XEmbedRuntimeContext,
  interaction: XEmbedComponentInteraction,
  choice: ParsedReminderChoiceCustomId,
  config: XEmbedConfig,
  dependencies: XEmbedDependencies,
): Promise<void> {
  if (!config.enableReminders) {
    await replyEphemeral(interaction, '後で通知は現在無効です。');
    return;
  }
  const now = (dependencies.now ?? Date.now)();
  const lookup = lookupPendingReminderSelection(choice.token, interaction.user.id, now);
  if (lookup.status === 'expired') {
    await replyEphemeral(
      interaction,
      'この選択は期限切れです。もう一度「後で通知」ボタンから設定してください。',
    );
    return;
  }
  if (lookup.status === 'forbidden') {
    await replyEphemeral(interaction, 'この選択は他のユーザーのものです。');
    return;
  }

  if (choice.choice === 'custom') {
    if (!interaction.showModal) {
      await replyEphemeral(interaction, '日時指定はこの環境では利用できません。');
      return;
    }
    try {
      await interaction.showModal(buildReminderCustomTimeModal(choice.token));
    } catch {
      // モーダル表示失敗時は選択からやり直してもらう
    }
    return;
  }

  const remindAt = computeRemindAt(choice.choice === '1h' ? 'after-1h' : 'today-21', new Date(now));
  await scheduleReminderAndConfirm(
    context,
    interaction,
    choice.token,
    lookup.selection,
    remindAt,
    dependencies,
  );
}

async function handleReminderModalSubmit(
  context: XEmbedRuntimeContext,
  interaction: XEmbedComponentInteraction,
  token: string,
  dependencies: XEmbedDependencies,
): Promise<void> {
  const config = normalizeXEmbedConfig(context.config);
  if (!config.enableReminders) {
    await replyEphemeral(interaction, '後で通知は現在無効です。');
    return;
  }
  const now = (dependencies.now ?? Date.now)();
  const lookup = lookupPendingReminderSelection(token, interaction.user.id, now);
  if (lookup.status === 'expired') {
    await replyEphemeral(
      interaction,
      'この入力は期限切れです。もう一度「後で通知」ボタンから設定してください。',
    );
    return;
  }
  if (lookup.status === 'forbidden') {
    await replyEphemeral(interaction, 'この入力は他のユーザーのものです。');
    return;
  }

  const input = interaction.fields?.getTextInputValue(REMINDER_CUSTOM_TIME_FIELD_ID) ?? '';
  const remindAt = parseCustomRemindAt(input, new Date(now));
  if (!remindAt) {
    // セレクションは残すので、時刻選択からやり直せる
    await replyEphemeral(
      interaction,
      '日時を読み取れませんでした。「2026/12/25 21:00」の形式で、未来の日時を指定してください。',
    );
    return;
  }
  await scheduleReminderAndConfirm(
    context,
    interaction,
    token,
    lookup.selection,
    remindAt,
    dependencies,
  );
}

async function scheduleReminderAndConfirm(
  context: XEmbedRuntimeContext,
  interaction: XEmbedComponentInteraction,
  token: string,
  selection: PendingReminderSelection,
  remindAt: Date,
  dependencies: XEmbedDependencies,
): Promise<void> {
  const store = resolveReminderStore(context, dependencies);
  if (!store) {
    await replyEphemeral(interaction, '後で通知を登録できませんでした。');
    return;
  }
  try {
    const result = await store.schedule({
      guildId: selection.guildId,
      userId: selection.userId,
      tweetUrl: selection.tweetUrl,
      sourceMessageUrl: selection.sourceMessageUrl,
      remindAt,
    });
    pendingReminderSelections.delete(token);
    await replyEphemeral(
      interaction,
      result.created
        ? `🔔 ${formatRemindAtJst(remindAt)} にDMでお知らせします。`
        : `🔔 このツイートのリマインダーを ${formatRemindAtJst(remindAt)} に更新しました。`,
    );
  } catch (error) {
    context.logger.warn(
      { err: error, guildId: context.guildId, userId: selection.userId },
      '後で通知の登録に失敗しました',
    );
    await replyEphemeral(interaction, '後で通知を登録できませんでした。');
  }
}

/** 「あとで見る」Bot API の設定解決。依存注入があればそれを、無ければ env を使う */
function resolveSavedLinksConfig(dependencies: XEmbedDependencies): SavedLinksApiConfig | null {
  if (dependencies.savedLinksApiConfig !== undefined) return dependencies.savedLinksApiConfig;
  return resolveSavedLinksApiConfig(process.env);
}

async function handleSaveButton(
  context: XEmbedRuntimeContext,
  interaction: XEmbedComponentInteraction,
  parsed: ParsedXEmbedButtonCustomId,
  dependencies: XEmbedDependencies,
): Promise<void> {
  // あとで見る保存は誰でも押せる (押した本人のライブラリに保存される)。
  // 連打抑止のクールダウンだけ入れる (保存自体は API 側で冪等)
  const apiConfig = resolveSavedLinksConfig(dependencies);
  if (!apiConfig) {
    // ボタン表示後に env が外れた場合などのフォールバック (通常はボタン自体が出ない)
    await replyEphemeral(
      interaction,
      '「あとで見る」は現在利用できません（運営側の設定待ちです）。',
    );
    return;
  }
  if (!parsed.sourceMessageId) return;
  if (!consumeButtonCooldown(`save:${context.guildId}:${interaction.user.id}`, dependencies)) {
    await replyEphemeral(interaction, 'あとで見るボタンは少し時間を空けてから押してください。');
    return;
  }

  // API 呼び出しは数秒かかり得るため、処理の前に ephemeral で応答を保留する
  await deferInteraction(interaction, { flags: EPHEMERAL_FLAG });

  // 保存対象は展開メッセージ自身の先頭 Embed から読む (URL は全プロバイダ共通で
  // Embed の url、タイトルは oEmbed / 公開 API 展開にある場合だけ付く)
  const embed = interaction.message.embeds?.[0];
  const url = typeof embed?.url === 'string' ? embed.url : null;
  if (!url || !/^https?:\/\//.test(url)) {
    await replyEphemeral(interaction, '保存するリンクを取得できませんでした。');
    return;
  }
  const title = typeof embed?.title === 'string' && embed.title.length > 0 ? embed.title : null;
  const channelId = interaction.channelId ?? interaction.message.channelId ?? null;

  const save =
    dependencies.saveLink ??
    ((config: SavedLinksApiConfig, input: SaveLinkInput) => saveLinkViaBotApi(config, input));
  const result = await save(apiConfig, {
    discordUserId: interaction.user.id,
    guildId: context.guildId,
    url,
    title,
    channelId,
    messageId: parsed.sourceMessageId,
  }).catch((): SaveLinkResult => ({ status: 'unavailable' }));

  if (
    result.status === 'unavailable' ||
    result.status === 'failed' ||
    result.status === 'auth_error'
  ) {
    context.logger.warn(
      { guildId: context.guildId, userId: interaction.user.id, saveStatus: result.status },
      'あとで見るへの保存に失敗しました',
    );
  }
  await replyEphemeral(interaction, formatSaveLinkMessage(result));
}

function resolveReminderStore(
  context: XEmbedRuntimeContext,
  dependencies: XEmbedDependencies,
): XEmbedReminderStore | null {
  if (dependencies.reminderStore) return dependencies.reminderStore;
  return context.prisma ? createXEmbedReminderStore(context.prisma) : null;
}

/** 後で通知のスケジューラ間隔 (既存の reminder プラグインと同じ30秒) */
export const REMINDER_SCHEDULER_INTERVAL_MS = 30_000;

interface ReminderSchedulerState {
  timer: ReturnType<typeof setInterval>;
  activeGuildIds: Set<string>;
  store: XEmbedReminderStore;
  sendDirectMessage: (userId: string, content: string) => Promise<void>;
  logger: XEmbedRuntimeContext['logger'];
}

let reminderScheduler: ReminderSchedulerState | null = null;

/**
 * 後で通知のスケジューラ。プラグインは Guild 単位で有効化されるが、タイマーは
 * プロセス全体で1つだけ持ち、最初に有効化された Guild の context (prisma / client は
 * 全 Guild 共通の実体) で全 Guild 分のリマインダーを処理する。全 Guild で無効化
 * されたら停止する。再起動後は DB に残った pending から自動で処理が再開する。
 */
export function startReminderScheduler(context: XEmbedRuntimeContext): void {
  if (!reminderScheduler) {
    const store = context.prisma ? createXEmbedReminderStore(context.prisma) : null;
    const client = context.client;
    if (!store || !client) return;
    const sendDirectMessage = async (userId: string, content: string): Promise<void> => {
      const user = await client.users.fetch(userId);
      await user.send({ content, allowedMentions: { parse: [] } });
    };
    const state: ReminderSchedulerState = {
      timer: setInterval(() => {
        void processDueReminders({
          store: state.store,
          sendDirectMessage: state.sendDirectMessage,
          logger: state.logger,
        }).catch((error: unknown) => {
          state.logger.error({ err: error }, '後で通知スケジューラの処理に失敗しました');
        });
      }, REMINDER_SCHEDULER_INTERVAL_MS),
      activeGuildIds: new Set<string>(),
      store,
      sendDirectMessage,
      logger: context.logger,
    };
    state.timer.unref?.();
    reminderScheduler = state;
  }
  reminderScheduler.activeGuildIds.add(context.guildId);
}

export function stopReminderScheduler(context: XEmbedRuntimeContext): void {
  if (!reminderScheduler) return;
  reminderScheduler.activeGuildIds.delete(context.guildId);
  if (reminderScheduler.activeGuildIds.size > 0) return;
  clearInterval(reminderScheduler.timer);
  reminderScheduler = null;
}

/** テスト用: スケジューラの状態を初期化する */
export function resetReminderScheduler(): void {
  if (reminderScheduler) clearInterval(reminderScheduler.timer);
  reminderScheduler = null;
}

function canActOnExpansion(
  interaction: XEmbedComponentInteraction,
  originalAuthorId: string,
): boolean {
  const canManageMessages =
    interaction.memberPermissions?.has(MANAGE_MESSAGES_PERMISSION) ??
    interaction.member?.permissions?.has(MANAGE_MESSAGES_PERMISSION) ??
    false;
  return canDeleteExpansion({
    requesterId: interaction.user.id,
    originalAuthorId,
    canManageMessages,
  });
}

async function refetchTweet(
  parsed: ParsedXEmbedButtonCustomId,
  dependencies: XEmbedDependencies,
): Promise<TweetData | null> {
  if (!parsed.tweetId || !parsed.screenName) return null;
  const ref: TweetRef = {
    tweetId: parsed.tweetId,
    screenName: parsed.screenName,
    url: `https://x.com/${parsed.screenName}/status/${parsed.tweetId}`,
  };
  const fetchTweetFn = dependencies.fetchTweet ?? ((r: TweetRef) => fetchTweet(r));
  return fetchTweetFn(ref).catch(() => null);
}

const buttonCooldowns = new Map<string, number>();

/** クールダウン中なら false。消費したら true (テストからは now 注入で制御する) */
export function consumeButtonCooldown(key: string, dependencies: XEmbedDependencies = {}): boolean {
  const now = (dependencies.now ?? Date.now)();
  const last = buttonCooldowns.get(key);
  if (last !== undefined && now - last < BUTTON_COOLDOWN_MS) return false;
  buttonCooldowns.set(key, now);
  // 肥大化防止に古いエントリを間引く
  if (buttonCooldowns.size > 1000) {
    for (const [entryKey, entryAt] of buttonCooldowns) {
      if (now - entryAt >= BUTTON_COOLDOWN_MS) buttonCooldowns.delete(entryKey);
    }
  }
  return true;
}

export function resetButtonCooldowns(): void {
  buttonCooldowns.clear();
}

function truncateForMessage(content: string): string {
  if (content.length <= MAX_TRANSLATION_MESSAGE_LENGTH) return content;
  return `${content.slice(0, MAX_TRANSLATION_MESSAGE_LENGTH - 1)}…`;
}

/** ネットワーク処理の前にインタラクションへ応答を保留する。失敗しても処理は続行する。 */
async function deferInteraction(
  interaction: XEmbedComponentInteraction,
  options?: { flags?: number },
): Promise<void> {
  if (!interaction.deferReply) return;
  try {
    await interaction.deferReply(options ?? {});
  } catch {
    // defer 失敗時は後段の応答に委ねる
  }
}

async function replyEphemeral(
  interaction: XEmbedComponentInteraction,
  content: string,
): Promise<void> {
  await replyEphemeralOptions(interaction, { content });
}

/** Embed を ephemeral で届ける (引用元ポストの表示用)。 */
async function replyEphemeralWithEmbeds(
  interaction: XEmbedComponentInteraction,
  embeds: DiscordEmbedPayload[],
): Promise<void> {
  await replyEphemeralOptions(interaction, { embeds });
}

async function replyEphemeralOptions(
  interaction: XEmbedComponentInteraction,
  partial: Pick<XEmbedInteractionReplyOptions, 'content' | 'embeds'>,
): Promise<void> {
  const options: XEmbedInteractionReplyOptions = {
    ...partial,
    flags: EPHEMERAL_FLAG,
    allowedMentions: { parse: [] },
  };
  try {
    // defer/reply 済みのインタラクションでは reply() が弾かれるため followUp で届ける
    if ((interaction.deferred || interaction.replied) && interaction.followUp) {
      await interaction.followUp(options);
    } else {
      await interaction.reply(options);
    }
  } catch {
    // 応答失敗は握りつぶす (Bot側の共通ハンドラが後段で処理する)
  }
}

export default xEmbedPlugin;
