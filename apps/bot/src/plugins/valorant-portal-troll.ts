import { AttachmentBuilder, ChannelType, EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import type { Logger } from 'pino';
import { renderValorantTrollCard, VALORANT_TROLL_CARD_FILENAME } from './valorant-troll-card.js';
import type {
  ValorantPortalMemberInfo,
  ValorantPortalTrollAssignment,
  ValorantPortalTrollCategory,
  ValorantPortalTrollOperations,
  ValorantPortalTrollPostInput,
  ValorantPortalTrollPostOutcome,
  ValorantPortalTrollRarity,
} from './valorant-portal-api.js';

/**
 * VALORANT ポータル API の縛りガチャ結果投稿の実体 (S9-3、Herta #1127)。
 *
 * スタンドアロン縛りガチャの抽選結果 (ivrm-web の抽選エンジンが記録
 * した assignments) を受け取り、指定チャンネルへ Embed で投稿する。
 * 抽選の実行・記録・本人の抽選かどうかの検証は ivrm-web 側の責務で、
 * ここでは actor の Guild 所属 (ハンドラ側) とチャンネルの投稿
 * 可否だけを検証する。
 *
 * - 投稿はボタン操作起点のみ (このルート自体が呼び出しトリガーで、
 *   自動投稿の経路は作らない)
 * - メンションは飛ばさない: 送信は `allowedMentions: { parse: [] }`
 *   固定で、参加者名・トロール文は名前・本文として表示されるだけ
 * - 二重投稿防止は冪等キーのみ。メモリ上の短期保持 (TTL 10 分、
 *   actor 単位で名前空間化) で再送を弾き、永続化はしない
 *   (DB 変更なし。Bot 再起動で保持は消えるが、その場合も再投稿は
 *   利用者のボタン操作が起点になる)
 * - チャンネルが Guild 外・テキストでない・Bot が投稿不可の場合は
 *   fail-closed でエラーに倒す。送信そのものの失敗は記録せず、
 *   同じ冪等キーで再試行できるようにする
 * - S9-4 (Herta #1131) で結果カード画像の添付を追加した。Bot に
 *   ファイル添付 (AttachFiles) の権限がある場合だけ生成 PNG を
 *   Embed へ添付し、権限がない場合と生成に失敗した場合は Embed
 *   のみで投稿を成功させる (fail-soft。投稿可否の判定には影響
 *   しない)
 */

export interface ValorantPortalTrollDeps {
  /** Bot の Discord client (`Bot.getValorantPortalDiscordClient`) */
  client: unknown;
  guildId: string;
  logger: Logger;
  /** テスト用の時刻差し替え (既定は Date.now) */
  now?: () => number;
  /** テスト用の結果カード描画の差し替え (既定は実描画) */
  renderCard?: (assignments: readonly ValorantPortalTrollAssignment[]) => Promise<Buffer>;
}

/** 冪等キーの保持期間。再送の二重投稿を防ぐための短期保持のみ */
export const VALORANT_TROLL_POST_IDEMPOTENCY_TTL_MS = 10 * 60 * 1_000;
/** 保持件数の上限。超過分は古いものから破棄する */
export const VALORANT_TROLL_POST_IDEMPOTENCY_MAX_ENTRIES = 512;

export const VALORANT_TROLL_RARITY_LABELS: Record<ValorantPortalTrollRarity, string> = {
  normal: 'ノーマル',
  rare: 'レア',
  super_rare: 'スーパーレア',
  ultra_rare: 'ウルトラレア',
};

export const VALORANT_TROLL_CATEGORY_LABELS: Record<ValorantPortalTrollCategory, string> = {
  troll: 'トロール',
  punishment: '罰ゲーム',
  settings: '設定変更',
  custom: 'カスタム専用',
};

/** Embed の色は結果内の最高レアリティに合わせる (ポータルの結果カードの色調と対応) */
export const VALORANT_TROLL_RARITY_COLORS: Record<ValorantPortalTrollRarity, number> = {
  normal: 0x99aab5,
  rare: 0x3498db,
  super_rare: 0x9b59b6,
  ultra_rare: 0xf1c40f,
};

/** 全員が縛りオフで色の決め手が無いときの色 (VALORANT レッド) */
export const VALORANT_TROLL_RESULT_DEFAULT_COLOR = 0xff4655;

const RARITY_RANK: Record<ValorantPortalTrollRarity, number> = {
  normal: 0,
  rare: 1,
  super_rare: 2,
  ultra_rare: 3,
};

export interface ValorantTrollResultEmbedData {
  title: string;
  color: number;
  fields: { name: string; value: string }[];
}

/**
 * 抽選結果から Embed の中身を組み立てる純粋関数。参加者ごとに
 * 1 フィールド (名前 = 参加者名、値 = レアリティ + カテゴリ +
 * トロール文)、縛りオフの参加者はその旨だけを示す。
 */
export function buildValorantTrollResultEmbed(
  assignments: readonly ValorantPortalTrollAssignment[],
): ValorantTrollResultEmbedData {
  let color = VALORANT_TROLL_RESULT_DEFAULT_COLOR;
  let bestRank = -1;
  const fields = assignments.map((assignment) => {
    const troll = assignment.troll;
    if (!troll) return { name: assignment.participantName, value: '縛りオフ（対象外）' };
    if (RARITY_RANK[troll.rarity] > bestRank) {
      bestRank = RARITY_RANK[troll.rarity];
      color = VALORANT_TROLL_RARITY_COLORS[troll.rarity];
    }
    return {
      name: assignment.participantName,
      value:
        `**${VALORANT_TROLL_RARITY_LABELS[troll.rarity]}**` +
        `（${VALORANT_TROLL_CATEGORY_LABELS[troll.category]}）\n${troll.text}`,
    };
  });
  return { title: '🎲 VALORANT 縛りガチャ結果', color, fields };
}

// ---------------------------------------------------------------------------
// Discord client の構造型 (valorant.ts の RecruitmentClientLike と同じ作法)
// ---------------------------------------------------------------------------

interface TrollPostChannelLike {
  id: string;
  guildId: string;
  type: number;
  isTextBased: () => boolean;
  permissionsFor: (member: unknown) => { has: (permissions: unknown) => boolean } | null;
  send: (options: unknown) => Promise<{ id: string }>;
}

interface TrollPostGuildLike {
  id: string;
  members: { me: unknown };
  channels: { fetch: (channelId: string) => Promise<TrollPostChannelLike | null> };
}

interface TrollPostClientLike {
  guilds: { cache: { get: (guildId: string) => TrollPostGuildLike | undefined } };
}

interface TrollPostRecord {
  messageId: string;
  expiresAt: number;
}

export function createValorantPortalTrollOperations(
  deps: ValorantPortalTrollDeps,
): ValorantPortalTrollOperations {
  const now = deps.now ?? (() => Date.now());
  /** 冪等キーの短期保持。キーは actor 単位で名前空間化する */
  const posted = new Map<string, TrollPostRecord>();

  function sweepExpired(): void {
    const current = now();
    for (const [key, record] of posted) {
      if (record.expiresAt <= current) posted.delete(key);
    }
  }

  async function resolvePostableChannel(
    channelId: string,
  ): Promise<
    | { status: 'ok'; channel: TrollPostChannelLike; canAttach: boolean }
    | { status: 'channel_not_found' | 'channel_not_postable' | 'unavailable' }
  > {
    const candidate = deps.client as TrollPostClientLike | null;
    const guild = candidate?.guilds?.cache?.get(deps.guildId);
    if (!guild) return { status: 'unavailable' };
    let channel: TrollPostChannelLike | null;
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
    if (
      !permissions?.has([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
      ])
    ) {
      return { status: 'channel_not_postable' };
    }
    // ファイル添付は投稿可否とは分けて判定する。権限が無くても
    // Embed のみの投稿は成功させる (S9-4 の fail-soft)
    const canAttach = permissions.has(PermissionFlagsBits.AttachFiles);
    return { status: 'ok', channel, canAttach };
  }

  return {
    async postResult(
      actor: ValorantPortalMemberInfo,
      input: ValorantPortalTrollPostInput,
    ): Promise<ValorantPortalTrollPostOutcome> {
      sweepExpired();
      const storeKey = `${actor.userId}:${input.idempotencyKey}`;
      const existing = posted.get(storeKey);
      if (existing) {
        return { status: 'ok', messageId: existing.messageId, alreadyPosted: true };
      }
      const resolved = await resolvePostableChannel(input.channelId);
      if (resolved.status !== 'ok') return { status: resolved.status };
      const embed = buildValorantTrollResultEmbed(input.assignments);
      const embedBuilder = new EmbedBuilder()
        .setTitle(embed.title)
        .setColor(embed.color)
        .addFields(embed.fields)
        .setTimestamp(new Date(now()));
      // 結果カード画像 (S9-4)。生成に失敗しても Embed のみで
      // 投稿する fail-soft とし、投稿自体の成否には影響させない
      let card: Buffer | null = null;
      if (resolved.canAttach) {
        try {
          card = await (deps.renderCard ?? renderValorantTrollCard)(input.assignments);
          embedBuilder.setImage(`attachment://${VALORANT_TROLL_CARD_FILENAME}`);
        } catch (error) {
          deps.logger.warn(
            {
              guildId: deps.guildId,
              channelId: input.channelId,
              errorName: error instanceof Error ? error.name : 'UnknownError',
            },
            'VALORANT縛りガチャ結果カードの生成に失敗したためEmbedのみで投稿する',
          );
        }
      }
      let messageId: string;
      try {
        const message = await resolved.channel.send({
          embeds: [embedBuilder],
          ...(card
            ? {
                files: [new AttachmentBuilder(card, { name: VALORANT_TROLL_CARD_FILENAME })],
              }
            : {}),
          // 名前表示のみでメンションは飛ばさない (確定判断)
          allowedMentions: { parse: [] },
        });
        messageId = message.id;
      } catch (error) {
        // 送信失敗は冪等キーへ記録しない (同じキーで再試行できる)
        deps.logger.warn(
          {
            guildId: deps.guildId,
            channelId: input.channelId,
            errorName: error instanceof Error ? error.name : 'UnknownError',
          },
          'VALORANT縛りガチャ結果のDiscord投稿に失敗',
        );
        return { status: 'unavailable' };
      }
      posted.set(storeKey, {
        messageId,
        expiresAt: now() + VALORANT_TROLL_POST_IDEMPOTENCY_TTL_MS,
      });
      while (posted.size > VALORANT_TROLL_POST_IDEMPOTENCY_MAX_ENTRIES) {
        const oldest = posted.keys().next().value;
        if (oldest === undefined) break;
        posted.delete(oldest);
      }
      return { status: 'ok', messageId };
    },
  };
}
