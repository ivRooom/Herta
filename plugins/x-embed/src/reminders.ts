import { randomUUID } from 'node:crypto';

/**
 * 「後で通知」リマインダー (S7 / #1205)。
 *
 * 展開メッセージの「後で通知」ボタンから登録されたリマインダーを DB
 * (`x_embed_reminders`) へ永続化し、予定時刻になったら対象ユーザーへ DM で
 * 通知する。時刻はすべて JST (UTC+9、日本には夏時間がないため固定オフセット)
 * で解釈する。
 */

export const REMINDER_STATUS_PENDING = 'pending';
export const REMINDER_STATUS_PROCESSING = 'processing';
export const REMINDER_STATUS_DELIVERED = 'delivered';
export const REMINDER_STATUS_FAILED = 'failed';

/** JST は UTC+9 固定 */
export const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** processing のまま滞留した行を再処理対象に戻すまでの時間 (送信中の二重処理は避ける) */
export const REMINDER_PROCESSING_STALE_MS = 5 * 60 * 1000;
/** 1回のスケジューラ実行で処理する最大件数 */
export const REMINDER_BATCH_LIMIT = 50;

export interface XEmbedReminderRecord {
  id: string;
  guildId: string;
  userId: string;
  tweetUrl: string;
  sourceMessageUrl: string;
  remindAt: Date;
  status: string;
  notifiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface XEmbedReminderCreateData {
  id: string;
  guildId: string;
  userId: string;
  tweetUrl: string;
  sourceMessageUrl: string;
  remindAt: Date;
  status: string;
}

/** Prisma の xEmbedReminder delegate のうち、このプラグインが使う操作だけを切り出した構造型 */
interface XEmbedReminderDelegate {
  create(args: { data: XEmbedReminderCreateData }): Promise<XEmbedReminderRecord>;
  findFirst(args: {
    where: Record<string, unknown>;
    orderBy?: Record<string, 'asc' | 'desc'>;
  }): Promise<XEmbedReminderRecord | null>;
  findMany(args: {
    where: Record<string, unknown>;
    orderBy?: Record<string, 'asc' | 'desc'>;
    take?: number;
  }): Promise<XEmbedReminderRecord[]>;
  update(args: {
    where: { id: string };
    data: Record<string, unknown>;
  }): Promise<XEmbedReminderRecord>;
  updateMany(args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }): Promise<{ count: number }>;
}

export interface XEmbedReminderPrismaClient {
  xEmbedReminder: XEmbedReminderDelegate;
}

export interface ScheduleReminderInput {
  guildId: string;
  userId: string;
  tweetUrl: string;
  sourceMessageUrl: string;
  remindAt: Date;
}

export interface ScheduleReminderResult {
  record: XEmbedReminderRecord;
  /** true = 新規登録、false = 既存 pending の時刻を上書き */
  created: boolean;
}

export interface XEmbedReminderStore {
  schedule(input: ScheduleReminderInput): Promise<ScheduleReminderResult>;
  listDue(now: Date, limit?: number): Promise<XEmbedReminderRecord[]>;
  /** 送信権を取る (pending / 滞留した processing のときだけ成功する) */
  claim(id: string, now: Date): Promise<boolean>;
  complete(id: string, status: 'delivered' | 'failed', at: Date): Promise<void>;
}

export function createXEmbedReminderStore(prisma: XEmbedReminderPrismaClient): XEmbedReminderStore {
  const delegate = prisma.xEmbedReminder;
  return {
    async schedule(input) {
      // 重複登録の扱い: 同一 Guild × 同一ユーザー × 同一ツイートに pending な
      // リマインダーが既にあれば、通知予定時刻を新しい指定で上書きする
      // (重複した DM が複数届く事態を避ける)。delivered / failed の履歴は対象外。
      const existing = await delegate.findFirst({
        where: {
          guildId: input.guildId,
          userId: input.userId,
          tweetUrl: input.tweetUrl,
          status: REMINDER_STATUS_PENDING,
        },
        orderBy: { createdAt: 'asc' },
      });
      if (existing) {
        const record = await delegate.update({
          where: { id: existing.id },
          data: { remindAt: input.remindAt, sourceMessageUrl: input.sourceMessageUrl },
        });
        return { record, created: false };
      }
      const record = await delegate.create({
        data: {
          id: randomUUID(),
          guildId: input.guildId,
          userId: input.userId,
          tweetUrl: input.tweetUrl,
          sourceMessageUrl: input.sourceMessageUrl,
          remindAt: input.remindAt,
          status: REMINDER_STATUS_PENDING,
        },
      });
      return { record, created: true };
    },

    async listDue(now, limit = REMINDER_BATCH_LIMIT) {
      const staleBefore = new Date(now.getTime() - REMINDER_PROCESSING_STALE_MS);
      return delegate.findMany({
        where: {
          remindAt: { lte: now },
          OR: [
            { status: REMINDER_STATUS_PENDING },
            { status: REMINDER_STATUS_PROCESSING, updatedAt: { lt: staleBefore } },
          ],
        },
        orderBy: { remindAt: 'asc' },
        take: limit,
      });
    },

    async claim(id, now) {
      const staleBefore = new Date(now.getTime() - REMINDER_PROCESSING_STALE_MS);
      const result = await delegate.updateMany({
        where: {
          id,
          OR: [
            { status: REMINDER_STATUS_PENDING },
            { status: REMINDER_STATUS_PROCESSING, updatedAt: { lt: staleBefore } },
          ],
        },
        data: { status: REMINDER_STATUS_PROCESSING },
      });
      return result.count === 1;
    },

    async complete(id, status, at) {
      await delegate.update({
        where: { id },
        data: { status, notifiedAt: at },
      });
    },
  };
}

