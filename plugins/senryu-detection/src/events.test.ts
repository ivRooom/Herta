import { describe, expect, it } from 'vitest';
import { createSenryuEventRecorder, type SenryuEventsPrismaClient } from './events.js';

interface FakeEventRow {
  guildId: string;
  sourceMessageId: string;
  eventType: string;
  actorId: string | null;
  vote: string | null;
  previousVote: string | null;
  deletionKey?: string | null;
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
        // (guild_id, source_message_id, deletion_key) の一意制約を再現
        // する。deletion_key が NULL の行 (投票イベント) は競合しない。
        if (
          row.deletionKey != null &&
          events.some(
            (event) =>
              event.guildId === row.guildId &&
              event.sourceMessageId === row.sourceMessageId &&
              event.deletionKey === row.deletionKey,
          )
        ) {
          throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
        }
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

  it('並行した削除イベントは一意制約で1件だけが記録される (原子的冪等化)', async () => {
    const { client, events } = createFakePrisma();
    const recorder = createSenryuEventRecorder(client);
    const input = { guildId: '111', sourceMessageId: '1001' };

    // ボタン経由と観測が同時に走り、両方とも事前確認をすり抜けた場合
    const results = await Promise.all([
      recorder?.recordDeletionEvent('reply_deleted_button', { ...input, actorId: '333' }),
      recorder?.recordDeletionEvent('reply_deleted_observed', { ...input, actorId: null }),
    ]);
    expect(results.filter((result) => result === true)).toHaveLength(1);
    expect(results.filter((result) => result === false)).toHaveLength(1);
    expect(events).toHaveLength(1);
    expect(events[0]?.deletionKey).toBe('deleted');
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

describe('サーキットブレーカー (テーブル未作成環境での記録無効化)', () => {
  it('最初の記録失敗で無効化され、以後は delegate を呼ばず warn は1回だけ', async () => {
    const { client } = createFakePrisma();
    let createCalls = 0;
    let findFirstCalls = 0;
    client.senryuDetectionEvent.create = async () => {
      createCalls += 1;
      throw new Error('relation "senryu_detection_events" does not exist');
    };
    client.senryuDetection.findFirst = async () => {
      findFirstCalls += 1;
      return null;
    };
    const disabledErrors: unknown[] = [];
    const recorder = createSenryuEventRecorder(client, {
      onRecordingDisabled: (error) => {
        disabledErrors.push(error);
      },
    });

    // 失敗は伝播せず、呼び出し側は通常どおり完了する (fail-soft)
    await expect(
      recorder?.recordVoteEvent('vote_created', {
        guildId: '111',
        sourceMessageId: '1001',
        actorId: '999',
        vote: 'like',
        previousVote: null,
      }),
    ).resolves.toBeUndefined();
    expect(createCalls).toBe(1);
    expect(disabledErrors).toHaveLength(1);

    // 無効化後は delegate を一切呼ばない (失敗クエリと warn が
    // 投票・削除のたびに出続けない)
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
    ).resolves.toBe(false);
    await expect(recorder?.findDetectionByReplyMessageId('111', '5001')).resolves.toBeNull();
    expect(createCalls).toBe(1);
    expect(findFirstCalls).toBe(0);
    expect(disabledErrors).toHaveLength(1);
  });

  it('無効化の状態は記録器を作り直しても同じクライアントでは共有される', async () => {
    const { client } = createFakePrisma();
    let createCalls = 0;
    client.senryuDetectionEvent.create = async () => {
      createCalls += 1;
      throw new Error('relation "senryu_detection_events" does not exist');
    };
    const first = createSenryuEventRecorder(client);
    await first?.recordVoteEvent('vote_created', {
      guildId: '111',
      sourceMessageId: '1001',
      actorId: '999',
      vote: 'like',
      previousVote: null,
    });
    // 対話ごとに記録器は作り直されるが、ブレーカーは持続する
    const second = createSenryuEventRecorder(client);
    await second?.recordVoteEvent('vote_created', {
      guildId: '111',
      sourceMessageId: '1001',
      actorId: '999',
      vote: 'like',
      previousVote: null,
    });
    expect(createCalls).toBe(1);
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
