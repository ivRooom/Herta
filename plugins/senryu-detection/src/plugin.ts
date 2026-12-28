import { definePlugin } from '@herta/plugin-sdk';
import type { PluginEventHandler, PluginRuntimeContext } from '@herta/plugin-sdk';
import {
  isChannelAllowed,
  normalizeSenryuDetectionConfig,
  type SenryuDetectionConfig,
} from './config.js';
import {
  DEFAULT_PATTERNS,
  TANKA_PATTERN,
  detectVerse,
  type DetectionResult,
  type VerseDetection,
} from './detect.js';
import {
  createSenryuEventRecorder,
  type SenryuDeletionEventType,
  type SenryuEventRecorder,
} from './events.js';
import { senryuDetectionManifest } from './manifest.js';
import {
  createSenryuRankingStore,
  runSenryuRankingTick,
  type SenryuRankingSegmenter,
  type SenryuRankingStore,
} from './ranking.js';
import { createSenryuRuleStore, type SenryuRuleStore } from './rules.js';
import { defaultSeasonWordDetector } from './season-words.js';
import {
  createSenryuVoteStore,
  type SenryuVoteCounts,
  type SenryuVoteKind,
  type SenryuVoteStore,
} from './votes.js';

export const DELETE_BUTTON_CUSTOM_ID_PREFIX = 'senryu-detection:delete:';
export const VOTE_BUTTON_CUSTOM_ID_PREFIX = 'senryu-detection:vote:';
const EPHEMERAL_FLAG = 64;
const MANAGE_MESSAGES_PERMISSION = 8192n;
/** 処理済みメッセージIDの保持上限 (設計書 §6。プロセス内メモリのみ、永続化しない) */
export const MAX_PROCESSED_MESSAGE_IDS = 1000;

export interface DiscordButtonPayload {
  type: 2;
  style: number;
  label: string;
  custom_id: string;
}

export interface DiscordActionRowPayload {
  type: 1;
  components: DiscordButtonPayload[];
}

interface SenryuReplyOptions {
  content: string;
  components: DiscordActionRowPayload[];
  allowedMentions: { parse: [] };
}

interface SenryuMessage {
  id: string;
  guildId: string | null;
  channelId: string;
  content: string;
  webhookId?: string | null;
  system?: boolean;
  author: { id: string; bot: boolean };
  reply(options: SenryuReplyOptions): Promise<unknown>;
}

interface SenryuInteractionReplyOptions {
  content: string;
  flags?: number;
  allowedMentions: { parse: [] };
}

interface SenryuInteractionUpdateOptions {
  components: DiscordActionRowPayload[];
}

interface SenryuComponentInteraction {
  guildId: string | null;
  customId?: string;
  user: { id: string; bot?: boolean };
  memberPermissions?: { has(permission: bigint): boolean } | null;
  member?: { permissions?: { has(permission: bigint): boolean } | null } | null;
  message: {
    /** 検出返信のメッセージID (削除イベントの突き合わせに使う) */
    id?: string;
    delete(): Promise<unknown>;
  };
  isButton?(): boolean;
  reply(options: SenryuInteractionReplyOptions): Promise<unknown>;
  /** 投票後のボタン表示更新 (discord.js の MessageComponentInteraction.update) */
  update?(options: SenryuInteractionUpdateOptions): Promise<unknown>;
}

type SenryuRuntimeContext = PluginRuntimeContext<SenryuDetectionConfig, unknown, unknown>;

export interface SenryuDetectionDependencies {
  /**
   * 検出コアの差し替え (テスト用)。既定は config.detectTanka に応じた
   * パターンと内蔵季語判定器を detectVerse へ渡す実装。
   */
  detect?: (text: string) => Promise<DetectionResult>;
  now?: () => number;
  /**
   * 投票ストアの差し替え (テスト用)。既定は context.prisma から組み立てる。
   * delegate が無い環境 (migration 未適用など) では undefined になり、
   * 検出記録と投票だけが fail-soft で無効化される。
   */
  votes?: SenryuVoteStore;
  /**
   * イベント記録器の差し替え (テスト用、S7a)。既定は context.prisma から
   * 組み立てる。delegate が無い環境では undefined になり、削除・投票の
   * イベント記録だけが fail-soft で無効化される (本体の挙動は不変)。
   */
  events?: SenryuEventRecorder;
  /**
   * ランキングストアの差し替え (テスト用、S6)。既定は context.prisma
   * から組み立てる。delegate が無い環境では undefined になり、
   * スナップショット生成の定期実行だけが fail-soft で無効化される。
   */
  rankingStore?: SenryuRankingStore;
  /** ランキング集計時の区切り復元処理の差し替え (テスト用、S6) */
  segmentText?: SenryuRankingSegmenter;
  /**
   * 季語・除外語のルールストアの差し替え (テスト用、S7a2)。既定は
   * context.prisma から組み立てるプロセス全体の共有ストア。
   * delegate が無い環境では undefined になり、季語判定は内蔵リスト、
   * 除外語は無しで検出を続ける (fail-soft)。
   */
  rules?: SenryuRuleStore;
}

