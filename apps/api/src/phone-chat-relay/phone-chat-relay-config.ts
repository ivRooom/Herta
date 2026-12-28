/**
 * スマホチャット中継の対象スコープ (Herta #1291 / 設計 CHAT-B-DESIGN §1.2)。
 * 対象の guild / thread はリクエストからは一切受け取らず、この設定で
 * 固定する (スコープロック)。署名が正しくても他チャンネルは読めない。
 * 既定値は本番の確定値 (lets-play-game フォーラム内スレッド
 * 「🧱│Minecraft」) で、env で差し替えられるのは検証環境向け。
 */
export const PHONE_CHAT_GUILD_ID_ENV = 'HERTA_PHONE_CHAT_GUILD_ID';
export const PHONE_CHAT_THREAD_ID_ENV = 'HERTA_PHONE_CHAT_THREAD_ID';

export const PHONE_CHAT_DEFAULT_GUILD_ID = '964326043420872704';
export const PHONE_CHAT_DEFAULT_THREAD_ID = '1113047335149252619';

const SNOWFLAKE_PATTERN = /^\d{17,20}$/;

export interface PhoneChatTarget {
  guildId: string;
  threadId: string;
}

/**
 * env 上書き (未設定なら既定値) を解決する。形式が snowflake でない
 * 値が入っていたら設定ミスとして null を返し、呼び出し側は
 * fail-closed (503) に倒す。
 */
export function resolvePhoneChatTarget(input: {
  guildId?: string | undefined;
  threadId?: string | undefined;
}): PhoneChatTarget | null {
  const guildId = input.guildId?.trim() || PHONE_CHAT_DEFAULT_GUILD_ID;
  const threadId = input.threadId?.trim() || PHONE_CHAT_DEFAULT_THREAD_ID;
  if (!SNOWFLAKE_PATTERN.test(guildId) || !SNOWFLAKE_PATTERN.test(threadId)) {
    return null;
  }
  return { guildId, threadId };
}
