import { HttpException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  buildModerationAdminSignature,
  verifyModerationAdminRequest,
} from './moderation-admin-auth';
import { ModerationAdminController } from './moderation-admin.controller';
import { ModerationAdminGuard } from './moderation-admin.guard';
import {
  ModerationAdminService,
  type ModerationAdminPrismaClient,
} from './moderation-admin.service';
import { isSafeAutomaticRegexPattern } from './moderation-config';

// CodeQL の ReDoS 検出が、テストデータとして書いた危険パターンのリテラル自体を
// 「非効率な正規表現」として誤検出するため、量化子は文字コードから組み立てる
const QUANT_PLUS = String.fromCharCode(43); // '+'
const QUANT_STAR = String.fromCharCode(42); // '*'

const GUILD_ID = '111111111111111111';
const OTHER_GUILD_ID = '222222222222222222';
const SECRET = 'test-secret-value-with-32-plus-chars!!';
const NOW = new Date('2026-12-23T12:00:00.000Z');

interface AuditEntry {
  data: Record<string, unknown>;
}

class FakePrisma implements ModerationAdminPrismaClient {
  pluginConfig: Record<string, unknown> = {
    autoMentionLimit: 7,
    autoExactWords: ['old'],
    customFutureKey: 'keep-me',
  };
  pluginEnabled = true;
  auditEntries: AuditEntry[] = [];
  upserts: string[] = [];

  auditLog = {
    create: async (args: Record<string, unknown>): Promise<unknown> => {
      this.auditEntries.push(args as unknown as AuditEntry);
      return {};
    },
  };

  async $transaction<T>(callback: (tx: ModerationAdminPrismaClient) => Promise<T>): Promise<T> {
    return callback(this);
  }

  async $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number> {
    if (query.includes('INSERT INTO guild_plugins')) {
      this.upserts.push(String(values[3]));
      this.pluginConfig = JSON.parse(String(values[3])) as Record<string, unknown>;
      return 1;
    }
    return 0;
  }

  async $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T> {
    if (query.includes('SELECT id FROM guilds')) {
      return (values[0] === GUILD_ID ? [{ id: GUILD_ID }] : []) as T;
    }
    if (query.includes('FROM guild_plugins')) {
      return [{ enabled: this.pluginEnabled, config: this.pluginConfig }] as T;
    }
    if (query.includes('FILTER (WHERE review_status')) {
      return [{ total: 4n, unreviewed: 1n, confirmed: 2n, false_positive: 1n, ignored: 0n }] as T;
    }
    if (query.includes('GROUP BY detection_kind')) {
      return [{ detection_kind: 'word_exact', count: 3n }] as T;
    }
    if (query.includes('COUNT(*) AS count FROM moderation_cases')) {
      return [{ count: 2n }] as T;
    }
    if (query.includes('COUNT(*) AS count FROM moderation_blacklist_entries')) {
      return [{ count: 5n }] as T;
    }
    if (query.includes('COUNT(*) AS count FROM moderation_detection_events')) {
      return [{ count: 1n }] as T;
    }
    if (query.includes('SELECT * FROM moderation_detection_events')) {
      return [
        {
          id: '0f8fad5b-d9cb-469f-a165-70867728950e',
          guild_id: GUILD_ID,
          message_id: '333',
          channel_id: '444',
          user_id: '555',
          detection_kind: 'word_exact',
          mode: 'observe',
          message_length: 12,
          observed_count: null,
          threshold: null,
          rule_index: 0,
          review_status: 'unreviewed',
          reviewed_by: null,
          reviewed_at: null,
          review_note: null,
          occurred_at: NOW,
          created_at: NOW,
          updated_at: NOW,
        },
      ] as T;
    }
    if (query.includes('COUNT(*) AS count FROM moderation_spam_image_hashes')) {
      return [{ count: 1n }] as T;
    }
    if (query.includes('SELECT * FROM moderation_spam_image_hashes')) {
      return [
        {
          id: '2f8fad5b-d9cb-469f-a165-70867728950e',
          guild_id: GUILD_ID,
          hash_algorithm: 'dhash64',
          hash_value: '0123456789abcdef',
          source: 'manual',
          created_by: 'admin-1',
          note: null,
          active: true,
          created_at: NOW,
          updated_at: NOW,
        },
      ] as T;
    }
    if (query.includes('moderation_violation_score_events')) {
      if (query.includes('COUNT(*) AS count')) {
        return [{ count: 1n }] as T;
      }
      return [
        { user_id: '555', current_score: 12, active_event_count: 3, last_violation_at: NOW },
      ] as T;
    }
    if (query.includes('SELECT * FROM moderation_cases')) {
      return [
        {
          id: '1f8fad5b-d9cb-469f-a165-70867728950e',
          guild_id: GUILD_ID,
          case_number: 3,
          action: 'timeout',
          target_user_id: '555',
          moderator_user_id: '666',
          reason: 'spam',
          status: 'active',
          duration_seconds: 600,
          expires_at: null,
          discord_action_id: null,
          source: 'automatic',
          origin_detection_id: null,
          created_at: NOW,
          updated_at: NOW,
        },
      ] as T;
    }
    throw new Error(`unexpected query: ${query}`);
  }
}