const processedMessageIds = new Set<string>();
const lastDetectionAtByGuildUser = new Map<string, number>();

/** 保存前削除の保留登録の保持上限 (プロセス内メモリのみ) */
export const MAX_PENDING_REPLY_DELETIONS = 1000;

interface PendingReplyDeletion {
  type: SenryuDeletionEventType;
  /** 削除したユーザー。観測 (reply_deleted_observed) では null */
  actorId: string | null;
}

/**
 * 「返信の送信から検出レコードの保存までの間に削除された返信」の
 * 保留登録 (S7a 修正)。保存前は reply_message_id の突き合わせが
 * 行を引けず、削除イベントを取りこぼす。その場合は削除の観測を
 * ここへ保留し、保存の完了時に消費してイベントを残す。返信IDは
 * 一意なため、消費されなかった保留が別の検出に誤って付くことは
 * ない。上限を超えたら古いものから捨てる。
 */
const pendingReplyDeletions = new Map<string, PendingReplyDeletion>();

function pendingDeletionKey(guildId: string, replyMessageId: string): string {
  return `${guildId}:${replyMessageId}`;
}

function rememberPendingReplyDeletion(
  guildId: string,
  replyMessageId: string,
  pending: PendingReplyDeletion,
): void {
  pendingReplyDeletions.set(pendingDeletionKey(guildId, replyMessageId), pending);
  if (pendingReplyDeletions.size > MAX_PENDING_REPLY_DELETIONS) {
    const oldest = pendingReplyDeletions.keys().next().value;
    if (oldest !== undefined) pendingReplyDeletions.delete(oldest);
  }
}

/** テスト用にプロセス内状態 (処理済みID・クールダウン・保留) を初期化する */
export function resetSenryuDetectionState(): void {
  processedMessageIds.clear();
  lastDetectionAtByGuildUser.clear();
  pendingReplyDeletions.clear();
  senryuRuleStore = undefined;
  for (const guildId of [...rankingTimers.keys()]) {
    stopSenryuRankingScheduler(guildId);
  }
}

/**
 * 季語・除外語のルールストア (S7a2)。季語・除外語は全 Guild 共通の
 * グローバルリストのため、Guild 単位ではなく Bot プロセス全体で1つの
 * スナップショットを共有する。ホスト (loader) はロードのたびに最新
 * config のコンテキストで provideEvents を呼び直すが、onEnable は
 * 有効化済みの間は再実行されない (TTL 回復経路)。そのため初回ロード
 * は onEnable で kick し、TTL 満了時の再読込は provideEvents と
 * メッセージ処理のたびに refreshIfStale で kick する。delegate が無い
 * 環境では undefined のままで、検出は内蔵リストで続く (fail-soft)。
 */
let senryuRuleStore: SenryuRuleStore | undefined;

function resolveRuleStore(
  context: SenryuRuntimeContext,
  dependencies: SenryuDetectionDependencies,
): SenryuRuleStore | undefined {
  if (dependencies.rules) return dependencies.rules;
  if (!senryuRuleStore) {
    senryuRuleStore = createSenryuRuleStore(context.prisma, {
      onLoadError: (error) => {
        context.logger.warn(
          { err: error, guildId: context.guildId },
          '川柳・俳句検出の季語・除外語の読み込みに失敗しました。内蔵リストで検出を続けます',
        );
      },
    });
  }
  return senryuRuleStore;
}

/** ランキングスナップショット生成の定期 tick 間隔 (S6) */
export const SENRYU_RANKING_TICK_INTERVAL_MS = 10 * 60 * 1000;

const rankingTimers = new Map<string, ReturnType<typeof setInterval>>();

