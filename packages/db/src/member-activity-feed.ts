import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * apps/bot/src/plugins/activity-log-repository.tsのMemberActivityEventType相当。
 * packages/dbはapps/bot/src/をimportできないため、同じ文字列集合を独立して保持する
 * (mbti-stats-analytics.tsが独自にMbtiAxis等を再定義しているのと同じ事情)。
 */
export type MemberActivityFeedItem = {
  id: string;
  userId: string | null;
  event: string;
  channelId: string | null;
  messageId: string | null;
  metadata: Record<string, unknown> | null;
  occurredAt: string;
};

export interface MemberActivityFeedFilters {
  guildId: string;
  from?: Date | null;
  toExclusive?: Date | null;
  /**
   * event種別の完全一致フィルタ(Admin向けprojection API用)。queryの部分一致とは
   * 独立にANDで効く。種別は文字列として汎用的に扱うため、bot側で追加された
   * 新種別(channel_overwrite_*等)もこの関数の変更なしに指定できる。
   */
  event?: string | null;
  /** userIdカラムへの完全一致フィルタ(event種別によっては実行者が入る。呼び出し側の解釈に委ねる)。 */
  userId?: string | null;
  /**
   * metadata.targetUserIdへの完全一致フィルタ(対象軸)。role_add / role_remove /
   * member_timeout_add / member_timeout_remove / member_ban / member_unban /
   * member_leave / message_deleteは
   * userIdに実行者が入り対象者はmetadata.targetUserIdへ入るため、「受けた側」で
   * 引くにはこのフィルタが要る(ivrm-web #2869)。JSON path比較のため完全一致のみ
   * (countRecentUserEventsと同じ方式)。userId等の他フィルタとはANDで効く。
   */
  targetUserId?: string | null;
  /** channelIdカラムへの完全一致フィルタ。 */
  channelId?: string | null;
  /** event種別・userId・channelId・messageIdに対する部分一致検索(大小無視)。 */
  query?: string | null;
  page?: number;
  pageSize?: number;
}

const MAX_QUERY_LENGTH = 100;

export interface MemberActivityFeedResult {
  items: MemberActivityFeedItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 50;

/**
 * Studioの監査ログ統合ビューとAdmin向けread-only projection API
 * (apps/studio/src/lib/member-activity-read.ts)向けに、Discord側のgatewayイベント
 * (メッセージ編集/削除・チャンネル作成/削除・Role付与等)をguildId+期間で検索する。
 * 本文(メッセージ内容)はselectに含めない(PIIを統合ビュー・外部projectionへ漏らさない)。
 */
export async function searchMemberActivityEvents(
  prisma: PrismaClient,
  filters: MemberActivityFeedFilters,
): Promise<MemberActivityFeedResult> {
  const page = Math.max(1, Math.trunc(filters.page ?? 1));
  const pageSize = Math.max(
    1,
    Math.min(MAX_PAGE_SIZE, Math.trunc(filters.pageSize ?? DEFAULT_PAGE_SIZE)),
  );

  const occurredAt: Prisma.DateTimeFilter = {};
  if (filters.from) occurredAt.gte = filters.from;
  if (filters.toExclusive) occurredAt.lt = filters.toExclusive;

  const query = filters.query?.trim().slice(0, MAX_QUERY_LENGTH) || null;

  const where: Prisma.MemberActivityEventWhereInput = {
    guildId: filters.guildId,
    ...(filters.event ? { event: filters.event } : {}),
    ...(filters.userId ? { userId: filters.userId } : {}),
    ...(filters.targetUserId
      ? { metadata: { path: ['targetUserId'], equals: filters.targetUserId } }
      : {}),
    ...(filters.channelId ? { channelId: filters.channelId } : {}),
    ...(filters.from || filters.toExclusive ? { occurredAt } : {}),
    ...(query
      ? {
          OR: [
            { event: { contains: query, mode: 'insensitive' } },
            { userId: { contains: query, mode: 'insensitive' } },
            { channelId: { contains: query, mode: 'insensitive' } },
            { messageId: { contains: query, mode: 'insensitive' } },
            // role_add/role_remove/nickname_update/member_timeout_*/member_ban/
            // member_unban/member_leave/message_deleteはuserIdに実行者(解決できた場合)
            // が入り、対象者はmetadata.targetUserIdへ入る(PR #488参照)。対象者のIDで
            // 検索した際にもこれらの行がヒットするようにする。JSON path比較のため
            // userId等と異なり完全一致のみ(部分一致は未対応)。
            { metadata: { path: ['targetUserId'], equals: query } },
          ],
        }
      : {}),
  };

  const total = await prisma.memberActivityEvent.count({ where });
  // 保持期間のpruneやイベント発生タイミングの関係で件数が変わった後に古いpage番号で
  // リクエストされた場合、clampせずにそのままskipへ使うと「以前のページにはデータが
  // あるのに空結果」になってしまう。searchCommandExecutionEventsと同じ考え方でここでも
  // 必ずclampする。
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const clampedPage = Math.min(page, totalPages);
  const rows = await prisma.memberActivityEvent.findMany({
    where,
    orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
    skip: (clampedPage - 1) * pageSize,
    take: pageSize,
    select: {
      id: true,
      userId: true,
      event: true,
      channelId: true,
      messageId: true,
      metadata: true,
      occurredAt: true,
    },
  });

  return {
    items: rows.map((row) => ({
      id: row.id,
      userId: row.userId,
      event: row.event,
      channelId: row.channelId,
      messageId: row.messageId,
      metadata: row.metadata as Record<string, unknown> | null,
      occurredAt: row.occurredAt.toISOString(),
    })),
    total,
    page: clampedPage,
    pageSize,
    totalPages,
  };
}
