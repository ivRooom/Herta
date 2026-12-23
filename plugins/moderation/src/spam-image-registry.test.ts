import { describe, expect, it, vi } from 'vitest';
import { ModerationValidationError } from './config.js';
import type { ModerationPrismaClient } from './service.js';
import {
  listActiveModerationSpamImageHashes,
  listModerationSpamImageHashes,
  registerModerationSpamImageHash,
  setModerationSpamImageHashActive,
} from './spam-image-registry.js';

const baseRow = {
  id: '123e4567-e89b-42d3-a456-426614174000',
  guild_id: '100',
  hash_algorithm: 'dhash64',
  hash_value: 'abcdef0123456789',
  source: 'discord',
  created_by: '400',
  note: 'Mr.Beast系スパム',
  active: true,
  created_at: new Date('2026-12-23T10:00:00.000Z'),
  updated_at: new Date('2026-12-23T10:00:00.000Z'),
};

function fakePrisma(rows: unknown[]) {
  const query = vi.fn(async () => rows);
  const prisma = { $queryRawUnsafe: query } as unknown as ModerationPrismaClient;
  return { prisma, query };
}

describe('Moderation spam image hash registry', () => {
  it('登録はハッシュとメタデータだけをINSERTし、画像データを含まない', async () => {
    const { prisma, query } = fakePrisma([baseRow]);

    const record = await registerModerationSpamImageHash(prisma, {
      guildId: '100',
      hashValue: 'ABCDEF0123456789',
      createdBy: '400',
      note: 'Mr.Beast系スパム',
    });

    expect(record).toMatchObject({
      id: baseRow.id,
      guildId: '100',
      hashAlgorithm: 'dhash64',
      hashValue: 'abcdef0123456789',
      source: 'discord',
      createdBy: '400',
      note: 'Mr.Beast系スパム',
      active: true,
    });
    const [sql, ...values] = query.mock.calls[0] as unknown as [string, ...unknown[]];
    expect(sql).toContain('INSERT INTO moderation_spam_image_hashes');
    expect(sql).toContain('ON CONFLICT (guild_id, hash_algorithm, hash_value)');
    expect(sql).not.toMatch(/image_data|attachment|url|content/i);
    expect(values).toEqual([
      '100',
      'dhash64',
      'abcdef0123456789',
      'discord',
      '400',
      'Mr.Beast系スパム',
    ]);
  });

  it('不正なハッシュ・長すぎるメモは保存前に弾く', async () => {
    const { prisma, query } = fakePrisma([baseRow]);
    await expect(
      registerModerationSpamImageHash(prisma, {
        guildId: '100',
        hashValue: 'xyz',
        createdBy: '400',
      }),
    ).rejects.toBeInstanceOf(ModerationValidationError);
    await expect(
      registerModerationSpamImageHash(prisma, {
        guildId: '100',
        hashValue: 'abcdef0123456789',
        createdBy: '400',
        note: 'a'.repeat(201),
      }),
    ).rejects.toBeInstanceOf(ModerationValidationError);
    expect(query).not.toHaveBeenCalled();
  });

  it('有効な登録だけを検知用に取得する', async () => {
    const { prisma, query } = fakePrisma([baseRow]);
    const records = await listActiveModerationSpamImageHashes(prisma, '100');
    expect(records).toHaveLength(1);
    const [sql, ...values] = query.mock.calls[0] as unknown as [string, ...unknown[]];
    expect(sql).toContain('active = TRUE');
    expect(values).toEqual(['100', 500]);
  });

  it('管理用一覧は既定で有効分のみ、指定時は無効分も含む', async () => {
    const { prisma, query } = fakePrisma([baseRow]);
    await listModerationSpamImageHashes(prisma, '100');
    await listModerationSpamImageHashes(prisma, '100', { includeInactive: true, limit: 10 });
    const first = query.mock.calls[0] as unknown as [string, ...unknown[]];
    const second = query.mock.calls[1] as unknown as [string, ...unknown[]];
    expect(first.slice(1)).toEqual(['100', false, 100]);
    expect(second.slice(1)).toEqual(['100', true, 10]);
  });

  it('有効/無効の切り替えはGuild境界つきで更新し、無ければnullを返す', async () => {
    const { prisma, query } = fakePrisma([{ ...baseRow, active: false }]);
    const updated = await setModerationSpamImageHashActive(prisma, {
      guildId: '100',
      hashId: baseRow.id,
      active: false,
    });
    expect(updated?.active).toBe(false);
    const [sql, ...values] = query.mock.calls[0] as unknown as [string, ...unknown[]];
    expect(sql).toContain('UPDATE moderation_spam_image_hashes');
    expect(sql).toContain('guild_id = $1');
    expect(values).toEqual(['100', baseRow.id, false]);

    const empty = fakePrisma([]);
    await expect(
      setModerationSpamImageHashActive(empty.prisma, {
        guildId: '100',
        hashId: baseRow.id,
        active: true,
      }),
    ).resolves.toBeNull();
  });
});