/**
 * 起動中スケジューラが tick のたびに参照する最新コンテキスト。
 * ホスト (loader) はロードのたびに最新 config で provideEvents を
 * 呼び直すが、onEnable は有効化済みの間は再実行されない (TTL 回復
 * 経路)。そのため tick が onEnable 時点の config を掴み続けると、
 * config の変更 (enabled 切替等) がランキング生成にだけ反映されなく
 * なる。provideEvents の呼び出しごとにここを差し替え、tick は常に
 * 最新のコンテキストで判定する。
 */
const rankingContexts = new Map<string, SenryuRuntimeContext>();

/**
 * スケジューラが参照するコンテキストを最新へ差し替える。
 * 起動していない Guild には何もしない (開始は onEnable の責務)。
 */
export function refreshSenryuRankingSchedulerContext(context: SenryuRuntimeContext): void {
  if (!rankingTimers.has(context.guildId)) return;
  rankingContexts.set(context.guildId, context);
}

/**
 * ランキングスナップショットの定期生成・確定を開始する (S6)。
 * 月末最終日に draft を生成し、翌月1日 9:00 JST に確定する
 * (ranking.ts の runSenryuRankingTick が判定し、冪等に実行する)。
 * 現行ホストは PluginContext.schedule を definePlugin の実行
 * コンテキストへ配線していないため、Bot 内蔵プラグインと同じ
 * setInterval 方式で tick する (詳細は ranking.ts の冒頭コメント)。
 * delegate が無い環境では開始しない (記録系と同じ fail-soft)。
 */
export function startSenryuRankingScheduler(
  context: SenryuRuntimeContext,
  dependencies: SenryuDetectionDependencies = {},
): boolean {
  if (rankingTimers.has(context.guildId)) {
    // 二重起動はせず、参照コンテキストだけ最新へ差し替える
    rankingContexts.set(context.guildId, context);
    return true;
  }
  const store =
    dependencies.rankingStore ??
    createSenryuRankingStore(context.prisma, { segmentText: dependencies.segmentText });
  if (!store) return false;

  rankingContexts.set(context.guildId, context);
  const now = dependencies.now ?? Date.now;
  const tick = async (): Promise<void> => {
    const current = rankingContexts.get(context.guildId) ?? context;
    const config = normalizeSenryuDetectionConfig(current.config);
    if (!config.enabled) return;
    try {
      await runSenryuRankingTick(store, current.guildId, new Date(now()), {
        info: (meta, message) => current.logger.info(meta, message),
      });
    } catch (error) {
      current.logger.warn(
        { err: error, guildId: current.guildId },
        '川柳ランキングのスナップショット生成に失敗しました',
      );
    }
  };

  void tick();
  const timer = setInterval(() => {
    void tick();
  }, SENRYU_RANKING_TICK_INTERVAL_MS);
  timer.unref?.();
  rankingTimers.set(context.guildId, timer);
  return true;
}

/** ランキングの定期実行を止める (onDisable 用) */
export function stopSenryuRankingScheduler(guildId: string): void {
  const timer = rankingTimers.get(guildId);
  if (!timer) return;
  clearInterval(timer);
  rankingTimers.delete(guildId);
  rankingContexts.delete(guildId);
}

export const senryuDetectionPlugin = definePlugin<SenryuDetectionConfig, unknown, unknown>({
  manifest: senryuDetectionManifest,

  async onEnable(context) {
    context.logger.info('川柳・俳句・短歌検出 Pluginを有効化しました');
    // 季語・除外語の初回ロードを kick する (S7a2)。読み込みは非同期で、
    // 完了までは内蔵リストのスナップショットで検出する (有効化を
    // ブロックしない)。delegate が無い環境では何もしない。
    // 無条件の load() ではなく refreshIfStale() 経由にする (S7a2 修正):
    // ホストは Guild ごとに onEnable を呼ぶため、無条件 load() では
    // 1 Guild 目のロード失敗後に TTL 内で別 Guild が有効化されると
    // 再度読み込み＋警告が発生し、rules.ts の「再試行は次回 TTL 満了
    // 時まで行わない」と食い違う。初回は lastAttemptAt が null のため
    // refreshIfStale() が load() を呼ぶので、初回ロードは維持される。
    const store = resolveRuleStore(context as SenryuRuntimeContext, {});
    store?.refreshIfStale();
    startSenryuRankingScheduler(context as SenryuRuntimeContext);
  },

  async onDisable(context) {
    stopSenryuRankingScheduler(context.guildId);
    context.logger.info('川柳・俳句・短歌検出 Pluginを無効化しました');
  },

  provideEvents(context) {
    // ホストはロードのたび (TTL 回復含む) に最新 config のコンテキストで
    // provideEvents を呼ぶ。onEnable は再実行されないため、ここで
    // スケジューラの参照コンテキストを差し替え、季語・除外語の
    // TTL 満了時の再読込も kick する (S7a2)。
    if (context) {
      refreshSenryuRankingSchedulerContext(context as SenryuRuntimeContext);
      resolveRuleStore(context as SenryuRuntimeContext, {})?.refreshIfStale();
    }
    return [
      {
        event: 'messageCreate',
        async handler(context, ...args) {
          await handleSenryuMessage(
            context as SenryuRuntimeContext,
            args[0] as SenryuMessage | undefined,
          );
        },
      },
      {
        event: 'interactionCreate',
        async handler(context, ...args) {
          await handleSenryuComponent(
            context as SenryuRuntimeContext,
            args[0] as SenryuComponentInteraction | undefined,
          );
        },
      },
      {
        event: 'messageDelete',
        async handler(context, ...args) {
          await handleSenryuMessageDelete(
            context as SenryuRuntimeContext,
            args[0] as SenryuDeletedMessage | undefined,
          );
        },
      },
    ] as PluginEventHandler<SenryuDetectionConfig>[];
  },
});

