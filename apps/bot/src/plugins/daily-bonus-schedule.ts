// ivrm-web #2523: the daily slot is the JST calendar day, so the
// announcement for calendar day D is sent on day D itself. Only the
// announcement send time is configurable; scheduleTime accepts
// 00:00-23:59 so a configured send always lands inside the calendar
// day it announces. The default 00:00 sends the announcement the
// moment the day opens. Anything else falls back to 00:00.
export const DEFAULT_DAILY_BONUS_SCHEDULE_TIME = '00:00';

const SCHEDULE_TIME_PATTERN = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export function resolveDailyBonusScheduleTime(value: unknown): string {
  return typeof value === 'string' && SCHEDULE_TIME_PATTERN.test(value)
    ? value
    : DEFAULT_DAILY_BONUS_SCHEDULE_TIME;
}

// Epoch ms at which the announcement for `dateJst` (YYYY-MM-DD) may be sent.
export function dailyBonusSendOpensAt(dateJst: string, scheduleTime: string): number {
  return Date.parse(`${dateJst}T${scheduleTime}:00+09:00`);
}
