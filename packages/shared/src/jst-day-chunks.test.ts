import { describe, expect, it } from 'vitest';
import { jstDateOf, splitByJstDay, splitByJstHour } from './jst-day-chunks.js';

describe('jstDateOf', () => {
  it('JST の暦日へ寄せる (UTC 15:00 = JST 翌 0:00)', () => {
    expect(jstDateOf(new Date('2026-12-24T14:59:59.000Z')).toISOString()).toBe(
      '2026-12-24T00:00:00.000Z',
    );
    expect(jstDateOf(new Date('2026-12-24T15:00:00.000Z')).toISOString()).toBe(
      '2026-12-25T00:00:00.000Z',
    );
  });
});

describe('splitByJstDay', () => {
  it('同一日内は1チャンク', () => {
    const chunks = splitByJstDay(
      new Date('2026-12-24T01:00:00.000Z'),
      new Date('2026-12-24T03:30:00.000Z'),
    );
    expect(chunks).toEqual([{ date: new Date('2026-12-24T00:00:00.000Z'), seconds: 9000 }]);
  });

  it('JST 日跨ぎは 0:00 で分割する (23:00 JST → 翌 1:00 JST)', () => {
    const chunks = splitByJstDay(
      new Date('2026-12-24T14:00:00.000Z'),
      new Date('2026-12-24T16:00:00.000Z'),
    );
    expect(chunks).toEqual([
      { date: new Date('2026-12-24T00:00:00.000Z'), seconds: 3600 },
      { date: new Date('2026-12-25T00:00:00.000Z'), seconds: 3600 },
    ]);
  });

  it('空区間・逆区間は空配列', () => {
    const at = new Date('2026-12-24T01:00:00.000Z');
    expect(splitByJstDay(at, at)).toEqual([]);
    expect(splitByJstDay(new Date('2026-12-24T02:00:00.000Z'), at)).toEqual([]);
  });
});

describe('splitByJstHour', () => {
  it('時間境界と日境界の両方で分割し、日次合算と一致する', () => {
    const start = new Date('2026-12-24T14:30:00.000Z'); // JST 23:30
    const end = new Date('2026-12-24T16:30:00.000Z'); // JST 翌 1:30
    const hours = splitByJstHour(start, end);
    expect(hours).toEqual([
      { date: new Date('2026-12-24T00:00:00.000Z'), hour: 23, seconds: 1800 },
      { date: new Date('2026-12-25T00:00:00.000Z'), hour: 0, seconds: 3600 },
      { date: new Date('2026-12-25T00:00:00.000Z'), hour: 1, seconds: 1800 },
    ]);
    const days = splitByJstDay(start, end);
    const byDate = new Map<string, number>();
    for (const chunk of hours) {
      const key = chunk.date.toISOString();
      byDate.set(key, (byDate.get(key) ?? 0) + chunk.seconds);
    }
    expect(days.map((chunk) => [chunk.date.toISOString(), chunk.seconds])).toEqual(
      [...byDate.entries()].sort(),
    );
  });
});