export async function handleSenryuMessage(
  context: SenryuRuntimeContext,
  message: SenryuMessage | undefined,
  dependencies: SenryuDetectionDependencies = {},
): Promise<void> {
  if (!message || !message.guildId || message.guildId !== context.guildId) return;
  if (message.author.bot || message.webhookId || message.system) return;
  if (!message.content) return;

  const config = normalizeSenryuDetectionConfig(context.config);
  if (!config.enabled) return;
  if (!isChannelAllowed(config, message.channelId)) return;

  // 同一メッセージの再配信・再接続でも二重に返信しない (設計書 §6)
  if (!rememberProcessedMessageId(message.id)) return;

  // 短歌 (31音) は config.detectTanka が有効な Guild でのみパターンへ加える
  // (S3 で実効化、Issue #1217)。季語判定と除外語は DB 由来のルール
  // スナップショット (S7a2) を渡す。未ロード・読み込み失敗時は内蔵
  // 季語リスト＋除外語なしで検出を続ける (fail-soft)。TTL 満了時の
  // 再読込はバックグラウンドで kick し、当該メッセージは旧スナップ
  // ショットで処理する。
  const rules = resolveRuleStore(context, dependencies);
  rules?.refreshIfStale();
  const snapshot = rules?.getSnapshot();
  const detect =
    dependencies.detect ??
    ((text: string) =>
      detectVerse(text, {
        patterns: config.detectTanka ? [...DEFAULT_PATTERNS, TANKA_PATTERN] : DEFAULT_PATTERNS,
        seasonWordDetector: snapshot?.seasonWordDetector ?? defaultSeasonWordDetector,
        exclusionWords: snapshot?.exclusionWords,
      }));
  const result = await detect(message.content);
  if (!result.matched) {
    // 解析基盤 (辞書ロード・トークナイズ) の失敗は無言で握りつぶさず、
    // 障害として観測できるよう warn を残す (検出しない fail-soft は維持)。
    if (result.reason === 'analyzer-error') {
      context.logger.warn({ guildId: context.guildId }, '川柳・俳句検出の形態素解析に失敗しました');
    }
    return;
  }

  const now = dependencies.now ?? Date.now;
  const cooldownKey = `${context.guildId}:${message.author.id}`;
  const claimedAt = now();
  const lastDetectionAt = lastDetectionAtByGuildUser.get(cooldownKey);
  if (
    config.cooldownSeconds > 0 &&
    lastDetectionAt !== undefined &&
    claimedAt - lastDetectionAt < config.cooldownSeconds * 1000
  ) {
    return;
  }
  // クールダウンは reply の完了を待たず、この時点で同期的に claim する。
  // 同一ユーザーのメッセージが並行に処理されても、後続は上のチェックで
  // 弾かれて二重返信にならない。代償として、reply に失敗した場合でも
  // クールダウンは消費される (その旨は plugin.test.ts で明示している)。
  lastDetectionAtByGuildUser.set(cooldownKey, claimedAt);

  let replyMessageId: string | null = null;
  try {
    const replyResult = await message.reply({
      content: buildDetectionContent(result.detection),
      components: [
        buildDetectionButtonRow({
          originalAuthorId: message.author.id,
          sourceMessageId: message.id,
          counts: { like: 0, meh: 0 },
        }),
      ],
      allowedMentions: { parse: [] },
    });
    replyMessageId = extractMessageId(replyResult);
  } catch (error) {
    context.logger.warn(
      { err: error, guildId: context.guildId },
      '川柳・俳句検出の返信に失敗しました',
    );
    return;
  }

  // 検出を永続化する (S5、投票の集計キーと精度の振り返り用)。
  // 記録に失敗しても検出返信は成立済みとして扱う (fail-soft)。
  const voteStore = dependencies.votes ?? createSenryuVoteStore(context.prisma);
  if (voteStore) {
    let recorded = false;
    try {
      await voteStore.recordDetection({
        guildId: context.guildId,
        channelId: message.channelId,
        sourceMessageId: message.id,
        replyMessageId,
        sourceAuthorId: message.author.id,
        sourceText: message.content,
        verseKind: result.detection.kind,
        seasonWords: result.detection.seasonWords,
      });
      recorded = true;
    } catch (error) {
      context.logger.warn(
        { err: error, guildId: context.guildId },
        '川柳・俳句検出の記録に失敗しました',
      );
    }
    // 返信の送信から保存までの間に返信が削除されていた場合は、保留
    // されていた削除イベントをここで残す (S7a 修正、取りこぼし対策)。
    if (recorded && replyMessageId) {
      await consumePendingReplyDeletion(
        context,
        { sourceMessageId: message.id, replyMessageId },
        dependencies,
      );
    }
  }
}

