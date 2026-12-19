import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@herta/db';
import type { QueuedTrack } from '../music/music-queue.js';
import {
  countUserMusicPlaylists,
  createUserMusicPlaylist,
  deleteUserMusicPlaylist,
  findUserMusicPlaylist,
  listRecentMusicHistory,
  listUserMusicPlaylists,
  MAX_MUSIC_PLAYLIST_NAME_LENGTH,
  MUSIC_HISTORY_DISPLAY_LIMIT,
  MUSIC_HISTORY_RETENTION_PER_GUILD,
  normalizeMusicPlaylistName,
  parseMusicPlaylistTracks,
  recordMusicPlayHistory,
  toMusicPlaylistTrackData,
  type MusicPlaylistTrackData,
} from './music-repository.js';

function mockPrisma(
  overrides: {
    musicPlaylist?: Record<string, unknown>;
    musicPlayHistory?: Record<string, unknown>;
  } = {},
) {
  return {
    musicPlaylist: {
      count: vi.fn().mockResolvedValue(0),
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      ...overrides.musicPlaylist,
    },
    musicPlayHistory: {
      create: vi.fn().mockResolvedValue(undefined),
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      ...overrides.musicPlayHistory,
    },
  } as unknown as PrismaClient;
}

const trackData: MusicPlaylistTrackData = {
  encoded: 'encoded-1',
  title: 'Song',
  author: 'Artist',
  durationMs: 180_000,
  uri: 'https://example.invalid/1',
};

const queuedTrack: QueuedTrack = { ...trackData, requesterId: 'user-9' };

function playlistRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'playlist-1',
    guildId: 'guild-1',
    ownerId: 'user-1',
    name: 'お気に入り',
    tracks: [trackData],
    createdAt: new Date('2026-12-18T00:00:00Z'),
    updatedAt: new Date('2026-12-18T01:00:00Z'),
    ...overrides,
  };
}

describe('normalizeMusicPlaylistName', () => {
  it('前後空白を除いて返す', () => {
    expect(normalizeMusicPlaylistName('  夜ドライブ  ')).toBe('夜ドライブ');
  });

  it('空・空白のみは null', () => {
    expect(normalizeMusicPlaylistName('')).toBeNull();
    expect(normalizeMusicPlaylistName('   ')).toBeNull();
  });

  it('上限を超えると null', () => {
    expect(normalizeMusicPlaylistName('a'.repeat(MAX_MUSIC_PLAYLIST_NAME_LENGTH))).not.toBeNull();
    expect(normalizeMusicPlaylistName('a'.repeat(MAX_MUSIC_PLAYLIST_NAME_LENGTH + 1))).toBeNull();
  });
});

describe('parseMusicPlaylistTracks', () => {
  it('正常な配列をそのまま読み出す', () => {
    expect(parseMusicPlaylistTracks([trackData])).toEqual([trackData]);
  });

  it('配列でなければ空配列', () => {
    expect(parseMusicPlaylistTracks(null)).toEqual([]);
    expect(parseMusicPlaylistTracks('nope')).toEqual([]);
    expect(parseMusicPlaylistTracks({})).toEqual([]);
  });

  it('壊れた要素は捨て、欠けた項目は既定値で補う', () => {
    const parsed = parseMusicPlaylistTracks([
      null,
      { title: 'encoded が無い' },
      { encoded: '' },
      { encoded: 'ok', durationMs: -5 },
      { encoded: 'ok2', title: 'T', author: 'A', durationMs: 1000.9, uri: 42 },
    ]);
    expect(parsed).toEqual([
      { encoded: 'ok', title: '不明な曲', author: '不明', durationMs: 0, uri: null },
      { encoded: 'ok2', title: 'T', author: 'A', durationMs: 1000, uri: null },
    ]);
  });
});

describe('toMusicPlaylistTrackData', () => {
  it('リクエスト者を含めず再生に必要な情報だけを残す', () => {
    expect(toMusicPlaylistTrackData(queuedTrack)).toEqual(trackData);
  });
});

