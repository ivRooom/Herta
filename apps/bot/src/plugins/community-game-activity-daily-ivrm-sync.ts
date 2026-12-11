import { createHmac, randomUUID } from 'node:crypto';
import type { PrismaClient } from '@herta/db';
import type { Logger } from '@herta/logger';
import {
  ACTIVITY_DAILY_WINDOW_DAYS,
  activityDailyDateKeys,
  activityDailyRangeDateKeys,
  type ActivityDailySyncConfig,
} from './community-activity-daily-ivrm-sync.js';

/**
 * Year Recap (ivrm-web #2568) 向けのゲーム別日次活動 push。
 *
 * Herta が Presence から収集している `community_game_activity_daily`
 * (guild × user × activity_name × JST日 → プレイ秒数) を、ivrm-web
 * apps/api の新規エンドポイント `POST /v1/herta/game-activity-daily` へ
 * 署名付きで送る。通常同期は activity-daily と同じ1時間間隔・直近8日窓で
 * 送り、受信側が (user, date, activity_name) 単位で置換 upsert する
 * (再送・再集計に冪等)。
 *
 * 有効化条件・共有鍵・guild は activity-daily 同期と共用する
 * (`HERTA_ACTIVITY_DAILY_SYNC_ENABLED` 等)。署名は同じ HMAC-SHA256
 * canonical (`POST\nPATH\nTIMESTAMP\nEVENT_ID\nBODY`)。
 * 送信は fail-soft で、失敗しても Bot の他機能には影響せず、次回 cycle で
 * 同じ窓を再送する。
 *
 * 契約上の前提 (ivrm-web 側 PR が未着地の場合はこの形で実装):
 * - body: `{ schemaVersion: 1, eventId, guildId, rows: [{ discordUserId,
 *   activityDate, activityName, seconds }] }`、バックフィル時は
 *   `backfill: true` を追加する。
 * - 受信側は (guild, user, date, activity_name) で置換 upsert し冪等。
 */

export const GAME_ACTIVITY_DAILY_REQUEST_PATH = '/v1/herta/game-activity-daily';
const REQUEST_TIMEOUT_MS = 5_000;

/** 1リクエストあたりの最大行数 (通常同期・バックフィル共通)。 */
export const GAME_ACTIVITY_DAILY_PUSH_CHUNK_SIZE = 500;

export interface GameActivityDailyRow {
  discordUserId: string;
  /** JST カレンダー日 (YYYY-MM-DD)。 */
  activityDate: string;
  /** Discord Presence の activity 名 (raw、最大128文字)。 */
  activityName: string;
  /** その日のプレイ秒数。 */
  seconds: number;
}

export interface GameActivityDailySyncRequest {
  url: string;
  init: { method: 'POST'; headers: Record<string, string>; body: string };
}

export interface GameActivityDailySyncRequestOptions {
  /** 年範囲バックフィル送信時に true (受信側の backfill モード用)。 */
  backfill?: boolean;
  /**
   * バックフィル対象期間の開始日 (YYYY-MM-DD、両端含む)。受信側は
   * backfill 時に必須とし、全行が [rangeStart, rangeEnd] の閉区間内に
   * あることを検証する。backfill 時のみ rangeEnd と対で送る。
   */
  rangeStart?: string;
  /** バックフィル対象期間の終了日 (YYYY-MM-DD、両端含む)。 */
  rangeEnd?: string;
}

/** `community_game_activity_daily.activity_date` の格納形 (JST 日付キーを UTC 0時として持つ)。 */
function storedActivityDate(dateKey: string): Date {
  return new Date(`${dateKey}T00:00:00.000Z`);
}

/** payload の行順を安定させる (date → user → activityName の昇順)。 */
export function sortGameActivityDailyRows(
  rows: readonly GameActivityDailyRow[],
): GameActivityDailyRow[] {
  return [...rows].sort((a, b) => {
    if (a.activityDate !== b.activityDate) return a.activityDate < b.activityDate ? -1 : 1;
    if (a.discordUserId !== b.discordUserId) return a.discordUserId < b.discordUserId ? -1 : 1;
    if (a.activityName !== b.activityName) return a.activityName < b.activityName ? -1 : 1;
    return 0;
  });
}

/** 同期窓 (直近8日) のゲーム別行を正本から集める。 */
export async function collectGameActivityDailyRows(
  prisma: PrismaClient,
  guildId: string,
  now: Date,
): Promise<GameActivityDailyRow[]> {
  return collectGameActivityDailyRowsForKeys(prisma, guildId, activityDailyDateKeys(now));
}

/** 任意期間 (両端含む) のバックフィル用 collect。 */
export async function collectGameActivityDailyRowsForRange(
  prisma: PrismaClient,
  guildId: string,
  fromKey: string,
  toKey: string,
): Promise<GameActivityDailyRow[]> {
  return collectGameActivityDailyRowsForKeys(
    prisma,
    guildId,
    activityDailyRangeDateKeys(fromKey, toKey),
  );
}