export async function handleSenryuComponent(
  context: SenryuRuntimeContext,
  interaction: SenryuComponentInteraction | undefined,
  dependencies: SenryuDetectionDependencies = {},
): Promise<void> {
  if (!interaction?.isButton?.() || !interaction.customId) return;
  if (!interaction.guildId || interaction.guildId !== context.guildId) return;

  const voteButton = parseVoteButtonCustomId(interaction.customId);
  const originalAuthorId = voteButton ? null : parseDeleteButtonCustomId(interaction.customId);
  if (!voteButton && !originalAuthorId) return;

  const config = normalizeSenryuDetectionConfig(context.config);
  if (!config.enabled) {
    await replyEphemeral(interaction, '川柳・俳句・短歌検出 Pluginは現在無効です。');
    return;
  }

  if (voteButton) {
    await handleSenryuVote(context, interaction, voteButton, dependencies);
    return;
  }
  // ここからは削除ボタン (originalAuthorId は確定済み)
  if (!originalAuthorId) return;

  if (!canDeleteDetectionForInteraction(interaction, originalAuthorId)) {
    await replyEphemeral(
      interaction,
      'この検出を削除できるのは投稿者本人かメッセージ管理権限者だけです。',
    );
    return;
  }

  try {
    await interaction.message.delete();
  } catch (error) {
    context.logger.warn(
      { err: error, guildId: context.guildId },
      '川柳・俳句検出の削除に失敗しました',
    );
    await replyEphemeral(interaction, '検出の削除に失敗しました。');
    return;
  }

  // 削除が成功したらイベント台帳へ残す (S7a、Issue #1284)。
  // 記録の失敗は削除の成否に影響させない (fail-soft)。
  await recordButtonDeletionEvent(context, interaction, dependencies);
}

/**
 * フィードバック投票 (いいね／微妙) の処理 (S5、Issue #1275)。
 * 誰でも押せる (投稿者本人でなくても可)。1人1票で、別種別は変更、
 * 同じ種別の再押下は取り消し (votes.ts のトグル仕様)。
 * 投票が記録できたら interaction.update でボタン表示を即時更新する。
 */
