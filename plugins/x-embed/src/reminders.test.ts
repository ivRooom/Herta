import { describe, expect, it, vi } from 'vitest';
import {
  buildReminderDmContent,
  computeRemindAt,
  createXEmbedReminderStore,
  formatRemindAtJst,
  parseCustomRemindAt,
  processDueReminders,
  type XEmbedReminderCreateData,
  type XEmbedReminderPrismaClient,
  type XEmbedReminderRecord,
  type XEmbedReminderStore,
} from './reminders.js';

// JST 2026/12/21 09:00 = 2026-12-21T00:00:00Z
const NOW = new Date(Date.UTC(2026, 11, 21, 0, 0, 0));

describe('computeRemindAt', () => {
  it('after-1h は1時間後', () => {
    expect(computeRemindAt('after-1h', NOW)).toEqual(new Date(NOW.getTime() + 60 * 60 * 1000));
  });

  it('today-21 は JST の今日21時 (21時前)', () => {
    expect(computeRemindAt('today-21', NOW)).toEqual(new Date(Date.UTC(2026, 11, 21, 12, 0, 0)));
  });

  it('today-21 は JST 21時ちょうどなら翌日21時', () => {
    const atTwentyOne = new Date(Date.UTC(2026, 11, 21, 12, 0, 0));
    expect(computeRemindAt('today-21', atTwentyOne)).toEqual(
      new Date(Date.UTC(2026, 11, 22, 12, 0, 0)),
    );
  });

  it('today-21 は JST 21時を過ぎていれば翌日21時', () => {
    const afterTwentyOne = new Date(Date.UTC(2026, 11, 21, 13, 30, 0)); // JST 22:30
    expect(computeRemindAt('today-21', afterTwentyOne)).toEqual(
      new Date(Date.UTC(2026, 11, 22, 12, 0, 0)),
    );
  });

  it('today-21 は JST の日付境界をまたいでも同日21時', () => {
    const earlyMorning = new Date(Date.UTC(2026, 11, 20, 15, 30, 0)); // JST 12/21 00:30
    expect(computeRemindAt('today-21', earlyMorning)).toEqual(
      new Date(Date.UTC(2026, 11, 21, 12, 0, 0)),
    );
  });
});

describe('parseCustomRemindAt', () => {
  it('YYYY/MM/DD HH:mm を JST として解釈する', () => {
    expect(parseCustomRemindAt('2026/12/25 21:00', NOW)).toEqual(
      new Date(Date.UTC(2026, 11, 25, 12, 0, 0)),
    );
  });

  it('ハイフン区切りも受け付ける', () => {
    expect(parseCustomRemindAt('2026-12-25 21:00', NOW)).toEqual(
      new Date(Date.UTC(2026, 11, 25, 12, 0, 0)),
    );
  });

  it('年を省略すると JST の今年になる', () => {
    expect(parseCustomRemindAt('12/25 21:00', NOW)).toEqual(
      new Date(Date.UTC(2026, 11, 25, 12, 0, 0)),
    );
  });

  it('形式不正・実在しない日付・過去日時は null', () => {
    expect(parseCustomRemindAt('あしたのよる', NOW)).toBeNull();
    expect(parseCustomRemindAt('2026/12/25', NOW)).toBeNull();
    expect(parseCustomRemindAt('2026/13/01 10:00', NOW)).toBeNull();
    expect(parseCustomRemindAt('2027/02/31 10:00', NOW)).toBeNull();
    expect(parseCustomRemindAt('2026/12/25 25:00', NOW)).toBeNull();
    expect(parseCustomRemindAt('2026/12/20 21:00', NOW)).toBeNull();
    expect(parseCustomRemindAt('2026/12/21 09:00', NOW)).toBeNull();
  });
});

describe('formatRemindAtJst', () => {
  it('JST で表示する', () => {
    expect(formatRemindAtJst(new Date(Date.UTC(2026, 11, 25, 12, 0, 0)))).toBe('2026/12/25 21:00');
    expect(formatRemindAtJst(new Date(Date.UTC(2026, 11, 20, 15, 30, 0)))).toBe('2026/12/21 00:30');
  });
});

