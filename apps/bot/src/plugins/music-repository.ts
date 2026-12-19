import type { Prisma, PrismaClient } from '@herta/db';
import type { QueuedTrack } from '../music/music-queue.js';

/**
 * 音楽プレイリスト・再生履歴の永続化 (S3a #1170)。
 *
 * プレイリストは Guild 内で所有者 (Discord ユーザー) ごとに管理し、
 * (guild_id, owner_id, name) で一意とする。曲リストは再生に必要な情報を
 * 持つ JSON 配列として `music_playlists.tracks` に保持する。
 * 再生履歴は Guild 単位で直近分だけを保持し、古いものから削除する。
 */

/** 1ユーザーが1 Guild に保存できるプレイリストの上限。 */
export const MAX_MUSIC_PLAYLISTS_PER_USER = 20;
/** 1プレイリストに保存できる曲数の上限 (キューの既定上限 200 と整合)。 */
export const MAX_MUSIC_PLAYLIST_TRACKS = 200;
/** プレイリスト名の最大長 (DB の VARCHAR(100) と一致)。 */
export const MAX_MUSIC_PLAYLIST_NAME_LENGTH = 100;
/** 再生履歴の保持件数 (Guild 単位)。 */
export const MUSIC_HISTORY_RETENTION_PER_GUILD = 200;
/** `/music recent` の表示件数。 */
export const MUSIC_HISTORY_DISPLAY_LIMIT = 20;

export interface MusicPlaylistTrackData {
  encoded: string;
  title: string;
  author: string;
  durationMs: number | null;
  uri: string | null;
}

export interface MusicPlaylistRecord {
  id: string;
  guildId: string;
  ownerId: string;
  name: string;
  tracks: MusicPlaylistTrackData[];
  createdAt: Date;
  updatedAt: Date;
}

export interface MusicPlaylistSummary {
  name: string;
  trackCount: number;
  updatedAt: Date;
}

export interface MusicPlayHistoryRecord {
  id: string;
  guildId: string;
  title: string;
  author: string;
  durationMs: number | null;
  uri: string | null;
  encoded: string;
  requesterId: string;
  playedAt: Date;
}

/** プレイリスト名を正規化する。前後空白を除き、空・上限超は null。 */
export function normalizeMusicPlaylistName(raw: string): string | null {
  const name = raw.trim();
  if (!name || name.length > MAX_MUSIC_PLAYLIST_NAME_LENGTH) return null;
  return name;
}

