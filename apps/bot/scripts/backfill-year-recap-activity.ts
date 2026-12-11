/**
 * Year Recap (ivrm-web #2568) 向けの一回限りバックフィルスクリプト。
 *
 * 指定期間 (既定: 2026-01-01 〜 JST当日) の
 * - 日次活動集計 (`POST /v1/herta/activity-daily`、voice_seconds / messages /
 *   message_char_units を含む。channels_total gauge は過去日へ刻まないため除く)
 * - ゲーム別日次 (`POST /v1/herta/game-activity-daily`)
 * を、最大31日ごとの窓に分割して ivrm-web へ `backfill: true` 付きで送る。
 *
 * 受信側は (user, date, metric) / (user, date, activity_name) の置換 upsert の
 * ため冪等で、中断しても同じコマンドを再実行すればよい (完了した窓も再送
 * されるが値は置換される)。窓の途中で送信が失敗したら、その窓で停止して
 * 終了コード 1 で終わる。404 (受信側未着地) も失敗として扱う。
 *
 * 実行方法 (apps/bot ディレクトリで):
 *   pnpm exec tsx scripts/backfill-year-recap-activity.ts [--from=2026-01-01] [--to=2026-12-11] [--window-days=31]
 *
 * 必須 env (Bot 本体と共用): IVRM_WEB_API_BASE_URL / HERTA_ACTIVITY_SYNC_SECRET /
 * IVRM_INTEGRATION_GUILD_ID。スクリプトは明示実行そのものを有効化の意思表示と
 * みなし、HERTA_ACTIVITY_DAILY_SYNC_ENABLED は要求しない。
 */
import { getPrismaClient } from '@herta/db';
import type { Logger } from '@herta/logger';
import {
  collectActivityDailyRowsForRange,
  jstActivityDateKey,
  pushActivityDailyRowsInChunks,
  resolveActivityDailySyncConfig,
  splitActivityDailyRangeIntoWindows,
} from '../src/plugins/community-activity-daily-ivrm-sync.js';
import {
  collectGameActivityDailyRowsForRange,
  pushGameActivityDailyToIvrmWeb,
} from '../src/plugins/community-game-activity-daily-ivrm-sync.js';

function argValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

async function main(): Promise<void> {
  const config = resolveActivityDailySyncConfig({
    ...process.env,
    HERTA_ACTIVITY_DAILY_SYNC_ENABLED: 'true',
  });
  if (!config) {
    throw new Error(
      '必須env (IVRM_WEB_API_BASE_URL / HERTA_ACTIVITY_SYNC_SECRET / IVRM_INTEGRATION_GUILD_ID) が不足しています',
    );
  }

  const fromKey = argValue('from') ?? '2026-01-01';
  const toKey = argValue('to') ?? jstActivityDateKey(new Date());
  const windowDays = Number(argValue('window-days') ?? '31');
  const windows = splitActivityDailyRangeIntoWindows(fromKey, toKey, windowDays);
  if (windows.length === 0) {
    throw new Error(`期間が不正です: from=${fromKey} to=${toKey}`);
  }

  const logger = {
    warn: (obj: unknown, msg?: string) => console.warn(msg ?? '', obj),
    info: (obj: unknown, msg?: string) => console.log(msg ?? '', obj),
    error: (obj: unknown, msg?: string) => console.error(msg ?? '', obj),
    debug: () => undefined,
  } as unknown as Logger;

  const prisma = getPrismaClient();
  try {
    console.log(`バックフィル対象: ${fromKey} 〜 ${toKey} (${windows.length}窓)`);
    for (const [index, window] of windows.entries()) {
      const label = `[${index + 1}/${windows.length}] ${window.fromKey} 〜 ${window.toKey}`;

      const activityRows = await collectActivityDailyRowsForRange(
        prisma,
        config.guildId,
        window.fromKey,
        window.toKey,
      );
      const activityOk = await pushActivityDailyRowsInChunks(config, activityRows, logger, {
        backfill: true,
        rangeStart: window.fromKey,
        rangeEnd: window.toKey,
        treatNotFoundAsFailure: true,
      });
      console.log(
        `${label} activity-daily: ${activityRows.length}行 ${activityOk ? 'OK' : '失敗'}`,
      );
      if (!activityOk) {
        throw new Error(`${label} activity-daily の送信に失敗しました。再実行してください`);
      }

      const gameRows = await collectGameActivityDailyRowsForRange(
        prisma,
        config.guildId,
        window.fromKey,
        window.toKey,
      );
      const gameOk = await pushGameActivityDailyToIvrmWeb(config, gameRows, logger, {
        backfill: true,
        rangeStart: window.fromKey,
        rangeEnd: window.toKey,
        treatNotFoundAsFailure: true,
      });
      console.log(`${label} game-activity-daily: ${gameRows.length}行 ${gameOk ? 'OK' : '失敗'}`);
      if (!gameOk) {
        throw new Error(`${label} game-activity-daily の送信に失敗しました。再実行してください`);
      }
    }
    console.log('バックフィル完了');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