/** Prisma delegate のインメモリ fake (where は使う演算子だけを解釈する) */
function createFakePrisma() {
  const records: XEmbedReminderRecord[] = [];
  let clock = NOW.getTime();

  const matchesCondition = (value: unknown, condition: unknown): boolean => {
    if (condition instanceof Date || typeof condition !== 'object' || condition === null) {
      return value instanceof Date && condition instanceof Date
        ? value.getTime() === condition.getTime()
        : value === condition;
    }
    const record = condition as Record<string, unknown>;
    if ('lte' in record) return (value as Date).getTime() <= (record.lte as Date).getTime();
    if ('lt' in record) return (value as Date).getTime() < (record.lt as Date).getTime();
    return false;
  };
  const matches = (record: XEmbedReminderRecord, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([key, condition]) => {
      if (key === 'OR') {
        return (condition as Array<Record<string, unknown>>).some((sub) => matches(record, sub));
      }
      return matchesCondition(record[key as keyof XEmbedReminderRecord], condition);
    });
  const touch = (record: XEmbedReminderRecord): void => {
    clock += 1;
    record.updatedAt = new Date(clock);
  };

  const prisma: XEmbedReminderPrismaClient = {
    xEmbedReminder: {
      async create({ data }: { data: XEmbedReminderCreateData }) {
        const record: XEmbedReminderRecord = {
          ...data,
          notifiedAt: null,
          createdAt: new Date(clock),
          updatedAt: new Date(clock),
        };
        records.push(record);
        return record;
      },
      async findFirst({ where }: { where: Record<string, unknown> }) {
        return records.find((record) => matches(record, where)) ?? null;
      },
      async findMany({ where, take }: { where: Record<string, unknown>; take?: number }) {
        const found = records
          .filter((record) => matches(record, where))
          .sort((a, b) => a.remindAt.getTime() - b.remindAt.getTime());
        return take ? found.slice(0, take) : found;
      },
      async update({ where, data }: { where: { id: string }; data: Record<string, unknown> }) {
        const record = records.find((candidate) => candidate.id === where.id);
        if (!record) throw new Error('not found');
        Object.assign(record, data);
        touch(record);
        return record;
      },
      async updateMany({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) {
        const targets = records.filter((record) => matches(record, where));
        for (const record of targets) {
          Object.assign(record, data);
          touch(record);
        }
        return { count: targets.length };
      },
    },
  };
  return { prisma, records };
}

const scheduleInput = {
  guildId: '111',
  userId: '999',
  tweetUrl: 'https://x.com/jack/status/20',
  sourceMessageUrl: 'https://discord.com/channels/111/222/900',
  remindAt: new Date(NOW.getTime() + 60 * 60 * 1000),
};

describe('createXEmbedReminderStore', () => {
  it('新規登録は pending で作られる', async () => {
    const { prisma, records } = createFakePrisma();
    const store = createXEmbedReminderStore(prisma);
    const result = await store.schedule(scheduleInput);
    expect(result.created).toBe(true);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ status: 'pending', remindAt: scheduleInput.remindAt });
  });

  it('同一ツイートの pending があれば時刻を上書きする (重複登録の扱い)', async () => {
    const { prisma, records } = createFakePrisma();
    const store = createXEmbedReminderStore(prisma);
    await store.schedule(scheduleInput);
    const later = new Date(NOW.getTime() + 3 * 60 * 60 * 1000);
    const result = await store.schedule({ ...scheduleInput, remindAt: later });
    expect(result.created).toBe(false);
    expect(records).toHaveLength(1);
    expect(records[0]?.remindAt).toEqual(later);
  });

  it('消化済み (delivered) の履歴があっても新規登録になる', async () => {
    const { prisma, records } = createFakePrisma();
    const store = createXEmbedReminderStore(prisma);
    const first = await store.schedule(scheduleInput);
    await store.complete(first.record.id, 'delivered', new Date());
    const result = await store.schedule(scheduleInput);
    expect(result.created).toBe(true);
    expect(records).toHaveLength(2);
  });

  it('listDue は期限到来した pending だけを返す', async () => {
    const { prisma } = createFakePrisma();
    const store = createXEmbedReminderStore(prisma);
    await store.schedule({ ...scheduleInput, userId: 'due-user' });
    await store.schedule({
      ...scheduleInput,
      userId: 'future-user',
      remindAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
    });
    const due = await store.listDue(new Date(NOW.getTime() + 2 * 60 * 60 * 1000));
    expect(due.map((record) => record.userId)).toEqual(['due-user']);
  });

  it('claim は pending のときだけ成功し、complete で状態が確定する', async () => {
    const { prisma, records } = createFakePrisma();
    const store = createXEmbedReminderStore(prisma);
    const { record } = await store.schedule(scheduleInput);
    await expect(store.claim(record.id, NOW)).resolves.toBe(true);
    await expect(store.claim(record.id, NOW)).resolves.toBe(false);
    await store.complete(record.id, 'delivered', NOW);
    expect(records[0]).toMatchObject({ status: 'delivered', notifiedAt: NOW });
  });

  it('滞留した processing は claim し直せる', async () => {
    const { prisma, records } = createFakePrisma();
    const store = createXEmbedReminderStore(prisma);
    const { record } = await store.schedule(scheduleInput);
    await store.claim(record.id, NOW);
    // processing のまま updatedAt が古くなった行は再処理対象になる
    records[0]!.updatedAt = new Date(NOW.getTime() - 10 * 60 * 1000);
    const staleNow = new Date(NOW.getTime() + 60 * 1000);
    await expect(store.claim(record.id, staleNow)).resolves.toBe(true);
  });
});