async function handleSenryuVote(
  context: SenryuRuntimeContext,
  interaction: SenryuComponentInteraction,
  button: ParsedSenryuVoteButton,
  dependencies: SenryuDetectionDependencies,
): Promise<void> {
  if (interaction.user.bot) return;

  const voteStore = dependencies.votes ?? createVoteStoreWithEventRecording(context, dependencies);
  if (!voteStore) {
    context.logger.warn(
      { guildId: context.guildId },
      '川柳・俳句検出の投票ストアが利用できないため投票を受け付けられませんでした',
    );
    await replyEphemeral(interaction, '投票の保存に失敗しました。');
    return;
  }

  let counts: SenryuVoteCounts;
  try {
    const result = await voteStore.toggleVote({
      guildId: context.guildId,
      sourceMessageId: button.sourceMessageId,
      voterId: interaction.user.id,
      vote: button.vote,
    });
    counts = result.counts;
  } catch (error) {
    context.logger.warn(
      { err: error, guildId: context.guildId },
      '川柳・俳句検出の投票に失敗しました',
    );
    await replyEphemeral(interaction, '投票に失敗しました。');
    return;
  }

  if (!interaction.update) {
    await replyEphemeral(interaction, '投票を受け付けました。');
    return;
  }
  try {
    await interaction.update({
      components: [
        buildDetectionButtonRow({
          originalAuthorId: button.originalAuthorId,
          sourceMessageId: button.sourceMessageId,
          counts,
        }),
      ],
    });
  } catch (error) {
    // 投票自体は記録済み。表示更新の失敗だけを伝える。
    context.logger.warn(
      { err: error, guildId: context.guildId },
      '川柳・俳句検出の投票表示の更新に失敗しました',
    );
    await replyEphemeral(interaction, '投票を受け付けました（表示の更新に失敗しました）。');
  }
}

/**
 * イベント記録器を解決する (S7a)。差し替えが無ければ context.prisma
 * から組み立てる。delegate が無い環境では undefined。テーブル未作成
 * などで記録が無効化された場合は1回だけ warn する (events.ts の
 * サーキットブレーカーが重複を抑える)。
 */
function resolveEventRecorder(
  context: SenryuRuntimeContext,
  dependencies: SenryuDetectionDependencies,
): SenryuEventRecorder | undefined {
  return (
    dependencies.events ??
    createSenryuEventRecorder(context.prisma, {
      onRecordingDisabled: (error) => {
        context.logger.warn(
          { err: error, guildId: context.guildId },
          '川柳・俳句検出のイベント記録に失敗したため記録を無効化しました',
        );
      },
    })
  );
}

/**
 * 投票ストアを、投票イベントの台帳記録つきで組み立てる (S7a)。
 * 記録器が無い環境では通知先なし (記録だけ無効) で組み立てる。
 * 記録は投票の応答パスから分離する (S7a 修正): 通知を受けたら
 * fire-and-forget で記録を開始し、toggleVote の戻り (ボタンの表示
 * 更新) を記録の完了・ハングに引きずらない。記録の失敗は warn に
 * 留め、投票の成否には影響させない。
 */
function createVoteStoreWithEventRecording(
  context: SenryuRuntimeContext,
  dependencies: SenryuDetectionDependencies,
): SenryuVoteStore | undefined {
  const recorder = resolveEventRecorder(context, dependencies);
  return createSenryuVoteStore(context.prisma, {
    onVoteEvent: recorder
      ? (event) => {
          void recorder
            .recordVoteEvent(event.type, {
              guildId: event.guildId,
              sourceMessageId: event.sourceMessageId,
              actorId: event.voterId,
              vote: event.vote,
              previousVote: event.previousVote,
            })
            .catch((error: unknown) => {
              // 記録器 (events.ts) は失敗を伝播させない設計だが、
              // 差し替え実装に備えてここでも握る。
              context.logger.warn(
                { err: error, guildId: context.guildId },
                '川柳・俳句検出の投票イベント記録に失敗しました',
              );
            });
          return Promise.resolve();
        }
      : undefined,
  });
}

/**
 * 削除ボタン経由の削除をイベント台帳へ残す (S7a)。
 * 対象検出は返信メッセージIDから引く。検出記録がまだ無い場合は、
 * 返信の送信〜保存の間に削除された可能性があるため、保存完了時に
 * 消費される保留として登録する (S7a 修正)。全て fail-soft。
 */
async function recordButtonDeletionEvent(
  context: SenryuRuntimeContext,
  interaction: SenryuComponentInteraction,
  dependencies: SenryuDetectionDependencies,
): Promise<void> {
  const recorder = resolveEventRecorder(context, dependencies);
  if (!recorder) return;
  const replyMessageId = interaction.message.id;
  if (!replyMessageId) return;
  try {
    const detection = await recorder.findDetectionByReplyMessageId(context.guildId, replyMessageId);
    if (!detection) {
      rememberPendingReplyDeletion(context.guildId, replyMessageId, {
        type: 'reply_deleted_button',
        actorId: interaction.user.id,
      });
      return;
    }
    await recorder.recordDeletionEvent('reply_deleted_button', {
      guildId: context.guildId,
      sourceMessageId: detection.sourceMessageId,
      actorId: interaction.user.id,
    });
  } catch (error) {
    context.logger.warn(
      { err: error, guildId: context.guildId },
      '川柳・俳句検出の削除イベント記録に失敗しました',
    );
  }
}

