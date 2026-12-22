/**
 * ゲームプレイ時間の算出で Discord の「離席中（idle）」区間を除外する
 * ための status 判定 (#1223)。放置（AFK）でプレイ時間が水増しされる
 * のを防ぐため、idle の間はゲームセッションを数えない。
 *
 * 注意: これはゲームセッション専用の判定。在席（presence）側の集計で
 * あるオンライン時間（online_seconds）は idle も在席として数える従来
 * 仕様のままで、bot.ts の presenceStatus() が担う。両者を混ぜないこと
 * （presenceStatus() を変えると online_seconds まで変わってしまう）。
 */

/** Discord の presence status のうち、ゲームプレイとして数えるもの。 */
export function isGameCountableStatus(status: string | null | undefined): boolean {
  return status === 'online' || status === 'dnd';
}

export function isIdleStatus(status: string | null | undefined): boolean {
  return status === 'idle';
}

export type IdleGameSessionAction = 'finish-and-suppress' | 'suppress' | 'process';

/**
 * PresenceUpdate を受けたときの、idle 観点でのゲームセッションの扱い。
 *
 * - 'finish-and-suppress': idle へ移った瞬間。進行中のセッションを
 *   ここで締めて idle 開始までの分だけを加算し、新しいセッションは
 *   開始しない。
 * - 'suppress': idle 継続中。ゲームが変わっても開始しない（復帰した
 *   時点のゲームで開始する）。
 * - 'process': idle が絡まない、または idle から復帰した。従来の
 *   ゲーム同一性比較に委ねる。復帰時は同一ゲームでもセッションは
 *   idle 遷移時点で締められているため、ensure/start が新しい
 *   セッションを張り、idle 前後が別セッションとして再開される。
 */
export function idleGameSessionAction(
  previousStatus: string | null | undefined,
  currentStatus: string | null | undefined,
): IdleGameSessionAction {
  if (!isIdleStatus(currentStatus)) return 'process';
  return isIdleStatus(previousStatus) ? 'suppress' : 'finish-and-suppress';
}

/** Bot 起動時の種まきでゲームセッションを開始してよい status か。 */
export function shouldSeedGameSession(status: string | null | undefined): boolean {
  return isGameCountableStatus(status);
}