function makeGuard(secret: string | undefined): ModerationAdminGuard {
  const configService = { get: (_key: string) => secret } as never;
  return new ModerationAdminGuard(configService);
}

function makeContext(request: Record<string, unknown>) {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as never;
}

function signedRequest(options: {
  secret?: string;
  timestamp?: string;
  signature?: string;
  method?: string;
  path?: string;
  body?: string;
}) {
  const method = options.method ?? 'GET';
  const path = options.path ?? `/api/v1/admin/moderation/guilds/${GUILD_ID}/overview`;
  const body = options.body ?? '';
  const timestamp = options.timestamp ?? NOW.toISOString();
  const signature =
    options.signature ??
    buildModerationAdminSignature(options.secret ?? SECRET, {
      method,
      path,
      timestamp,
      body,
    });
  return {
    method,
    originalUrl: path,
    url: path,
    headers: { 'x-ivrm-timestamp': timestamp, 'x-ivrm-signature': signature },
    rawBody: Buffer.from(body, 'utf8'),
    body: undefined,
  };
}

function errorCode(error: unknown): string | undefined {
  if (error instanceof HttpException) {
    const response = error.getResponse() as { code?: string };
    return response.code;
  }
  return undefined;
}

describe('verifyModerationAdminRequest', () => {
  it('正しい署名を受け付ける', () => {
    const request = signedRequest({});
    expect(
      verifyModerationAdminRequest({
        secret: SECRET,
        method: 'GET',
        path: request.originalUrl,
        timestamp: NOW.toISOString(),
        signature: request.headers['x-ivrm-signature'],
        body: '',
        now: NOW,
      }),
    ).toBe('ok');
  });
});

describe('ModerationAdminGuard', () => {
  it('署名ヘッダなしは 401 unauthorized', () => {
    const guard = makeGuard(SECRET);
    const context = makeContext({
      method: 'GET',
      originalUrl: `/api/v1/admin/moderation/guilds/${GUILD_ID}/overview`,
      url: '',
      headers: {},
      rawBody: Buffer.from(''),
    });
    expect(() => guard.canActivate(context)).toThrowError(expect.objectContaining({ status: 401 }));
    try {
      guard.canActivate(context);
    } catch (error) {
      expect(errorCode(error)).toBe('unauthorized');
    }
  });

  it('署名不一致は 401 unauthorized', () => {
    const guard = makeGuard(SECRET);
    const context = makeContext(signedRequest({ signature: 'deadbeef'.repeat(8) }));
    expect(() => guard.canActivate(context)).toThrowError(expect.objectContaining({ status: 401 }));
  });

  it('timestamp が ±5 分を超えたら 401 unauthorized', () => {
    const guard = makeGuard(SECRET);
    const old = new Date(NOW.getTime() - 6 * 60 * 1000).toISOString();
    const context = makeContext(signedRequest({ timestamp: old }));
    expect(() => guard.canActivate(context)).toThrowError(expect.objectContaining({ status: 401 }));
  });

  it('シークレット未設定は 503 moderation_admin_unavailable (fail-closed)', () => {
    const guard = makeGuard(undefined);
    const context = makeContext(signedRequest({}));
    try {
      guard.canActivate(context);
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({ status: 503 });
      expect(errorCode(error)).toBe('moderation_admin_unavailable');
    }
  });

  it('シークレットが32文字未満でも 503 で全拒否', () => {
    const guard = makeGuard('short-secret');
    const context = makeContext(signedRequest({ secret: 'short-secret' }));
    expect(() => guard.canActivate(context)).toThrowError(expect.objectContaining({ status: 503 }));
  });

  it('正しい署名 (PUT + body) を通す', () => {
    const guard = makeGuard(SECRET);
    const body = JSON.stringify({ actorId: 'admin-1', autoExactWords: ['x'] });
    const path = `/api/v1/admin/moderation/guilds/${GUILD_ID}/config/keywords`;
    const context = makeContext(
      signedRequest({ method: 'PUT', path, body, timestamp: new Date().toISOString() }),
    );
    expect(guard.canActivate(context)).toBe(true);
  });
});