/**
 * 保存前に削除された返信について、保留されていた削除イベントを
 * 保存完了時に残す (S7a 修正)。保留が無ければ何もしない。
 */
async function consumePendingReplyDeletion(
  context: SenryuRuntimeContext,
  input: { sourceMessageId: string; replyMessageId: string },
  dependencies: SenryuDetectionDependencies,
): Promise<void> {
  const key = pendingDeletionKey(context.guildId, input.replyMessageId);
  const pending = pendingReplyDeletions.get(key);
  if (!pending) return;
  pendingReplyDeletions.delete(key);
  const recorder = resolveEventRecorder(context, dependencies);
  if (!recorder) return;
  try {
    await recorder.recordDeletionEvent(pending.type, {
      guildId: context.guildId,
      sourceMessageId: input.sourceMessageId,
      actorId: pending.actorId,
    });
  } catch (error) {
    context.logger.warn(
      { err: error, guildId: context.guildId },
      '川柳・俳句検出の削除イベント記録に失敗しました',
    );
  }
}

interface SenryuDeletedMessage {
  id: string;
  guildId: string | null;
  channelId?: string;
}

/**
 * 検出返信が手で消された場合の観測記録 (S7a、Issue #1283 §2)。
 * messageDelete は partials によりキャッシュ外でも発火し、id だけで
 * 突き合わせが成立する。削除者は分からないため actor は null。
 * Bot オフライン中の削除や一括削除 (messageDeleteBulk) は対象外。
 * 観測対象は検出返信 (reply_message_id) のみで、元メッセージ自体の
 * 削除は記録しない。全て fail-soft。
 */
export async function handleSenryuMessageDelete(
  context: SenryuRuntimeContext,
  message: SenryuDeletedMessage | undefined,
  dependencies: SenryuDetectionDependencies = {},
): Promise<void> {
  if (!message || !message.guildId || message.guildId !== context.guildId) return;

  const config = normalizeSenryuDetectionConfig(context.config);
  if (!config.enabled) return;

  const recorder = resolveEventRecorder(context, dependencies);
  if (!recorder) return;

  try {
    const detection = await recorder.findDetectionByReplyMessageId(context.guildId, message.id);
    if (!detection) {
      // 検出レコードの保存前に削除された可能性がある (返信の送信〜
      // 保存の間の削除)。保存完了時に消費される保留として登録する
      // (S7a 修正)。検出返信でないメッセージの削除も保留に入るが、
      // 返信IDは一意なため別の検出へ誤って付くことはない。
      rememberPendingReplyDeletion(context.guildId, message.id, {
        type: 'reply_deleted_observed',
        actorId: null,
      });
      return;
    }
    await recorder.recordDeletionEvent('reply_deleted_observed', {
      guildId: context.guildId,
      sourceMessageId: detection.sourceMessageId,
      actorId: null,
    });
  } catch (error) {
    context.logger.warn(
      { err: error, guildId: context.guildId },
      '川柳・俳句検出の削除観測の記録に失敗しました',
    );
  }
}

/**
 * 検出返信の本文 (設計書 §4、Issue #1217 で文案確定)。
 * 31 音形は「短歌っぽい」、17 音形は季語の有無で「俳句っぽい」/
 * 「川柳っぽい」と推定表示する (厳密な区別ではない)。
 */
export function buildDetectionContent(detection: VerseDetection): string {
  const phrases = detection.phrases.map((phrase) => phrase.text).join('／');
  return `${detectionHeadline(detection)}\n${phrases}`;
}

