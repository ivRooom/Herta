import { ModerationValidationError } from './config.js';
import { normalizeSpamImageHash, SPAM_IMAGE_HASH_ALGORITHM } from './spam-image.js';
import type { ModerationPrismaClient } from './service.js';

/**
 * スパム画像の既知ハッシュ登録簿（`moderation_spam_image_hashes`）の
 * サービス層（Epic #1238 / S2 #1236）。保存するのはハッシュ値と登録
 * メタデータのみで、画像そのものや添付URLは保存しない。
 * Admin（S4）からの登録・無効化もこの層を経由する想定。
 */
export type ModerationSpamImageHashSource = 'discord' | 'admin' | 'seed';

export interface ModerationSpamImageHashRecord {
  id: string;
  guildId: string;
  hashAlgorithm: string;
  hashValue: string;
  source: ModerationSpamImageHashSource;
  createdBy: string;
  note: string | null;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface RegisterModerationSpamImageHashInput {
  guildId: string;
  hashValue: string;
  createdBy: string;
  note?: string | null;
  source?: ModerationSpamImageHashSource;
}

interface ModerationSpamImageHashRow {
  id: string;
  guild_id: string;
  hash_algorithm: string;
  hash_value: string;
  source: string;
  created_by: string;
  note: string | null;
  active: boolean;
  created_at: Date;
  updated_at: Date;
}

export const MAX_SPAM_IMAGE_HASH_NOTE_LENGTH = 200;
export const MAX_ACTIVE_SPAM_IMAGE_HASHES_PER_GUILD = 500;

const SPAM_IMAGE_HASH_SOURCES: ModerationSpamImageHashSource[] = ['discord', 'admin', 'seed'];

/**
 * ハッシュを登録する。同一 Guild・同一ハッシュの再登録は既存行を有効化し、
 * 登録者・メモを最新で上書きする（冪等）。
 */
export async function registerModerationSpamImageHash(
  prisma: ModerationPrismaClient,
  input: RegisterModerationSpamImageHashInput,
): Promise<ModerationSpamImageHashRecord> {
  assertDiscordId(input.guildId, 'Guild ID');
  assertDiscordId(input.createdBy, '登録者ID');
  const hashValue = normalizeSpamImageHash(input.hashValue);
  if (hashValue === null) {
    throw new ModerationValidationError('スパム画像ハッシュが不正です');
  }
  const note = normalizeSpamImageHashNote(input.note);
  const source = normalizeSpamImageHashSource(input.source);

  const rows = await prisma.$queryRawUnsafe<ModerationSpamImageHashRow[]>(
    `INSERT INTO moderation_spam_image_hashes (
       guild_id,
       hash_algorithm,
       hash_value,
       source,
       created_by,
       note,
       active
     ) VALUES ($1, $2, $3, $4, $5, $6, TRUE)
     ON CONFLICT (guild_id, hash_algorithm, hash_value)
     DO UPDATE SET
       source = EXCLUDED.source,
       created_by = EXCLUDED.created_by,
       note = EXCLUDED.note,
       active = TRUE,
       updated_at = NOW()
     RETURNING *`,
    input.guildId,
    SPAM_IMAGE_HASH_ALGORITHM,
    hashValue,
    source,
    input.createdBy,
    note,
  );
  const row = rows[0];
  if (!row) throw new Error('スパム画像ハッシュの登録に失敗しました');
  return toSpamImageHashRecord(row);
}

/** 検知に使う有効な登録ハッシュを返す（Guild あたり上限件数まで）。 */
export async function listActiveModerationSpamImageHashes(
  prisma: ModerationPrismaClient,
  guildId: string,
): Promise<ModerationSpamImageHashRecord[]> {
  assertDiscordId(guildId, 'Guild ID');
  const rows = await prisma.$queryRawUnsafe<ModerationSpamImageHashRow[]>(
    `SELECT *
     FROM moderation_spam_image_hashes
     WHERE guild_id = $1
       AND active = TRUE
     ORDER BY created_at DESC
     LIMIT $2`,
    guildId,
    MAX_ACTIVE_SPAM_IMAGE_HASHES_PER_GUILD,
  );
  return rows.map(toSpamImageHashRecord);
}

/** 管理用の一覧（無効化済みも含められる）。S4 の Admin 画面が使う想定。 */
export async function listModerationSpamImageHashes(
  prisma: ModerationPrismaClient,
  guildId: string,
  options: { includeInactive?: boolean; limit?: number } = {},
): Promise<ModerationSpamImageHashRecord[]> {
  assertDiscordId(guildId, 'Guild ID');
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 500);
  const rows = await prisma.$queryRawUnsafe<ModerationSpamImageHashRow[]>(
    `SELECT *
     FROM moderation_spam_image_hashes
     WHERE guild_id = $1
       AND ($2::boolean = TRUE OR active = TRUE)
     ORDER BY active DESC, created_at DESC
     LIMIT $3`,
    guildId,
    options.includeInactive ?? false,
    limit,
  );
  return rows.map(toSpamImageHashRecord);
}

/** ハッシュの有効/無効を切り替える。対象が無ければ null。 */
export async function setModerationSpamImageHashActive(
  prisma: ModerationPrismaClient,
  input: { guildId: string; hashId: string; active: boolean },
): Promise<ModerationSpamImageHashRecord | null> {
  assertDiscordId(input.guildId, 'Guild ID');
  if (typeof input.hashId !== 'string' || input.hashId.length === 0) {
    throw new ModerationValidationError('スパム画像ハッシュIDが不正です');
  }
  const rows = await prisma.$queryRawUnsafe<ModerationSpamImageHashRow[]>(
    `UPDATE moderation_spam_image_hashes
     SET active = $3,
         updated_at = NOW()
     WHERE guild_id = $1
       AND id = $2::uuid
     RETURNING *`,
    input.guildId,
    input.hashId,
    input.active,
  );
  const row = rows[0];
  return row ? toSpamImageHashRecord(row) : null;
}

export function normalizeSpamImageHashNote(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    throw new ModerationValidationError('メモが不正です');
  }
  const note = value.trim();
  if (!note) return null;
  if (note.length > MAX_SPAM_IMAGE_HASH_NOTE_LENGTH) {
    throw new ModerationValidationError(
      `メモは${MAX_SPAM_IMAGE_HASH_NOTE_LENGTH}文字以内で入力してください`,
    );
  }
  return note;
}

function normalizeSpamImageHashSource(
  value: ModerationSpamImageHashSource | undefined,
): ModerationSpamImageHashSource {
  if (value === undefined) return 'discord';
  if (!SPAM_IMAGE_HASH_SOURCES.includes(value)) {
    throw new ModerationValidationError('登録元が不正です');
  }
  return value;
}

function toSpamImageHashRecord(row: ModerationSpamImageHashRow): ModerationSpamImageHashRecord {
  return {
    id: row.id,
    guildId: row.guild_id,
    hashAlgorithm: row.hash_algorithm,
    hashValue: row.hash_value,
    source: (SPAM_IMAGE_HASH_SOURCES as string[]).includes(row.source)
      ? (row.source as ModerationSpamImageHashSource)
      : 'discord',
    createdBy: row.created_by,
    note: row.note,
    active: row.active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function assertDiscordId(value: string, label: string): void {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new ModerationValidationError(`${label}が不正です`);
  }
}
