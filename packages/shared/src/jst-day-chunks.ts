/**
 * JST (UTC+9) の日境界・時間境界で区間 [start, end) を分割する共通ロジック。
 *
 * 元は bot の community-activity.ts が voiceChunks / gameHourChunks として
 * 個別に持っていた按分で、外部ゲームセッション (apps/api, #1245) でも同じ
 * 按分が必要になったため共有化した。按分の定義は従来どおり:
 * - 日付キーは JST の暦日 (UTC の Date として 00:00:00.000Z で表す)
 * - 各チャンクは単一の JST 日 (hour 版は単一の JST 時) に収まる
 * - 秒未満は切り捨て、秒が正のチャンクだけを返す
 */

export interface JstDayChunk {
  date: Date;
  seconds: number;
}

export interface JstHourChunk {
  date: Date;
  hour: number;
  seconds: number;
}

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** JST の暦日を表す Date (その日の 00:00:00.000Z) を返す。 */
export function jstDateOf(value: Date): Date {
  const key = new Date(value.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);
  return new Date(`${key}T00:00:00.000Z`);
}

function splitByJstBoundary(
  start: Date,
  end: Date,
  nextBoundaryUtcMs: (local: Date) => number,
): JstHourChunk[] {
  const chunks: JstHourChunk[] = [];
  let cursor = start;
  while (cursor < end) {
    const local = new Date(cursor.getTime() + JST_OFFSET_MS);
    const chunkEnd = new Date(Math.min(end.getTime(), nextBoundaryUtcMs(local)));
    const seconds = Math.max(0, Math.floor((chunkEnd.getTime() - cursor.getTime()) / 1000));
    if (seconds > 0) chunks.push({ date: jstDateOf(cursor), hour: local.getUTCHours(), seconds });
    cursor = chunkEnd;
  }
  return chunks;
}

/** 区間を JST の日境界で割り、日ごとの秒数を返す (bot の旧 voiceChunks と同一)。 */
export function splitByJstDay(start: Date, end: Date): JstDayChunk[] {
  return splitByJstBoundary(
    start,
    end,
    (local) =>
      Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + 1) - JST_OFFSET_MS,
  ).map(({ date, seconds }) => ({ date, seconds }));
}

/** 区間を JST の時間境界で割り、(日, 時) ごとの秒数を返す (bot の旧 gameHourChunks と同一)。 */
export function splitByJstHour(start: Date, end: Date): JstHourChunk[] {
  return splitByJstBoundary(
    start,
    end,
    (local) =>
      Date.UTC(
        local.getUTCFullYear(),
        local.getUTCMonth(),
        local.getUTCDate(),
        local.getUTCHours() + 1,
      ) - JST_OFFSET_MS,
  );
}