function detectionHeadline(detection: VerseDetection): string {
  if (detection.kind === 'tanka') {
    return '短歌っぽいのを検出しました！';
  }
  if (detection.seasonWords.length > 0) {
    return '俳句っぽいのを検出しました！';
  }
  return '川柳っぽいのを検出しました！';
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

/**
 * 検出返信のボタン行 (S5)。削除ボタンは従来どおり先頭に置き、
 * フィードバック (いいね／微妙) を票数ラベル付きで並べる。
 */
export function buildDetectionButtonRow(input: {
  originalAuthorId: string;
  sourceMessageId: string;
  counts: SenryuVoteCounts;
}): DiscordActionRowPayload {
  return {
    type: 1,
    components: [
      {
        type: 2,
        style: 4,
        label: '削除',
        custom_id: `${DELETE_BUTTON_CUSTOM_ID_PREFIX}${input.originalAuthorId}`,
      },
      {
        type: 2,
        style: 2,
        label: formatVoteButtonLabel('いいね', input.counts.like),
        custom_id: buildVoteButtonCustomId('like', input.sourceMessageId, input.originalAuthorId),
      },
      {
        type: 2,
        style: 2,
        label: formatVoteButtonLabel('微妙', input.counts.meh),
        custom_id: buildVoteButtonCustomId('meh', input.sourceMessageId, input.originalAuthorId),
      },
    ],
  };
}

/** 票数ラベル。0票のときは数字を付けない (例: 「いいね（3）」) */
export function formatVoteButtonLabel(baseLabel: string, count: number): string {
  return count > 0 ? `${baseLabel}（${count}）` : baseLabel;
}

export function buildVoteButtonCustomId(
  vote: SenryuVoteKind,
  sourceMessageId: string,
  originalAuthorId: string,
): string {
  return `${VOTE_BUTTON_CUSTOM_ID_PREFIX}${vote}:${sourceMessageId}:${originalAuthorId}`;
}

export interface ParsedSenryuVoteButton {
  vote: SenryuVoteKind;
  sourceMessageId: string;
  originalAuthorId: string;
}

/** 投票ボタンの customId を解析する。形式が違えば null */
export function parseVoteButtonCustomId(customId: string): ParsedSenryuVoteButton | null {
  if (!customId.startsWith(VOTE_BUTTON_CUSTOM_ID_PREFIX)) return null;
  const parts = customId.slice(VOTE_BUTTON_CUSTOM_ID_PREFIX.length).split(':');
  if (parts.length !== 3) return null;
  const [vote, sourceMessageId, originalAuthorId] = parts as [string, string, string];
  if (vote !== 'like' && vote !== 'meh') return null;
  if (!/^\d{1,20}$/.test(sourceMessageId) || !/^\d{1,20}$/.test(originalAuthorId)) return null;
  return { vote, sourceMessageId, originalAuthorId };
}

/** customId から元投稿者のIDを取り出す。形式が違えば null */
export function parseDeleteButtonCustomId(customId: string): string | null {
  if (!customId.startsWith(DELETE_BUTTON_CUSTOM_ID_PREFIX)) return null;
  const authorId = customId.slice(DELETE_BUTTON_CUSTOM_ID_PREFIX.length);
  return /^\d{1,20}$/.test(authorId) ? authorId : null;
}

/** 検出返信を削除できるのは元投稿者本人かメッセージ管理権限者だけ (x-embed と同じ権限モデル) */
export function canDeleteDetection(input: {
  requesterId: string;
  originalAuthorId: string;
  canManageMessages: boolean;
}): boolean {
  return input.requesterId === input.originalAuthorId || input.canManageMessages;
}

function canDeleteDetectionForInteraction(
  interaction: SenryuComponentInteraction,
  originalAuthorId: string,
): boolean {
  const canManageMessages =
    interaction.memberPermissions?.has(MANAGE_MESSAGES_PERMISSION) ??
    interaction.member?.permissions?.has(MANAGE_MESSAGES_PERMISSION) ??
    false;
  return canDeleteDetection({
    requesterId: interaction.user.id,
    originalAuthorId,
    canManageMessages,
  });
}

/** reply の戻り値 (discord.js の Message 想定) からメッセージIDを取り出す。取れなければ null */
function extractMessageId(replyResult: unknown): string | null {
  if (typeof replyResult !== 'object' || replyResult === null) return null;
  const id = (replyResult as { id?: unknown }).id;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

function rememberProcessedMessageId(messageId: string): boolean {
  if (processedMessageIds.has(messageId)) return false;
  processedMessageIds.add(messageId);
  if (processedMessageIds.size > MAX_PROCESSED_MESSAGE_IDS) {
    const oldest = processedMessageIds.values().next().value;
    if (oldest !== undefined) processedMessageIds.delete(oldest);
  }
  return true;
}

async function replyEphemeral(
  interaction: SenryuComponentInteraction,
  content: string,
): Promise<void> {
  try {
    await interaction.reply({ content, flags: EPHEMERAL_FLAG, allowedMentions: { parse: [] } });
  } catch {
    // 応答失敗は握りつぶす (Bot側の共通ハンドラが後段で処理する)
  }
}

export default senryuDetectionPlugin;