/** 再生中トラックを保存用データへ変換する (リクエスト者は保存しない)。 */
export function toMusicPlaylistTrackData(track: QueuedTrack): MusicPlaylistTrackData {
  return {
    encoded: track.encoded,
    title: track.title,
    author: track.author,
    durationMs: track.durationMs,
    uri: track.uri,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * DB の JSON 列を保存用トラック配列として防御的に読み出す。
 * 形式が壊れている要素は捨て、全体が配列でなければ空配列を返す。
 */
export function parseMusicPlaylistTracks(value: unknown): MusicPlaylistTrackData[] {
  if (!Array.isArray(value)) return [];
  const tracks: MusicPlaylistTrackData[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    if (typeof item.encoded !== 'string' || !item.encoded) continue;
    tracks.push({
      encoded: item.encoded,
      title: typeof item.title === 'string' ? item.title : '不明な曲',
      author: typeof item.author === 'string' ? item.author : '不明',
      durationMs:
        typeof item.durationMs === 'number' && Number.isFinite(item.durationMs)
          ? Math.max(0, Math.floor(item.durationMs))
          : null,
      uri: typeof item.uri === 'string' ? item.uri : null,
    });
  }
  return tracks;
}

type MusicPlaylistRow = {
  id: string;
  guildId: string;
  ownerId: string;
  name: string;
  tracks: Prisma.JsonValue;
  createdAt: Date;
  updatedAt: Date;
};

function toPlaylistRecord(row: MusicPlaylistRow): MusicPlaylistRecord {
  return {
    id: row.id,
    guildId: row.guildId,
    ownerId: row.ownerId,
    name: row.name,
    tracks: parseMusicPlaylistTracks(row.tracks),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function countUserMusicPlaylists(
  prisma: PrismaClient,
  guildId: string,
  ownerId: string,
): Promise<number> {
  return prisma.musicPlaylist.count({ where: { guildId, ownerId } });
}

export async function findUserMusicPlaylist(
  prisma: PrismaClient,
  guildId: string,
  ownerId: string,
  name: string,
): Promise<MusicPlaylistRecord | null> {
  const row = await prisma.musicPlaylist.findUnique({
    where: { guildId_ownerId_name: { guildId, ownerId, name } },
  });
  return row ? toPlaylistRecord(row) : null;
}

export async function createUserMusicPlaylist(
  prisma: PrismaClient,
  input: {
    guildId: string;
    ownerId: string;
    name: string;
    tracks: readonly MusicPlaylistTrackData[];
  },
): Promise<MusicPlaylistRecord> {
  const row = await prisma.musicPlaylist.create({
    data: {
      guildId: input.guildId,
      ownerId: input.ownerId,
      name: input.name,
      tracks: input.tracks as unknown as Prisma.InputJsonValue,
    },
  });
  return toPlaylistRecord(row);
}

export async function listUserMusicPlaylists(
  prisma: PrismaClient,
  guildId: string,
  ownerId: string,
): Promise<MusicPlaylistSummary[]> {
  const rows = await prisma.musicPlaylist.findMany({
    where: { guildId, ownerId },
    orderBy: { updatedAt: 'desc' },
  });
  return rows.map((row) => ({
    name: row.name,
    trackCount: parseMusicPlaylistTracks(row.tracks).length,
    updatedAt: row.updatedAt,
  }));
}

/** 所有者本人のプレイリストだけを削除する。削除できたら true。 */
export async function deleteUserMusicPlaylist(
  prisma: PrismaClient,
  guildId: string,
  ownerId: string,
  name: string,
): Promise<boolean> {
  const result = await prisma.musicPlaylist.deleteMany({
    where: { guildId, ownerId, name },
  });
  return result.count > 0;
}

/**
 * 再生履歴を1件記録し、Guild の保持件数を超えた分を古いものから削除する。
 * 呼び出し側 (再生開始フック) は失敗しても再生を止めないこと。
 */
export async function recordMusicPlayHistory(
  prisma: PrismaClient,
  input: { guildId: string; track: QueuedTrack },
): Promise<void> {
  const { track } = input;
  await prisma.musicPlayHistory.create({
    data: {
      guildId: input.guildId,
      title: track.title,
      author: track.author,
      durationMs: track.durationMs,
      uri: track.uri,
      encoded: track.encoded,
      requesterId: track.requesterId,
    },
  });
  const overflow = await prisma.musicPlayHistory.findMany({
    where: { guildId: input.guildId },
    orderBy: { playedAt: 'desc' },
    skip: MUSIC_HISTORY_RETENTION_PER_GUILD,
    select: { id: true },
  });
  if (overflow.length > 0) {
    await prisma.musicPlayHistory.deleteMany({
      where: { id: { in: overflow.map((row) => row.id) } },
    });
  }
}

export async function listRecentMusicHistory(
  prisma: PrismaClient,
  guildId: string,
  limit: number = MUSIC_HISTORY_DISPLAY_LIMIT,
): Promise<MusicPlayHistoryRecord[]> {
  const rows = await prisma.musicPlayHistory.findMany({
    where: { guildId },
    orderBy: { playedAt: 'desc' },
    take: Math.max(1, Math.min(MUSIC_HISTORY_RETENTION_PER_GUILD, Math.floor(limit))),
  });
  return rows.map((row) => ({
    id: row.id,
    guildId: row.guildId,
    title: row.title,
    author: row.author,
    durationMs: row.durationMs,
    uri: row.uri,
    encoded: row.encoded,
    requesterId: row.requesterId,
    playedAt: row.playedAt,
  }));
}
