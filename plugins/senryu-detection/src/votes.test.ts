import { describe, expect, it } from 'vitest';
import {
  createSenryuVoteStore,
  type SenryuDetectionVoteRecord,
  type SenryuFeedbackPrismaClient,
  type SenryuVoteEventNotification,
} from './votes.js';

/**
 * Prisma delegate のインメモリ fake。ユニーク制約 (guildId,
 * sourceMessageId, voterId) 違反は Prisma と同じく code 'P2002' で表す。
 * ストア自体は状態を持たないため、同じ fake を共有する別インスタンスが
 * 「Bot 再起動後のストア」に相当する。
 */
function createFakePrisma() {
  const detections = new Map<string, Record<string, unknown>>();
  const votes = new Map<string, SenryuDetectionVoteRecord>();
  let sequence = 0;

  const client: SenryuFeedbackPrismaClient = {
    senryuDetection: {
      async upsert(args) {
        const where = args.where as {
          guildId_sourceMessageId: { guildId: string; sourceMessageId: string };
        };
        const key = `${where.guildId_sourceMessageId.guildId}:${where.guildId_sourceMessageId.sourceMessageId}`;
        const existing = detections.get(key);
        if (existing) {
          const update = args.update as { replyMessageId?: string };
          if (update.replyMessageId !== undefined) {
            existing.replyMessageId = update.replyMessageId;
          }
          return existing;
        }
        const row: Record<string, unknown> = {
          id: `det-${(sequence += 1)}`,
          ...(args.create as Record<string, unknown>),
        };
        detections.set(key, row);
        return row;
      },
    },
    senryuDetectionVote: {
      async findUnique(args) {
        const where = args.where as {
          guildId_sourceMessageId_voterId?: {
            guildId: string;
            sourceMessageId: string;
            voterId: string;
          };
          id?: string;
        };
        if (where.guildId_sourceMessageId_voterId) {
          const { guildId, sourceMessageId, voterId } = where.guildId_sourceMessageId_voterId;
          return (
            [...votes.values()].find(
              (vote) =>
                vote.guildId === guildId &&
                vote.sourceMessageId === sourceMessageId &&
                vote.voterId === voterId,
            ) ?? null
          );
        }
        return votes.get(where.id ?? '') ?? null;
      },
      async create(args) {
        const data = args.data as Omit<SenryuDetectionVoteRecord, 'id' | 'createdAt' | 'updatedAt'>;
        const duplicated = [...votes.values()].some(
          (vote) =>
            vote.guildId === data.guildId &&
            vote.sourceMessageId === data.sourceMessageId &&
            vote.voterId === data.voterId,
        );
        if (duplicated) {
          throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
        }
        const row: SenryuDetectionVoteRecord = {
          ...data,
          id: `vote-${(sequence += 1)}`,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        votes.set(row.id, row);
        return row;
      },
      async update(args) {
        const row = votes.get((args.where as { id: string }).id);
        if (!row) throw new Error('record not found');
        Object.assign(row, args.data as Partial<SenryuDetectionVoteRecord>);
        row.updatedAt = new Date();
        return row;
      },
      async delete(args) {
        const id = (args.where as { id: string }).id;
        const row = votes.get(id);
        if (!row) throw new Error('record not found');
        votes.delete(id);
        return row;
      },
      async count(args) {
        const where = args.where as { guildId: string; sourceMessageId: string; vote: string };
        return [...votes.values()].filter(
          (vote) =>
            vote.guildId === where.guildId &&
            vote.sourceMessageId === where.sourceMessageId &&
            vote.vote === where.vote,
        ).length;
      },
    },
  };
  return { client, detections, votes };
}

const baseToggle = { guildId: '111', sourceMessageId: '1001', voterId: '999' } as const;

describe('createSenryuVoteStore', () => {
  it('delegate が揃っていない環境では undefined を返す (migration 未適用相当)', () => {
    expect(createSenryuVoteStore(undefined)).toBeUndefined();
    expect(createSenryuVoteStore(null)).toBeUndefined();
    expect(createSenryuVoteStore({})).toBeUndefined();
    expect(createSenryuVoteStore({ senryuDetectionVote: {} })).toBeUndefined();
  });

  it('delegate が揃っていればストアを返す', () => {
    const { client } = createFakePrisma();
    expect(createSenryuVoteStore(client)).toBeDefined();
  });
});

describe('toggleVote', () => {
  it('未投票からの押下で投票され、票数が返る', async () => {
    const store = createSenryuVoteStore(createFakePrisma().client);
    const result = await store?.toggleVote({ ...baseToggle, vote: 'like' });
    expect(result).toEqual({ counts: { like: 1, meh: 0 }, userVote: 'like' });
  });

  it('別種別を押すと投票が変更される (1人1票のまま)', async () => {
    const { client, votes } = createFakePrisma();
    const store = createSenryuVoteStore(client);
    await store?.toggleVote({ ...baseToggle, vote: 'like' });
    const result = await store?.toggleVote({ ...baseToggle, vote: 'meh' });
    expect(result).toEqual({ counts: { like: 0, meh: 1 }, userVote: 'meh' });
    expect(votes.size).toBe(1);
  });

  it('同じ種別を再押下すると取り消される', async () => {
    const { client, votes } = createFakePrisma();
    const store = createSenryuVoteStore(client);
    await store?.toggleVote({ ...baseToggle, vote: 'like' });
    const result = await store?.toggleVote({ ...baseToggle, vote: 'like' });
    expect(result).toEqual({ counts: { like: 0, meh: 0 }, userVote: null });
    expect(votes.size).toBe(0);
  });

  it('複数人の票が集計され、検出・Guild ごとに独立する', async () => {
    const store = createSenryuVoteStore(createFakePrisma().client);
    await store?.toggleVote({ ...baseToggle, vote: 'like' });
    await store?.toggleVote({ ...baseToggle, voterId: '888', vote: 'like' });
    const third = await store?.toggleVote({ ...baseToggle, voterId: '777', vote: 'meh' });
    expect(third?.counts).toEqual({ like: 2, meh: 1 });

    const otherMessage = await store?.toggleVote({
      ...baseToggle,
      sourceMessageId: '2002',
      vote: 'meh',
    });
    expect(otherMessage?.counts).toEqual({ like: 0, meh: 1 });

    const otherGuild = await store?.toggleVote({ ...baseToggle, guildId: '222', vote: 'like' });
    expect(otherGuild?.counts).toEqual({ like: 1, meh: 0 });
  });

  it('ストアを作り直しても票は保持される (Bot 再起動を跨いだ保持)', async () => {
    const { client } = createFakePrisma();
    const beforeRestart = createSenryuVoteStore(client);
    await beforeRestart?.toggleVote({ ...baseToggle, vote: 'like' });

    // 再起動相当: 別インスタンスのストアが同じ永続化層を参照する
    const afterRestart = createSenryuVoteStore(client);
    const result = await afterRestart?.toggleVote({ ...baseToggle, voterId: '888', vote: 'meh' });
    expect(result?.counts).toEqual({ like: 1, meh: 1 });
    // 再起動後も自分の票を認識して取り消せる
    const cancelled = await afterRestart?.toggleVote({ ...baseToggle, vote: 'like' });
    expect(cancelled).toEqual({ counts: { like: 0, meh: 1 }, userVote: null });
  });
});

describe('recordDetection', () => {
  it('検出を記録し、再記録では返信IDだけが更新される', async () => {
    const { client, detections } = createFakePrisma();
    const store = createSenryuVoteStore(client);
    const input = {
      guildId: '111',
      channelId: '222',
      sourceMessageId: '1001',
      replyMessageId: '5001',
      sourceAuthorId: '333',
      sourceText: '古池や蛙飛び込む水の音',
      verseKind: 'five-seven-five',
      seasonWords: ['蛙'],
    };
    await store?.recordDetection(input);
    expect(detections.size).toBe(1);

    await store?.recordDetection({ ...input, replyMessageId: '5002' });
    expect(detections.size).toBe(1);
    expect([...detections.values()][0]?.replyMessageId).toBe('5002');
  });
});

describe('onVoteEvent (S7a のイベント通知)', () => {
  it('作成・変更・取り消しがライフサイクルとして通知される', async () => {
    const { client } = createFakePrisma();
    const notifications: SenryuVoteEventNotification[] = [];
    const store = createSenryuVoteStore(client, {
      onVoteEvent: async (event) => {
        notifications.push(event);
      },
    });

    await store?.toggleVote({ ...baseToggle, vote: 'like' });
    await store?.toggleVote({ ...baseToggle, vote: 'meh' });
    await store?.toggleVote({ ...baseToggle, vote: 'meh' });

    expect(notifications).toEqual([
      {
        type: 'vote_created',
        guildId: '111',
        sourceMessageId: '1001',
        voterId: '999',
        vote: 'like',
        previousVote: null,
      },
      {
        type: 'vote_changed',
        guildId: '111',
        sourceMessageId: '1001',
        voterId: '999',
        vote: 'meh',
        previousVote: 'like',
      },
      {
        type: 'vote_removed',
        guildId: '111',
        sourceMessageId: '1001',
        voterId: '999',
        vote: 'meh',
        previousVote: null,
      },
    ]);
  });

  it('通知先が例外を投げても投票は成立する (fail-soft)', async () => {
    const { client, votes } = createFakePrisma();
    const store = createSenryuVoteStore(client, {
      onVoteEvent: async () => {
        throw new Error('events table missing');
      },
    });
    const result = await store?.toggleVote({ ...baseToggle, vote: 'like' });
    expect(result).toEqual({ counts: { like: 1, meh: 0 }, userVote: 'like' });
    expect(votes.size).toBe(1);
  });
});