describe('プレイリストの読み書き', () => {
  it('countUserMusicPlaylists は Guild と所有者で数える', async () => {
    const count = vi.fn().mockResolvedValue(3);
    const prisma = mockPrisma({ musicPlaylist: { count } });
    await expect(countUserMusicPlaylists(prisma, 'guild-1', 'user-1')).resolves.toBe(3);
    expect(count).toHaveBeenCalledWith({ where: { guildId: 'guild-1', ownerId: 'user-1' } });
  });

  it('findUserMusicPlaylist は複合キーで引いて曲リストを復元する', async () => {
    const findUnique = vi.fn().mockResolvedValue(playlistRow());
    const prisma = mockPrisma({ musicPlaylist: { findUnique } });
    const found = await findUserMusicPlaylist(prisma, 'guild-1', 'user-1', 'お気に入り');
    expect(findUnique).toHaveBeenCalledWith({
      where: {
        guildId_ownerId_name: { guildId: 'guild-1', ownerId: 'user-1', name: 'お気に入り' },
      },
    });
    expect(found?.tracks).toEqual([trackData]);
    expect(found?.name).toBe('お気に入り');
  });

  it('findUserMusicPlaylist は無ければ null', async () => {
    const prisma = mockPrisma();
    await expect(findUserMusicPlaylist(prisma, 'g', 'u', 'なし')).resolves.toBeNull();
  });

  it('createUserMusicPlaylist は曲リストを JSON として保存する', async () => {
    const create = vi.fn().mockResolvedValue(playlistRow());
    const prisma = mockPrisma({ musicPlaylist: { create } });
    const created = await createUserMusicPlaylist(prisma, {
      guildId: 'guild-1',
      ownerId: 'user-1',
      name: 'お気に入り',
      tracks: [trackData],
    });
    expect(create).toHaveBeenCalledWith({
      data: { guildId: 'guild-1', ownerId: 'user-1', name: 'お気に入り', tracks: [trackData] },
    });
    expect(created.tracks).toEqual([trackData]);
  });

  it('listUserMusicPlaylists は更新順で件数つきの要約を返す', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValue([
        playlistRow({ name: 'a', tracks: [trackData, trackData] }),
        playlistRow({ name: 'b', tracks: [] }),
      ]);
    const prisma = mockPrisma({ musicPlaylist: { findMany } });
    const list = await listUserMusicPlaylists(prisma, 'guild-1', 'user-1');
    expect(findMany).toHaveBeenCalledWith({
      where: { guildId: 'guild-1', ownerId: 'user-1' },
      orderBy: { updatedAt: 'desc' },
    });
    expect(list.map((item) => [item.name, item.trackCount])).toEqual([
      ['a', 2],
      ['b', 0],
    ]);
  });

  it('deleteUserMusicPlaylist は所有者で絞って削除し、成否を返す', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = mockPrisma({ musicPlaylist: { deleteMany } });
    await expect(deleteUserMusicPlaylist(prisma, 'guild-1', 'user-1', 'a')).resolves.toBe(true);
    expect(deleteMany).toHaveBeenCalledWith({
      where: { guildId: 'guild-1', ownerId: 'user-1', name: 'a' },
    });

    const prisma2 = mockPrisma({
      musicPlaylist: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    });
    await expect(deleteUserMusicPlaylist(prisma2, 'guild-1', 'user-2', 'a')).resolves.toBe(false);
  });
});

describe('再生履歴', () => {
  it('recordMusicPlayHistory は曲情報を保存し、あふれが無ければ削除しない', async () => {
    const create = vi.fn().mockResolvedValue(undefined);
    const findMany = vi.fn().mockResolvedValue([]);
    const deleteMany = vi.fn().mockResolvedValue({ count: 0 });
    const prisma = mockPrisma({ musicPlayHistory: { create, findMany, deleteMany } });

    await recordMusicPlayHistory(prisma, { guildId: 'guild-1', track: queuedTrack });

    expect(create).toHaveBeenCalledWith({
      data: {
        guildId: 'guild-1',
        title: 'Song',
        author: 'Artist',
        durationMs: 180_000,
        uri: 'https://example.invalid/1',
        encoded: 'encoded-1',
        requesterId: 'user-9',
      },
    });
    expect(findMany).toHaveBeenCalledWith({
      where: { guildId: 'guild-1' },
      orderBy: { playedAt: 'desc' },
      skip: MUSIC_HISTORY_RETENTION_PER_GUILD,
      select: { id: true },
    });
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('recordMusicPlayHistory は保持件数を超えた古い行を削除する', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 2 });
    const prisma = mockPrisma({
      musicPlayHistory: {
        findMany: vi.fn().mockResolvedValue([{ id: 'old-1' }, { id: 'old-2' }]),
        deleteMany,
      },
    });

    await recordMusicPlayHistory(prisma, { guildId: 'guild-1', track: queuedTrack });

    expect(deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['old-1', 'old-2'] } } });
  });

  it('listRecentMusicHistory は新しい順に表示件数だけ取得する', async () => {
    const row = {
      id: 'history-1',
      guildId: 'guild-1',
      title: 'Song',
      author: 'Artist',
      durationMs: 180_000,
      uri: 'https://example.invalid/1',
      encoded: 'encoded-1',
      requesterId: 'user-9',
      playedAt: new Date('2026-12-18T02:00:00Z'),
    };
    const findMany = vi.fn().mockResolvedValue([row]);
    const prisma = mockPrisma({ musicPlayHistory: { findMany } });

    const recent = await listRecentMusicHistory(prisma, 'guild-1');

    expect(findMany).toHaveBeenCalledWith({
      where: { guildId: 'guild-1' },
      orderBy: { playedAt: 'desc' },
      take: MUSIC_HISTORY_DISPLAY_LIMIT,
    });
    expect(recent).toEqual([row]);
  });
});
