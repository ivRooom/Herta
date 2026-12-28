import { describe, expect, it } from 'vitest';
import { toPhoneChatMessageItems, type PhoneChatRawMessage } from './phone-chat.js';

function rawMessage(overrides: Partial<PhoneChatRawMessage> = {}): PhoneChatRawMessage {
  return {
    id: '100000000000000010',
    content: 'こんにちは',
    createdAt: new Date('2026-12-28T03:00:00.000Z'),
    editedAt: null,
    webhookId: null,
    author: {
      username: 'test_user',
      displayName: 'テスト表示名',
      bot: false,
      avatarUrl: 'https://cdn.discordapp.com/avatars/1/2.png',
    },
    memberDisplayName: null,
    attachments: [],
    ...overrides,
  };
}

describe('toPhoneChatMessageItems', () => {
  it('取得順 (新しい順) を古い順へ反転する', () => {
    const items = toPhoneChatMessageItems([
      rawMessage({ id: '100000000000000012', content: '新しい' }),
      rawMessage({ id: '100000000000000011', content: '古い' }),
    ]);
    expect(items.map((item) => item.id)).toEqual(['100000000000000011', '100000000000000012']);
  });

  it('表示名はサーバーニックネーム優先、無ければ表示名、最後にユーザー名', () => {
    const [withMember] = toPhoneChatMessageItems([
      rawMessage({ memberDisplayName: 'ニックネーム' }),
    ]);
    expect(withMember?.authorName).toBe('ニックネーム');

    const [withDisplay] = toPhoneChatMessageItems([rawMessage({})]);
    expect(withDisplay?.authorName).toBe('テスト表示名');

    const [withUsername] = toPhoneChatMessageItems([
      rawMessage({
        author: {
          username: 'test_user',
          displayName: null,
          bot: false,
          avatarUrl: 'https://cdn.discordapp.com/avatars/1/2.png',
        },
      }),
    ]);
    expect(withUsername?.authorName).toBe('test_user');
  });

  it('webhook / bot フラグと編集時刻を写像する', () => {
    const editedAt = new Date('2026-12-28T03:05:00.000Z');
    const [item] = toPhoneChatMessageItems([
      rawMessage({
        webhookId: '100000000000000099',
        editedAt,
        author: {
          username: 'ivrm Phone',
          displayName: null,
          bot: true,
          avatarUrl: 'https://cdn.discordapp.com/avatars/1/3.png',
        },
      }),
    ]);
    expect(item?.webhook).toBe(true);
    expect(item?.authorIsBot).toBe(true);
    expect(item?.editedAt).toBe('2026-12-28T03:05:00.000Z');
    expect(item?.createdAt).toBe('2026-12-28T03:00:00.000Z');
  });

  it('未編集なら editedAt は null', () => {
    const [item] = toPhoneChatMessageItems([rawMessage({})]);
    expect(item?.editedAt).toBeNull();
  });

  it('添付は name / contentType の placeholder 情報だけを写像する', () => {
    const [item] = toPhoneChatMessageItems([
      rawMessage({
        attachments: [
          { name: 'image.png', contentType: 'image/png' },
          { name: 'memo.txt', contentType: null },
        ],
      }),
    ]);
    expect(item?.attachments).toEqual([
      { name: 'image.png', contentType: 'image/png' },
      { name: 'memo.txt', contentType: null },
    ]);
  });
});