export type ReminderPresetChoice = 'after-1h' | 'today-21';

/** プリセット選択から通知予定時刻を求める。'today-21' は JST の今日21時、過ぎていれば翌日21時 */
export function computeRemindAt(choice: ReminderPresetChoice, now: Date): Date {
  if (choice === 'after-1h') {
    return new Date(now.getTime() + 60 * 60 * 1000);
  }
  const jstNow = new Date(now.getTime() + JST_OFFSET_MS);
  const todayTwentyOneUtcMs =
    Date.UTC(jstNow.getUTCFullYear(), jstNow.getUTCMonth(), jstNow.getUTCDate(), 21, 0, 0, 0) -
    JST_OFFSET_MS;
  return new Date(
    todayTwentyOneUtcMs > now.getTime() ? todayTwentyOneUtcMs : todayTwentyOneUtcMs + DAY_MS,
  );
}

const CUSTOM_DATE_TIME_PATTERN =
  /^(?:(\d{4})[/-])?(\d{1,2})[/-](\d{1,2})(?:\s+|T)(\d{1,2}):(\d{2})$/;

/**
 * モーダルの日時入力を JST として解釈する。
 * 受け付ける形式: `2026/12/25 21:00` / `2026-12-25 21:00` / `12/25 21:00` (年省略時は JST の今年)。
 * 形式不正・実在しない日付・過去日時は null を返す。
 */
export function parseCustomRemindAt(input: string, now: Date): Date | null {
  const match = CUSTOM_DATE_TIME_PATTERN.exec(input.trim());
  if (!match) return null;
  const [, yearText, monthText, dayText, hourText, minuteText] = match;
  const jstNow = new Date(now.getTime() + JST_OFFSET_MS);
  const year = yearText ? Number(yearText) : jstNow.getUTCFullYear();
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0) - JST_OFFSET_MS;
  // Date.UTC の繰り上がり (2/31 → 3/3 等) を往復確認で弾く
  const roundTrip = new Date(utcMs + JST_OFFSET_MS);
  if (
    roundTrip.getUTCFullYear() !== year ||
    roundTrip.getUTCMonth() !== month - 1 ||
    roundTrip.getUTCDate() !== day ||
    roundTrip.getUTCHours() !== hour ||
    roundTrip.getUTCMinutes() !== minute
  ) {
    return null;
  }
  const result = new Date(utcMs);
  return result.getTime() > now.getTime() ? result : null;
}

/** 通知予定時刻の JST 表示 (`2026/12/25 21:00`) */
export function formatRemindAtJst(date: Date): string {
  const jst = new Date(date.getTime() + JST_OFFSET_MS);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${jst.getUTCFullYear()}/${pad(jst.getUTCMonth() + 1)}/${pad(jst.getUTCDate())} ${pad(jst.getUTCHours())}:${pad(jst.getUTCMinutes())}`;
}

/** DM 本文。ツイート URL と元メッセージへのリンクを含む */
export function buildReminderDmContent(record: XEmbedReminderRecord): string {
  return [
    '🔔 後で見返すリマインダーです',
    `ツイート: ${record.tweetUrl}`,
    `元の投稿: ${record.sourceMessageUrl}`,
  ].join('\n');
}

export interface ReminderLogSink {
  info(obj: Record<string, unknown>, msg?: string): void;
  warn(obj: Record<string, unknown>, msg?: string): void;
  error(obj: Record<string, unknown>, msg?: string): void;
}

export interface ProcessDueRemindersDependencies {
  store: XEmbedReminderStore;
  sendDirectMessage: (userId: string, content: string) => Promise<void>;
  now?: () => number;
  logger?: ReminderLogSink;
  limit?: number;
}

export interface ProcessDueRemindersResult {
  delivered: number;
  failed: number;
  skipped: number;
}

/**
 * 予定時刻を過ぎたリマインダーを消化する。
 * DM が送れない場合 (DM 閉鎖等) は fail-soft: ログに記録のみ残し、リマインダーは
 * failed として消化済みにする (再送しない)。送信権 (claim) を取れなかった行は
 * 他の処理が担当しているためスキップする。
 */
export async function processDueReminders(
  dependencies: ProcessDueRemindersDependencies,
): Promise<ProcessDueRemindersResult> {
  const now = new Date((dependencies.now ?? Date.now)());
  const due = await dependencies.store.listDue(now, dependencies.limit ?? REMINDER_BATCH_LIMIT);
  let delivered = 0;
  let failed = 0;
  let skipped = 0;
  for (const record of due) {
    const claimed = await dependencies.store.claim(record.id, now).catch(() => false);
    if (!claimed) {
      skipped += 1;
      continue;
    }
    try {
      await dependencies.sendDirectMessage(record.userId, buildReminderDmContent(record));
      await dependencies.store.complete(record.id, REMINDER_STATUS_DELIVERED, new Date());
      delivered += 1;
    } catch (error) {
      dependencies.logger?.warn(
        { err: error, reminderId: record.id, userId: record.userId },
        '後で通知のDM送信に失敗したため、リマインダーを消化済みにしました',
      );
      await dependencies.store
        .complete(record.id, REMINDER_STATUS_FAILED, new Date())
        .catch(() => undefined);
      failed += 1;
    }
  }
  return { delivered, failed, skipped };
}
