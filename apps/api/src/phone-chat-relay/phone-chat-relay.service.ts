import { Injectable } from '@nestjs/common';
import type { PhoneChatBotGateway, PhoneChatMessage } from './phone-chat-bot-gateway';
import type { PhoneChatTarget } from './phone-chat-relay-config';
import { unavailableError, validationError } from './phone-chat-relay.errors';

/**
 * スマホチャット中継サービス (Herta #1291)。
 * 履歴は保存しない: DB 書き込み・キャッシュを一切持たず、リクエストの
 * 都度 Bot 経由で Discord から取得してそのまま返す (設計 CHAT-B-DESIGN
 * 前提2)。対象 guild / thread はモジュール設定で固定され、呼び出し側の
 * クエリでは変えられない (スコープロック)。
 */
export const PHONE_CHAT_MAX_MESSAGES = 50;
export const PHONE_CHAT_DEFAULT_MESSAGES = 50;

const SNOWFLAKE_PATTERN = /^\d{17,20}$/;

export interface PhoneChatMessagesQuery {
  limit?: unknown;
  after?: unknown;
}

export interface PhoneChatMessagesResult {
  threadId: string;
  fetchedAt: string;
  messages: PhoneChatMessage[];
}

@Injectable()
export class PhoneChatRelayService {
  constructor(
    private readonly botGateway: PhoneChatBotGateway,
    private readonly target: PhoneChatTarget | null,
  ) {}

  async getMessages(query: PhoneChatMessagesQuery): Promise<PhoneChatMessagesResult> {
    if (!this.target) throw unavailableError();

    const limit = normalizeLimit(query.limit);
    const after = normalizeAfter(query.after);

    const page = await this.botGateway.fetchMessages(
      this.target.guildId,
      this.target.threadId,
      limit,
      after,
    );
    return {
      threadId: this.target.threadId,
      fetchedAt: new Date().toISOString(),
      messages: page.messages,
    };
  }
}

/**
 * limit は署名対象外のクエリのため、読み取り範囲を広げられないよう
 * 既定 50・上限 50 へクランプする (設計 §1.2 の注記)。
 */
export function normalizeLimit(value: unknown): number {
  if (value === undefined || value === null || value === '') {
    return PHONE_CHAT_DEFAULT_MESSAGES;
  }
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed)) throw validationError('limit の形式が不正です');
  return Math.max(1, Math.min(PHONE_CHAT_MAX_MESSAGES, Math.trunc(parsed)));
}

/** after は Discord メッセージ ID の形式検証のみ行う (設計 §1.2 の注記)。 */
export function normalizeAfter(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !SNOWFLAKE_PATTERN.test(value)) {
    throw validationError('after の形式が不正です');
  }
  return value;
}