describe('ModerationAdminService / Controller', () => {
  it('未知 Guild は 404 guild_not_found、形式不正は 400', async () => {
    const service = new ModerationAdminService(new FakePrisma());
    await expect(service.getOverview(OTHER_GUILD_ID)).rejects.toMatchObject({ status: 404 });
    const notFoundError: unknown = await service
      .getOverview(OTHER_GUILD_ID)
      .catch((e: unknown) => e);
    expect(errorCode(notFoundError)).toBe('guild_not_found');
    await expect(service.getOverview('not-a-number')).rejects.toMatchObject({ status: 400 });
  });

  it('overview は統計・ケース件数・ブラックリスト件数・config要約を返す', async () => {
    const service = new ModerationAdminService(new FakePrisma());
    const overview = await service.getOverview(GUILD_ID);
    expect(overview.detections.total).toBe(4);
    expect(overview.detections.reviewed).toBe(3);
    expect(overview.detections.kindCounts.word_exact).toBe(3);
    expect(overview.caseCount).toBe(2);
    expect(overview.blacklistCount).toBe(5);
    expect(overview.pluginEnabled).toBe(true);
    expect(overview.configSummary.keywordCounts.autoExactWords).toBe(1);
  });

  it('detections の応答形に本文キーが無く、日時は ISO 文字列', async () => {
    const service = new ModerationAdminService(new FakePrisma());
    const result = await service.listDetections(GUILD_ID, {});
    expect(result.total).toBe(1);
    const item = result.items[0]!;
    expect(Object.keys(item).sort()).toEqual(
      [
        'channelId',
        'createdAt',
        'detectionKind',
        'guildId',
        'id',
        'messageId',
        'messageLength',
        'mode',
        'observedCount',
        'occurredAt',
        'reviewNote',
        'reviewStatus',
        'reviewedAt',
        'reviewedBy',
        'ruleIndex',
        'threshold',
        'updatedAt',
        'userId',
      ].sort(),
    );
    expect(item.occurredAt).toBe(NOW.toISOString());
    for (const key of Object.keys(item)) {
      expect(key).not.toMatch(/content|text|body/i);
    }
  });

  it('cases の応答形に本文キーが無い', async () => {
    const service = new ModerationAdminService(new FakePrisma());
    const result = await service.listCases(GUILD_ID, {});
    const item = result.items[0]!;
    expect(item.caseNumber).toBe(3);
    expect(item.createdAt).toBe(NOW.toISOString());
    for (const key of Object.keys(item)) {
      expect(key).not.toMatch(/content|text|body/i);
    }
  });

  it('keywords 更新: 上限超過は 400', async () => {
    const service = new ModerationAdminService(new FakePrisma());
    const tooMany = Array.from({ length: 101 }, (_, i) => `word-${i}`);
    await expect(
      service.updateKeywords(GUILD_ID, { actorId: 'admin-1', autoExactWords: tooMany }),
    ).rejects.toMatchObject({ status: 400 });
    const tooLong = ['a'.repeat(121)];
    await expect(
      service.updateKeywords(GUILD_ID, { actorId: 'admin-1', autoContainsWords: tooLong }),
    ).rejects.toMatchObject({ status: 400 });
    const tooManyRegex = Array.from({ length: 21 }, (_, i) => `pattern-${i}`);
    await expect(
      service.updateKeywords(GUILD_ID, { actorId: 'admin-1', autoRegexPatterns: tooManyRegex }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('keywords 更新: 他 config キーを保持し、監査が1件書かれる', async () => {
    const prisma = new FakePrisma();
    const service = new ModerationAdminService(prisma);
    const result = await service.updateKeywords(GUILD_ID, {
      actorId: 'admin-1',
      autoExactWords: ['New Word'],
    });
    expect(result.config.autoExactWords).toEqual(['new word']);
    expect(result.config.autoMentionLimit).toBe(7);
    const stored = prisma.pluginConfig;
    expect(stored.customFutureKey).toBe('keep-me');
    expect(stored.autoMentionLimit).toBe(7);
    expect(stored.autoExactWords).toEqual(['new word']);
    expect(prisma.auditEntries).toHaveLength(1);
    const audit = prisma.auditEntries[0]!.data;
    expect(audit.actorId).toBe('admin-1');
    expect(audit.event).toBe('moderation.config.keywords_update');
    expect((audit.metadata as { source: string }).source).toBe('dashboard');
  });

  it('spam-image-hashes は登録簿の実データを返す (S2 実体化)', async () => {
    const controller = new ModerationAdminController(new ModerationAdminService(new FakePrisma()));
    const result = await controller.spamImageHashes(GUILD_ID, {});
    expect(result.total).toBe(1);
    const item = result.items[0]!;
    expect(item.hashAlgorithm).toBe('dhash64');
    expect(item.hashValue).toBe('0123456789abcdef');
    expect(item.active).toBe(true);
    expect(item.createdAt).toBe(NOW.toISOString());
    for (const key of Object.keys(item)) {
      expect(key).not.toMatch(/content|text|body|image/i);
    }
  });

  it('violators は台帳集計の実データを返す (S3 実体化)', async () => {
    const controller = new ModerationAdminController(new ModerationAdminService(new FakePrisma()));
    const result = await controller.violators(GUILD_ID, {});
    expect(result.total).toBe(1);
    expect(result.items[0]).toEqual({
      userId: '555',
      currentScore: 12,
      activeEventCount: 3,
      lastViolationAt: NOW.toISOString(),
    });
  });

  it('score 更新: 他 config キーを保持し、監査が1件書かれる', async () => {
    const prisma = new FakePrisma();
    const service = new ModerationAdminService(prisma);
    const result = await service.updateScoreConfig(GUILD_ID, {
      actorId: 'admin-1',
      violationScoreEnabled: true,
      violationScorePoints: [{ kind: 'spam_image', points: 7 }],
    });
    expect(result.violationScore.violationScoreEnabled).toBe(true);
    expect(result.violationScore.violationScorePoints).toContainEqual({
      kind: 'spam_image',
      points: 7,
    });
    expect(result.violationScore.violationScorePoints).toContainEqual({
      kind: 'url_malicious',
      points: 5,
    });
    const stored = prisma.pluginConfig;
    expect(stored.customFutureKey).toBe('keep-me');
    expect(stored.violationScoreEnabled).toBe(true);
    expect(prisma.auditEntries).toHaveLength(1);
    const audit = prisma.auditEntries[0]!.data;
    expect(audit.actorId).toBe('admin-1');
    expect(audit.event).toBe('moderation.config.violation_score_update');
  });

  it('score 更新: 不正な配点・閾値・actorId 欠落は 400 で書き込まれない', async () => {
    const prisma = new FakePrisma();
    const service = new ModerationAdminService(prisma);
    await expect(
      service.updateScoreConfig(GUILD_ID, { violationScoreEnabled: true }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.updateScoreConfig(GUILD_ID, {
        actorId: 'admin-1',
        violationScorePoints: [{ kind: 'unknown_kind', points: 1 }],
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.updateScoreConfig(GUILD_ID, {
        actorId: 'admin-1',
        violationScorePoints: [{ kind: 'spam_image', points: 101 }],
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.updateScoreConfig(GUILD_ID, {
        actorId: 'admin-1',
        violationScoreThresholds: [
          { points: 10, action: 'timeout', timeoutMinutes: 10 },
          { points: 10, action: 'kick', timeoutMinutes: 10 },
        ],
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.updateScoreConfig(GUILD_ID, { actorId: 'admin-1', violationScoreDecayDays: 0 }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(service.updateScoreConfig(GUILD_ID, { actorId: 'admin-1' })).rejects.toMatchObject(
      { status: 400 },
    );
    expect(prisma.auditEntries).toHaveLength(0);
  });

  it('config 取得に違反点数の正規化済み設定が含まれる', async () => {
    const service = new ModerationAdminService(new FakePrisma());
    const result = await service.getConfig(GUILD_ID);
    expect(result.violationScore.violationScoreEnabled).toBe(false);
    expect(result.violationScore.violationScoreDecayDays).toBe(30);
    expect(result.violationScore.violationScorePoints).toContainEqual({
      kind: 'url_malicious',
      points: 5,
    });
    expect(result.violationScore.violationScoreThresholds).toContainEqual({
      points: 10,
      action: 'timeout',
      timeoutMinutes: 10,
    });
  });

  it('検知種別フィルターは url_malicious / spam_image を受け付ける', async () => {
    const service = new ModerationAdminService(new FakePrisma());
    await expect(service.listDetections(GUILD_ID, { kind: 'spam_image' })).resolves.toMatchObject({
      total: 1,
    });
    const overview = await service.getOverview(GUILD_ID);
    expect(overview.detections.kindCounts).toHaveProperty('url_malicious', 0);
    expect(overview.detections.kindCounts).toHaveProperty('spam_image', 0);
  });
});

describe('isSafeAutomaticRegexPattern', () => {
  it('通常のキーワード正規表現を通す', () => {
    for (const pattern of [
      '^foo\\d+$',
      'spam|free',
      '(foo|bar)+baz',
      'https?://example\\.com',
      '[a-z0-9]+',
      'a{2,3}',
      '^(?:ng|ok)word$',
      'a+b*c?',
    ]) {
      expect(isSafeAutomaticRegexPattern(pattern), pattern).toBe(true);
    }
  });

  it('長さ境界 (120文字は可、121文字と空は不可)', () => {
    expect(isSafeAutomaticRegexPattern('a'.repeat(120))).toBe(true);
    expect(isSafeAutomaticRegexPattern('a'.repeat(121))).toBe(false);
    expect(isSafeAutomaticRegexPattern('')).toBe(false);
  });

  it('コンパイルできないパターンを弾く', () => {
    for (const pattern of ['[invalid', '(', 'a)', 'x{2,1}']) {
      expect(isSafeAutomaticRegexPattern(pattern), pattern).toBe(false);
    }
  });

  it('後方参照と先読み/後読みを弾く', () => {
    for (const pattern of ['(a)\\1', '(?=secret)secret', '(?!x)y', '(?<=x)y', '(?<!x)y']) {
      expect(isSafeAutomaticRegexPattern(pattern), pattern).toBe(false);
    }
  });

  it('入れ子量化 (量化されたグループ内包量化) を弾く', () => {
    for (const pattern of [
      `(a${QUANT_PLUS})${QUANT_PLUS}$`,
      `(a${QUANT_STAR})${QUANT_STAR}`,
      `(\\d${QUANT_PLUS})${QUANT_STAR}`,
      `((a${QUANT_PLUS}))${QUANT_PLUS}`,
      `([a-z]${QUANT_PLUS})${QUANT_STAR}$`,
      `(.${QUANT_PLUS})${QUANT_PLUS}$`,
      `(a?)${QUANT_PLUS}`,
      `(x${QUANT_PLUS}x${QUANT_PLUS})${QUANT_PLUS}y`,
    ]) {
      expect(isSafeAutomaticRegexPattern(pattern), pattern).toBe(false);
    }
  });

  it('量化された重なり合う選択肢と同一アトムの量化の隣接を弾く', () => {
    for (const pattern of [
      `(a|aa)${QUANT_PLUS}$`,
      `(a|a)${QUANT_STAR}`,
      `(\\d|\\w)${QUANT_PLUS}`,
      `.${QUANT_STAR}.${QUANT_STAR}`,
      `\\d${QUANT_PLUS}\\d${QUANT_PLUS}`,
      `a${QUANT_STAR}a${QUANT_PLUS}`,
    ]) {
      expect(isSafeAutomaticRegexPattern(pattern), pattern).toBe(false);
    }
  });

  it('service 経由でも危険なパターンは 400 で書き込まれない', async () => {
    const prisma = new FakePrisma();
    const service = new ModerationAdminService(prisma);
    await expect(
      service.updateKeywords(GUILD_ID, {
        actorId: 'admin-1',
        autoRegexPatterns: [`(a${QUANT_PLUS})${QUANT_PLUS}$`],
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.updateKeywords(GUILD_ID, { actorId: 'admin-1', autoRegexPatterns: ['[invalid'] }),
    ).rejects.toMatchObject({ status: 400 });
    expect(prisma.auditEntries).toHaveLength(0);
    expect(prisma.pluginConfig.autoRegexPatterns).toBeUndefined();
  });
});
