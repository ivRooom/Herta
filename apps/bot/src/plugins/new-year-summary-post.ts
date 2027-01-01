import { AttachmentBuilder, ChannelType, PermissionFlagsBits } from 'discord.js';
import type { Logger } from 'pino';
import type { ValorantPortalMemberInfo } from './valorant-portal-api.js';
import type {
  NewYearAnnouncePostInput,
  NewYearSummaryPostInput,
  NewYearSummaryPostOperations,
  NewYearSummaryPostOutcome,
} from './new-year-portal-api.js';

/**
 * 新春ストーリーまとめ投稿の実体 (S5b-1、ivrm-web #2627 の Herta 側)。
 *
 * ivrm-web の Admin で運営がプレビュー確認したまとめ画像 (表紙 /
 * 抱負ボード / ピックアップ) と投稿文を受け取り、固定チャンネルへ
 * 1 メッセージ (本文 + 画像添付) で投稿する。画像の検証 (PNG /
 * sha256 照合 / 構成) はハンドラ (new-year-portal-api.ts) 側で
 * 済んでいる前提で、ここではチャンネルの投稿可否と冪等だけを見る。
 *
 * - 投稿はボタン操作起点のみ (このルート自体が呼び出しトリガーで、
 *   自動投稿の経路は作らない)
 * - メンションは飛ばさない: 送信は `allowedMentions: { parse: [] }`
 *   固定
 * - チャンネルが Guild 外・テキストでない・Bot が投稿不可の場合
 *   は fail-closed でエラーに倒す。**画像が本体のため、AttachFiles
 *   権限が無い場合も投稿不可として失敗を返す** (縛りガチャ投稿の
 *   Embed のみで成功させる fail-soft は採用しない)
 * - 二重投稿防止は冪等キーのみ。メモリ上の保持 (TTL 7 日、actor
 *   単位で名前空間化) で再送を弾き、永続化はしない (DB 変更なし。
 *   年 1 回の投稿で件数はごく少ないため保持上限も小さく取る)。
 *   Bot 再起動で保持は消えるが、その場合も再投稿は利用者のボタン
 *   操作が起点になる (投稿後の再押下禁止は運用手順で担保する)
 * - 送信そのものの失敗は記録せず、同じ冪等キーで再試行できる
 *   ようにする
 * - 同じキーへの呼び出しが重なった場合は、最初の await (チャン
 *   ネル解決) の前に in-flight の promise を予約し、重なった側は
 *   それを共有する。予約がないと両方が posted を見逃して二重投稿
 *   になる。予約は決着時に必ず外し、成功結果だけを posted に残す
 *   ため、失敗した送信は重なりの有無にかかわらず再試行できる
 */

export interface NewYearSummaryPostDeps {
  /** Bot の Discord client (`Bot.getValorantPortalDiscordClient`) */
  client: unknown;
  guildId: string;
  logger: Logger;
  /** テスト用の時刻差し替え (既定は Date.now) */
  now?: () => number;
}

/** 冪等キーの保持期間。年 1 回の投稿の再送防止に 7 日取る */
export const NEW_YEAR_SUMMARY_POST_IDEMPOTENCY_TTL_MS = 7 * 24 * 60 * 60 * 1_000;
/** 保持件数の上限。超過分は古いものから破棄する */
export const NEW_YEAR_SUMMARY_POST_IDEMPOTENCY_MAX_ENTRIES = 64;

// ---------------------------------------------------------------------------
// Discord client の構造型 (valorant-portal-troll.ts と同じ作法)
// ---------------------------------------------------------------------------

interface SummaryPostChannelLike {
  id: string;
  guildId: string;
  type: number;
  isTextBased: () => boolean;
  permissionsFor: (member: unknown) => { has: (permissions: unknown) => boolean } | null;
  send: (options: unknown) => Promise<{ id: string }>;
}

interface SummaryPostGuildLike {
  id: string;
  members: { me: unknown };
  channels: { fetch: (channelId: string) => Promise<SummaryPostChannelLike | null> };
}

interface SummaryPostClientLike {
  guilds: { cache: { get: (guildId: string) => SummaryPostGuildLike | undefined } };
}

interface SummaryPostRecord {
  messageId: string;
  expiresAt: number;
}

const SUMMARY_REQUIRED_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.AttachFiles,
];

const ANNOUNCE_REQUIRED_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
];