describe('processDueReminders', () => {
  function createStoreFake(records: XEmbedReminderRecord[]) {
    const complete = vi.fn(async () => undefined);
    const store: XEmbedReminderStore = {
      schedule: vi.fn(async () => ({ record: records[0]!, created: true })),
      listDue: vi.fn(async () => records),
      claim: vi.fn(async () => true),
      complete,
    };
    return { store, complete };
  }

  const dueRecord: XEmbedReminderRecord = {
    id: 'reminder-1',
    guildId: '111',
    userId: '999',
    tweetUrl: 'https://x.com/jack/status/20',
    sourceMessageUrl: 'https://discord.com/channels/111/222/900',
    remindAt: NOW,
    status: 'pending',
    notifiedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  };

  it('DM を送れたら delivered として消化する', async () => {
    const { store, complete } = createStoreFake([dueRecord]);
    const sendDirectMessage = vi.fn(async () => undefined);
    const result = await processDueReminders({
      store,
      sendDirectMessage,
      now: () => NOW.getTime(),
    });
    expect(result).toEqual({ delivered: 1, failed: 0, skipped: 0 });
    expect(sendDirectMessage).toHaveBeenCalledWith(
      '999',
      expect.stringContaining('https://x.com/jack/status/20'),
    );
    expect(complete).toHaveBeenCalledWith('reminder-1', 'delivered', expect.any(Date));
  });

  it('DM が送れない場合は fail-soft で failed として消化する', async () => {
    const { store, complete } = createStoreFake([dueRecord]);
    const sendDirectMessage = vi.fn(async () => {
      throw new Error('Cannot send messages to this user');
    });
    const warn = vi.fn();
    const result = await processDueReminders({
      store,
      sendDirectMessage,
      now: () => NOW.getTime(),
      logger: { info: vi.fn(), warn, error: vi.fn() },
    });
    expect(result).toEqual({ delivered: 0, failed: 1, skipped: 0 });
    expect(complete).toHaveBeenCalledWith('reminder-1', 'failed', expect.any(Date));
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('claim できない行は送信しない', async () => {
    const { store, complete } = createStoreFake([dueRecord]);
    store.claim = vi.fn(async () => false);
    const sendDirectMessage = vi.fn(async () => undefined);
    const result = await processDueReminders({
      store,
      sendDirectMessage,
      now: () => NOW.getTime(),
    });
    expect(result).toEqual({ delivered: 0, failed: 0, skipped: 1 });
    expect(sendDirectMessage).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  it('DM 本文にはツイート URL と元メッセージリンクが入る', () => {
    const content = buildReminderDmContent(dueRecord);
    expect(content).toContain('https://x.com/jack/status/20');
    expect(content).toContain('https://discord.com/channels/111/222/900');
  });
});
