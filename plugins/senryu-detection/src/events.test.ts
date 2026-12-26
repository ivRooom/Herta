import { describe, expect, it } from 'vitest';
import { createSenryuEventRecorder, type SenryuEventsPrismaClient } from './events.js';

interface FakeEventRow {
  guildId: string;
  sourceMessageId: string;
  eventType: string;
  actorId: string | null;
  vote: string | null;
  previousVote: string | null;
}

interface FakeDetectionRow {
  guildId: string;
  sourceMessageId: string;
  replyMessageId: string | null;
}

/**
 * Prisma delegate のインメモリ fake (events 用)。senryu_detections は
 * reply_message_id での検索だけを、senryu_detection_events は追記と
 * 削除イベントの存在確認だけを再現する。
 */
function createFakePrisma() {
  const detections: FakeDetectionRow[] = [
    { guildId: '111', sourceMessageId: '1001', replyMessageId: '5001' },
    { guildId: '222', sourceMessageId: '2002', replyMessageId: '5001' },
  ];
  const events: FakeEventRow[] = [];

  const client: SenryuEventsPrismaClient = {
    senryuDetection: {
      async findFirst(args) {
        const where = args.where as { guildId: string; replyMessageId: string };
        return (
          detections.find(
            (detection) =>
              detection.guildId === where.guildId &&
              detection.replyMessageId === where.replyMessageId,
          ) ?? null
        );
      },
    },
    senryuDetectionEvent: {
      async create(args) {
        const row = { ...(args.data as FakeEventRow) };
        events.push(row);
        return row;
      },
      async findFirst(args) {
        const where = args.where as {
          guildId: string;
          sourceMessageId: string;
          eventType: { in: string[] };
        };
        return (
          events.find(
            (event) =>
              event.guildId === where.guildId &&
              event.sourceMessageId === where.sourceMessageId &&
              where.eventType.in.includes(event.eventType),
          ) ?? null
        );
      },
    },
  };
  return { client, events };
}

describe('createSenryuEventRecorder', () => {
  it('delegate が揃っていない環境では undefined を返す (migration 未適用相当)', () => {
    expect(createSenryuEventRecorder(undefined)).toBeUndefined();
    expect(createSenryuEventRecorder(null)).toBeUndefined();
    expect(createSenryuEventRecorder({})).toBeUndefined();
    expect(createSenryuEventRecorder({ senryuDetectionEvent: {} })).toBeUndefined();
  });

  it('delegate が揃っていれば記録器を返す', () => {
    const { client } = createFakePrisma();
    expect(createSenryuEventRecorder(client)).toBeDefined();
  });
});

describe('recordVoteEvent', () => {
  it('投票イベントを種別・変更前種別つきで追記する', async () => {
    const { client, events } = createFakePrisma();
    const recorder = createSenryuEventRecorder(client);
    await recorder?.recordVoteEvent('vote_created', {
      guildId: '111',
      sourceMessageId: '1001',
      actorId: '999',
      vote: 'like',
      previousVote: null,
    });
    await recorder?.recordVoteEvent('vote_changed', {
      guildId: '111',
      sourceMessageId: '1001',
      actorId: '999',
      vote: 'meh',
      previousVote: 'like',
    });
    await recorder?.recordVoteEvent('vote_removed', {
      guildId: '111',
      sourceMessageId: '1001',
      actorId: '999',
      vote: 'meh',
      previousVote: null,
    });
    expect(events).toEqual([
      {
        guildId: '111',
        sourceMessageId: '1001',
        eventType: 'vote_created',
        actorId: '999',
        vote: 'like',
        previousVote: null,
      },
      {
        guildId: '111',
        sourceMessageId: '1001',
        eventType: 'vote_changed',
        actorId: '999',
        vote: 'meh',
        previousVote: 'like',
      },
      {
        guildId: '111',
        sourceMessageId: '1001',
        eventType: 'vote_removed',
        actorId: '999',
        vote: 'meh',
        previousVote: null,
      },
    ]);
  });
});

describe('recordDeletionEvent', () => {
  it('最初の削除イベントだけが記録され、後続は重複として記録しない (冪等化)', async () => {
    const { client, events } = createFakePrisma();
    const recorder = createSenryuEventRecorder(client);
    const input = { guildId: '111', sourceMessageId: '1001' };

    await expect(
      recorder?.recordDeletionEvent('reply_deleted_button', { ...input, actorId: '333' }),
    ).resolves.toBe(true);
    // ボタン経由の後に観測が来ても二重記録しない
    await expect(
      recorder?.recordDeletionEvent('reply_deleted_observed', { ...input, actorId: null }),
    ).resolves.toBe(false);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ eventType: 'reply_deleted_button', actorId: '333' });
  });

  it('観測が先に記録された場合はボタン経由を記録しない (actor は残らない)', async () => {
    const { client, events } = createFakePrisma();
    const recorder = createSenryuEventRecorder(client);
    const input = { guildId: '111', sourceMessageId: '1001' };

    await expect(
      recorder?.recordDeletionEvent('reply_deleted_observed', { ...input, actorId: null }),
    ).resolves.toBe(true);
    await expect(
      recorder?.recordDeletionEvent('reply_deleted_button', { ...input, actorId: '333' }),
    ).resolves.toBe(false);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ eventType: 'reply_deleted_observed', actorId: null });
  });

  it('投票イベントがあっても削除イベントの冪等化には影響しない', async () => {
    const { client, events } = createFakePrisma();
    const recorder = createSenryuEventRecorder(client);
    await recorder?.recordVoteEvent('vote_created', {
      guildId: '111',
      sourceMessageId: '1001',
      actorId: '999',
      vote: 'like',
      previousVote: null,
    });
    await expect(
      recorder?.recordDeletionEvent('reply_deleted_button', {
        guildId: '111',
        sourceMessageId: '1001',
        actorId: '333',
      }),
    ).resolves.toBe(true);
    expect(events).toHaveLength(2);
  });
});

describe('findDetectionByReplyMessageId', () => {
  it('返信IDから対象検出を Guild スコープで引ける', async () => {
    const { client } = createFakePrisma();
    const recorder = createSenryuEventRecorder(client);
    await expect(recorder?.findDetectionByReplyMessageId('111', '5001')).resolves.toEqual({
      sourceMessageId: '1001',
    });
    // 同じ返信IDでも Guild が違えば別の検出
    await expect(recorder?.findDetectionByReplyMessageId('222', '5001')).resolves.toEqual({
      sourceMessageId: '2002',
    });
  });

  it('該当が無ければ null を返す', async () => {
    const { client } = createFakePrisma();
    const recorder = createSenryuEventRecorder(client);
    await expect(recorder?.findDetectionByReplyMessageId('111', '9999')).resolves.toBeNull();
    await expect(recorder?.findDetectionByReplyMessageId('333', '5001')).resolves.toBeNull();
  });
});