export function createNewYearSummaryPostOperations(
  deps: NewYearSummaryPostDeps,
): NewYearSummaryPostOperations {
  const now = deps.now ?? (() => Date.now());
  /** 冪等キーの保持。キーは actor 単位で名前空間化する */
  const posted = new Map<string, SummaryPostRecord>();
  /**
   * 処理中の冪等キーの予約。チャンネル解決 (最初の await) より前に
   * 登録し、同じキーへの重なった呼び出しは同じ promise を共有する。
   * 決着時に必ず削除し、成功結果は posted 側に残るため、失敗時は
   * 予約が外れるだけで同じキーで再試行できる
   */
  const inFlight = new Map<string, Promise<NewYearSummaryPostOutcome>>();

  function sweepExpired(): void {
    const current = now();
    for (const [key, record] of posted) {
      if (record.expiresAt <= current) posted.delete(key);
    }
  }

  function recordPosted(storeKey: string, messageId: string): void {
    posted.set(storeKey, {
      messageId,
      expiresAt: now() + NEW_YEAR_SUMMARY_POST_IDEMPOTENCY_TTL_MS,
    });
    while (posted.size > NEW_YEAR_SUMMARY_POST_IDEMPOTENCY_MAX_ENTRIES) {
      const oldest = posted.keys().next().value;
      if (oldest === undefined) break;
      posted.delete(oldest);
    }
  }

  async function resolvePostableChannel(
    channelId: string,
    requiredPermissions: readonly bigint[],
  ): Promise<
    | { status: 'ok'; channel: SummaryPostChannelLike }
    | { status: 'channel_not_found' | 'channel_not_postable' | 'unavailable' }
  > {
    const candidate = deps.client as SummaryPostClientLike | null;
    const guild = candidate?.guilds?.cache?.get(deps.guildId);
    if (!guild) return { status: 'unavailable' };
    let channel: SummaryPostChannelLike | null;
    try {
      channel = await guild.channels.fetch(channelId);
    } catch {
      return { status: 'channel_not_found' };
    }
    if (
      !channel ||
      channel.guildId !== deps.guildId ||
      (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) ||
      !channel.isTextBased()
    ) {
      return { status: 'channel_not_found' };
    }
    const me = guild.members.me;
    if (!me) return { status: 'unavailable' };
    const permissions = channel.permissionsFor(me);
    if (!permissions?.has(requiredPermissions)) {
      return { status: 'channel_not_postable' };
    }
    return { status: 'ok', channel };
  }

  async function executePost(
    storeKey: string,
    channelId: string,
    buildSendOptions: () => unknown,
    requiredPermissions: readonly bigint[],
    failureMessage: string,
  ): Promise<NewYearSummaryPostOutcome> {
    const resolved = await resolvePostableChannel(channelId, requiredPermissions);
    if (resolved.status !== 'ok') return { status: resolved.status };
    let messageId: string;
    try {
      const message = await resolved.channel.send(buildSendOptions());
      messageId = message.id;
    } catch (error) {
      // 送信失敗は冪等キーへ記録しない (同じキーで再試行できる)
      deps.logger.warn(
        {
          guildId: deps.guildId,
          channelId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        },
        failureMessage,
      );
      return { status: 'unavailable' };
    }
    recordPosted(storeKey, messageId);
    return { status: 'ok', messageId };
  }

  async function runIdempotentPost(
    actor: ValorantPortalMemberInfo,
    idempotencyKey: string,
    execute: (storeKey: string) => Promise<NewYearSummaryPostOutcome>,
  ): Promise<NewYearSummaryPostOutcome> {
    sweepExpired();
    const storeKey = `${actor.userId}:${idempotencyKey}`;
    const existing = posted.get(storeKey);
    if (existing) {
      return { status: 'ok', messageId: existing.messageId, alreadyPosted: true };
    }
    // 重なった呼び出しは、先行側が予約した promise を共有して結果を待つ
    const pending = inFlight.get(storeKey);
    if (pending) return pending;
    // 最初の await (execute 内のチャンネル解決) の前に予約を登録する。
    // ここから inFlight.set まで await を挟まないため、重なった呼び出しが
    // 予約を見逃すことはない
    const task = execute(storeKey);
    inFlight.set(storeKey, task);
    try {
      return await task;
    } finally {
      // 決着したら予約を外す。成功結果は posted に残り、失敗時は
      // 予約が外れるだけで posted には書かれない (再試行可能)
      if (inFlight.get(storeKey) === task) inFlight.delete(storeKey);
    }
  }

  return {
    async postSummary(
      actor: ValorantPortalMemberInfo,
      input: NewYearSummaryPostInput,
    ): Promise<NewYearSummaryPostOutcome> {
      return runIdempotentPost(actor, input.idempotencyKey, (storeKey) =>
        executePost(
          storeKey,
          input.channelId,
          () => ({
            content: input.content,
            files: input.images.map(
              (image) => new AttachmentBuilder(image.data, { name: image.filename }),
            ),
            // 名前表示のみでメンションは飛ばさない (確定判断)
            allowedMentions: { parse: [] },
          }),
          // 画像が本体のため AttachFiles も必須に含める (fail-closed)
          SUMMARY_REQUIRED_PERMISSIONS,
          '新春ストーリーまとめのDiscord投稿に失敗',
        ),
      );
    },
    async postAnnounce(
      actor: ValorantPortalMemberInfo,
      input: NewYearAnnouncePostInput,
    ): Promise<NewYearSummaryPostOutcome> {
      return runIdempotentPost(actor, input.idempotencyKey, (storeKey) =>
        executePost(
          storeKey,
          input.channelId,
          () => ({
            content: input.content,
            // メンションは飛ばさない (まとめ投稿と同じ扱い)
            allowedMentions: { parse: [] },
          }),
          // 平文告知のため ViewChannel + SendMessages のみ要求する
          ANNOUNCE_REQUIRED_PERMISSIONS,
          '新春ストーリー開幕告知のDiscord投稿に失敗',
        ),
      );
    },
  };
}