async function collectGameActivityDailyRowsForKeys(
  prisma: PrismaClient,
  guildId: string,
  dateKeys: readonly string[],
): Promise<GameActivityDailyRow[]> {
  if (dateKeys.length === 0) return [];
  const firstKey = dateKeys[0]!;
  const lastKey = dateKeys[dateKeys.length - 1]!;

  const storedRows = await prisma.communityGameActivityDaily.findMany({
    where: {
      guildId,
      activityDate: {
        gte: storedActivityDate(firstKey),
        lte: storedActivityDate(lastKey),
      },
    },
    select: { userId: true, activityDate: true, activityName: true, value: true },
  });

  const rows: GameActivityDailyRow[] = [];
  for (const row of storedRows) {
    const activityName = row.activityName.trim();
    if (!activityName) continue;
    const seconds = Number(row.value);
    if (!Number.isSafeInteger(seconds) || seconds < 0) continue;
    rows.push({
      discordUserId: row.userId,
      activityDate: row.activityDate.toISOString().slice(0, 10),
      activityName,
      seconds,
    });
  }
  return sortGameActivityDailyRows(rows);
}

/** 日付キーの窓が ACTIVITY_DAILY_WINDOW_DAYS と一致することの型レベルの固定。 */
export const GAME_ACTIVITY_DAILY_WINDOW_DAYS = ACTIVITY_DAILY_WINDOW_DAYS;

/**
 * activity-daily 同期と同じ canonical で署名する。ネットワークI/Oを
 * 含まないため単体テストで検証できる。
 */
export function buildGameActivityDailySyncRequest(
  config: ActivityDailySyncConfig,
  eventId: string,
  rows: readonly GameActivityDailyRow[],
  timestamp: string,
  options: GameActivityDailySyncRequestOptions = {},
): GameActivityDailySyncRequest {
  const body = JSON.stringify({
    schemaVersion: 1,
    eventId,
    guildId: config.guildId,
    ...(options.backfill
      ? {
          backfill: true,
          ...(options.rangeStart ? { rangeStart: options.rangeStart } : {}),
          ...(options.rangeEnd ? { rangeEnd: options.rangeEnd } : {}),
        }
      : {}),
    rows: rows.map((row) => ({
      discordUserId: row.discordUserId,
      activityDate: row.activityDate,
      activityName: row.activityName,
      seconds: row.seconds,
    })),
  });
  const canonical = ['POST', GAME_ACTIVITY_DAILY_REQUEST_PATH, timestamp, eventId, body].join('\n');
  const signature = createHmac('sha256', config.secret).update(canonical).digest('hex');

  return {
    url: `${config.apiBaseUrl}${GAME_ACTIVITY_DAILY_REQUEST_PATH}`,
    init: {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-IVRM-Timestamp': timestamp,
        'X-IVRM-Event-Id': eventId,
        'X-IVRM-Signature': signature,
      },
      body,
    },
  };
}

export interface GameActivityDailyPushOptions extends GameActivityDailySyncRequestOptions {
  /** 1リクエストあたりの最大行数 (既定 GAME_ACTIVITY_DAILY_PUSH_CHUNK_SIZE)。 */
  chunkSize?: number;
  /**
   * true の場合、404 (受信側未着地) も失敗として扱う。バックフィルは
   * 未着地のまま「完了」扱いになることを防ぐためこちらを使う。
   */
  treatNotFoundAsFailure?: boolean;
}

/**
 * ゲーム別日次の push。行を chunkSize ごとに分け、各 chunk を独立した
 * eventId で送る。全 chunk が受理 (2xx、または通常モードでの 404) された
 * 場合のみ true を返す (呼び出し側の通常同期は戻り値を無視してよい)。
 * 行が無い cycle では送らない。例外は投げない。
 */
export async function pushGameActivityDailyToIvrmWeb(
  config: ActivityDailySyncConfig,
  rows: readonly GameActivityDailyRow[],
  logger: Logger,
  options: GameActivityDailyPushOptions = {},
): Promise<boolean> {
  const chunkSize = Math.max(
    1,
    Math.trunc(options.chunkSize ?? GAME_ACTIVITY_DAILY_PUSH_CHUNK_SIZE),
  );
  let allOk = true;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const eventId = randomUUID();
    const request = buildGameActivityDailySyncRequest(
      config,
      eventId,
      chunk,
      new Date().toISOString(),
      {
        backfill: options.backfill,
        rangeStart: options.rangeStart,
        rangeEnd: options.rangeEnd,
      },
    );
    try {
      const response = await fetch(request.url, {
        ...request.init,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok && (response.status !== 404 || options.treatNotFoundAsFailure)) {
        allOk = false;
        logger.warn(
          { status: response.status, eventId, rowCount: chunk.length },
          'ivrm-webへのゲーム別日次活動同期が失敗しました',
        );
      }
    } catch (error) {
      allOk = false;
      logger.warn(
        { err: error, eventId, rowCount: chunk.length },
        'ivrm-webへのゲーム別日次活動同期でリクエストに失敗しました',
      );
    }
  }
  return allOk;
}
