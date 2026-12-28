import type { PluginRuntimeContext } from '@herta/plugin-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SenryuDetectionConfig } from './config.js';
import { detectVerse, type DetectionResult, type VerseDetection } from './detect.js';
import { senryuDetectionManifest } from './manifest.js';
import {
  DELETE_BUTTON_CUSTOM_ID_PREFIX,
  MAX_PROCESSED_MESSAGE_IDS,
  SENRYU_RANKING_TICK_INTERVAL_MS,
  VOTE_BUTTON_CUSTOM_ID_PREFIX,
  buildDetectionContent,
  buildVoteButtonCustomId,
  formatVoteButtonLabel,
  handleSenryuComponent,
  handleSenryuMessage,
  handleSenryuMessageDelete,
  parseVoteButtonCustomId,
  resetSenryuDetectionState,
  senryuDetectionPlugin,
  startSenryuRankingScheduler,
  type SenryuDetectionDependencies,
} from './plugin.js';
import type { SenryuRankingStore } from './ranking.js';
import { SENRYU_RULES_TTL_MS, type SenryuRuleSnapshot, type SenryuRuleStore } from './rules.js';
import { ListSeasonWordDetector, type SeasonWordEntry } from './season-words.js';
import type { SenryuVoteKind, SenryuVoteStore } from './votes.js';

type Context = PluginRuntimeContext<SenryuDetectionConfig, unknown, unknown>;

const detection: VerseDetection = {
  kind: 'five-seven-five',
  pattern: [5, 7, 5],
  totalMora: 17,
  reading: 'フルイケヤカエル トビコムミズノオト',
  phrases: [
    { text: '古池や', reading: 'フルイケヤ', moraCount: 5, morphemes: [] },
    { text: '蛙飛び込む', reading: 'カエル トビコム', moraCount: 7, morphemes: [] },
    { text: '水の音', reading: 'ミズノオト', moraCount: 5, morphemes: [] },
  ],
  morphemes: [],
  seasonWords: [],
};

const matched: DetectionResult = { matched: true, detection };
const notMatched: DetectionResult = { matched: false, reason: 'mora-mismatch' };
const matchDetect: SenryuDetectionDependencies['detect'] = async () => matched;
const noMatchDetect: SenryuDetectionDependencies['detect'] = async () => notMatched;

beforeEach(() => {
  resetSenryuDetectionState();
});

function createContext(config: Record<string, unknown> = { enabled: true }): Context {
  return {
    client: undefined,
    prisma: undefined,
    logger: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    } as unknown as Context['logger'],
    guildId: '111',
    config: config as unknown as SenryuDetectionConfig,
    manifest: senryuDetectionManifest,
  };
}

interface TestMessage {
  id: string;
  guildId: string | null;
  channelId: string;
  content: string;
  webhookId: string | null;
  system: boolean;
  author: { id: string; bot: boolean };
  reply: ReturnType<typeof vi.fn>;
}

function createMessage(overrides: Partial<TestMessage> = {}): TestMessage {
  return {
    id: 'msg-1',
    guildId: '111',
    channelId: '222',
    content: '古池や蛙飛び込む水の音',
    webhookId: null,
    system: false,
    author: { id: '333', bot: false },
    reply: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('handleSenryuMessage の門番', () => {
  it('Guild が一致しないメッセージには反応しない', async () => {
    const message = createMessage({ guildId: '999' });
    await handleSenryuMessage(createContext(), message, { detect: matchDetect });
    expect(message.reply).not.toHaveBeenCalled();
  });

  it('DM (guildId なし) には反応しない', async () => {
    const message = createMessage({ guildId: null });
    await handleSenryuMessage(createContext(), message, { detect: matchDetect });
    expect(message.reply).not.toHaveBeenCalled();
  });

  it('Bot・Webhook・システムメッセージには反応しない', async () => {
    for (const overrides of [
      { author: { id: '333', bot: true } },
      { webhookId: '777' },
      { system: true },
    ]) {
      const message = createMessage(overrides);
      await handleSenryuMessage(createContext(), message, { detect: matchDetect });
      expect(message.reply).not.toHaveBeenCalled();
    }
  });

  it('本文が空なら反応しない', async () => {
    const message = createMessage({ content: '' });
    await handleSenryuMessage(createContext(), message, { detect: matchDetect });
    expect(message.reply).not.toHaveBeenCalled();
  });

  it('config が未設定 (既定 OFF) なら反応しない', async () => {
    const message = createMessage();
    await handleSenryuMessage(createContext({}), message, { detect: matchDetect });
    expect(message.reply).not.toHaveBeenCalled();
  });

  it('blocked チャンネルでは反応せず、allowed 外でも反応しない', async () => {
    const blocked = createMessage({ id: 'msg-blocked' });
    await handleSenryuMessage(
      createContext({ enabled: true, blockedChannelIds: ['222'] }),
      blocked,
      {
        detect: matchDetect,
      },
    );
    expect(blocked.reply).not.toHaveBeenCalled();

    const notAllowed = createMessage({ id: 'msg-not-allowed' });
    await handleSenryuMessage(
      createContext({ enabled: true, allowedChannelIds: ['999'] }),
      notAllowed,
      { detect: matchDetect },
    );
    expect(notAllowed.reply).not.toHaveBeenCalled();
  });

  it('検出が成立しなければ返信しない', async () => {
    const message = createMessage();
    await handleSenryuMessage(createContext(), message, { detect: noMatchDetect });
    expect(message.reply).not.toHaveBeenCalled();
  });
});

describe('handleSenryuMessage の返信', () => {
  it('成立時は文案＋区切り表示＋削除ボタン付きで返信し、メンションを無効化する', async () => {
    const message = createMessage();
    await handleSenryuMessage(createContext(), message, { detect: matchDetect });
    expect(message.reply).toHaveBeenCalledTimes(1);
    const options = message.reply.mock.calls[0]?.[0] as {
      content: string;
      components: Array<{ components: Array<{ custom_id: string; label: string }> }>;
      allowedMentions: { parse: [] };
    };
    expect(options.content).toBe('川柳っぽいのを検出しました！\n古池や／蛙飛び込む／水の音');
    expect(options.allowedMentions).toEqual({ parse: [] });
    expect(options.components[0]?.components[0]?.custom_id).toBe(
      `${DELETE_BUTTON_CUSTOM_ID_PREFIX}333`,
    );
    expect(options.components[0]?.components[0]?.label).toBe('削除');
  });

  it('返信に失敗しても例外を投げず logger.warn に留める (fail-soft)', async () => {
    const context = createContext();
    const message = createMessage({
      reply: vi.fn(async () => {
        throw new Error('discord error');
      }),
    });
    await expect(
      handleSenryuMessage(context, message, { detect: matchDetect }),
    ).resolves.toBeUndefined();
    expect(context.logger.warn).toHaveBeenCalled();
  });

  it('解析失敗 (analyzer-error) は返信せず logger.warn に理由を残す', async () => {
    const context = createContext();
    const message = createMessage();
    const analyzerError: SenryuDetectionDependencies['detect'] = async () => ({
      matched: false,
      reason: 'analyzer-error',
    });
    await expect(
      handleSenryuMessage(context, message, { detect: analyzerError }),
    ).resolves.toBeUndefined();
    expect(message.reply).not.toHaveBeenCalled();
    expect(context.logger.warn).toHaveBeenCalledTimes(1);
  });

  it('通常の不成立 (mora-mismatch 等) では logger.warn を出さない', async () => {
    const context = createContext();
    const message = createMessage();
    await handleSenryuMessage(context, message, { detect: noMatchDetect });
    expect(message.reply).not.toHaveBeenCalled();
    expect(context.logger.warn).not.toHaveBeenCalled();
  });

  it('実検出コア: 肯定例に返信し、否定例 (5-7-6) には無反応', async () => {
    const positive = createMessage({ id: 'msg-real-positive' });
    await handleSenryuMessage(createContext(), positive, {
      detect: (text) => detectVerse(text),
    });
    expect(positive.reply).toHaveBeenCalledTimes(1);

    // 否定例は肯定例と Guild×ユーザーを分ける。同一ユーザーだと肯定例で
    // 記録されたクールダウンが否定例の誤検出を隠してしまい、否定例の
    // assertion がクールダウン依存で素通りし得るため (CodeRabbit 指摘)。
    const negative = createMessage({
      id: 'msg-real-negative',
      content: 'ガチャ結果確認したらこんなだった',
      author: { id: '444', bot: false },
    });
    await handleSenryuMessage(createContext(), negative, {
      detect: (text) => detectVerse(text),
    });
    expect(negative.reply).not.toHaveBeenCalled();
  }, 30000);
});

describe('buildDetectionContent の文案振り分け (S3)', () => {
  it('17 音＋季語ありは「俳句っぽい」', () => {
    expect(buildDetectionContent({ ...detection, seasonWords: ['蛙'] })).toBe(
      '俳句っぽいのを検出しました！\n古池や／蛙飛び込む／水の音',
    );
  });

  it('17 音＋季語なしは「川柳っぽい」', () => {
    expect(buildDetectionContent(detection)).toBe(
      '川柳っぽいのを検出しました！\n古池や／蛙飛び込む／水の音',
    );
  });

  it('31 音は「短歌っぽい」で 5-7-5-7-7 の区切り表示', () => {
    const tankaDetection: VerseDetection = {
      kind: 'tanka',
      pattern: [5, 7, 5, 7, 7],
      totalMora: 31,
      reading: '',
      phrases: [
        { text: '月が出る', reading: '', moraCount: 5, morphemes: [] },
        { text: '空を見ながら', reading: '', moraCount: 7, morphemes: [] },
        { text: '願うのだ', reading: '', moraCount: 5, morphemes: [] },
        { text: '君の幸せ', reading: '', moraCount: 7, morphemes: [] },
        { text: 'いつも祈るよ', reading: '', moraCount: 7, morphemes: [] },
      ],
      morphemes: [],
      seasonWords: [],
    };
    expect(buildDetectionContent(tankaDetection)).toBe(
      '短歌っぽいのを検出しました！\n月が出る／空を見ながら／願うのだ／君の幸せ／いつも祈るよ',
    );
  });
});

describe('実検出コア (既定の検出経路) での S3 統合', () => {
  const TANKA_TEXT = '月が出る空を見ながら願うのだ君の幸せいつも祈るよ';

  it('季語あり 17 音は「俳句っぽい」で返信する (古池や…、季語は蛙)', async () => {
    const message = createMessage({ id: 'msg-s3-haiku' });
    await handleSenryuMessage(createContext({ enabled: true }), message);
    expect(message.reply).toHaveBeenCalledTimes(1);
    const options = message.reply.mock.calls[0]?.[0] as { content: string };
    expect(options.content).toBe('俳句っぽいのを検出しました！\n古池や／蛙飛び込む／水の音');
  }, 30_000);

  it('季語なし 17 音は「川柳っぽい」で返信する (ガチャ回し…)', async () => {
    const message = createMessage({
      id: 'msg-s3-senryu',
      content: 'ガチャ回し推しが出るまで寝不足だ',
    });
    await handleSenryuMessage(createContext({ enabled: true }), message);
    expect(message.reply).toHaveBeenCalledTimes(1);
    const options = message.reply.mock.calls[0]?.[0] as { content: string };
    expect(options.content).toBe(
      '川柳っぽいのを検出しました！\nガチャ回し／推しが出るまで／寝不足だ',
    );
  }, 30_000);

  it('短歌は detectTanka 既定 (true) で「短歌っぽい」と返信する', async () => {
    const message = createMessage({ id: 'msg-s3-tanka', content: TANKA_TEXT });
    await handleSenryuMessage(createContext({ enabled: true }), message);
    expect(message.reply).toHaveBeenCalledTimes(1);
    const options = message.reply.mock.calls[0]?.[0] as { content: string };
    expect(options.content).toBe(
      '短歌っぽいのを検出しました！\n月が出る／空を見ながら／願うのだ／君の幸せ／いつも祈るよ',
    );
  }, 30_000);

  it('detectTanka: false では短歌に無反応で、17 音形は従来どおり検出する', async () => {
    const tanka = createMessage({ id: 'msg-s3-tanka-off', content: TANKA_TEXT });
    await handleSenryuMessage(createContext({ enabled: true, detectTanka: false }), tanka);
    expect(tanka.reply).not.toHaveBeenCalled();

    const senryu = createMessage({
      id: 'msg-s3-senryu-off',
      content: 'ガチャ回し推しが出るまで寝不足だ',
      author: { id: '444', bot: false },
    });
    await handleSenryuMessage(createContext({ enabled: true, detectTanka: false }), senryu);
    expect(senryu.reply).toHaveBeenCalledTimes(1);
  }, 30_000);

  it('否定例 (5-7-6) には既定の検出経路でも無反応', async () => {
    const negative = createMessage({
      id: 'msg-s3-negative',
      content: 'ガチャ結果確認したらこんなだった',
    });
    await handleSenryuMessage(createContext({ enabled: true }), negative);
    expect(negative.reply).not.toHaveBeenCalled();
  }, 30_000);
});

describe('二重防止とクールダウン', () => {
  it('同一メッセージの再処理では二重に返信しない', async () => {
    const context = createContext({ enabled: true, cooldownSeconds: 0 });
    const message = createMessage();
    await handleSenryuMessage(context, message, { detect: matchDetect });
    await handleSenryuMessage(context, message, { detect: matchDetect });
    expect(message.reply).toHaveBeenCalledTimes(1);
  });

  it('処理済みIDは上限を超えると古いものから evict される', async () => {
    const context = createContext({ enabled: true, cooldownSeconds: 0 });
    for (let i = 0; i <= MAX_PROCESSED_MESSAGE_IDS; i += 1) {
      await handleSenryuMessage(context, createMessage({ id: `msg-${i}` }), {
        detect: noMatchDetect,
      });
    }
    // 最初の ID は evict 済みなので再処理できる
    const evicted = createMessage({ id: 'msg-0' });
    await handleSenryuMessage(context, evicted, { detect: matchDetect });
    expect(evicted.reply).toHaveBeenCalledTimes(1);
    // 最新の ID は保持されているので再処理しない
    const retained = createMessage({ id: `msg-${MAX_PROCESSED_MESSAGE_IDS}` });
    await handleSenryuMessage(context, retained, { detect: matchDetect });
    expect(retained.reply).not.toHaveBeenCalled();
  });

  it('クールダウン中は同一ユーザーの2件目に返信せず、ちょうど経過後に再び返信する', async () => {
    const context = createContext({ enabled: true, cooldownSeconds: 60 });
    const base = 1_700_000_000_000;
    const first = createMessage({ id: 'msg-cd-1' });
    await handleSenryuMessage(context, first, { detect: matchDetect, now: () => base });
    expect(first.reply).toHaveBeenCalledTimes(1);

    const second = createMessage({ id: 'msg-cd-2' });
    await handleSenryuMessage(context, second, {
      detect: matchDetect,
      now: () => base + 30_000,
    });
    expect(second.reply).not.toHaveBeenCalled();

    const third = createMessage({ id: 'msg-cd-3' });
    await handleSenryuMessage(context, third, {
      detect: matchDetect,
      now: () => base + 60_000,
    });
    expect(third.reply).toHaveBeenCalledTimes(1);
  });

  it('並行処理でもクールダウンは先に claim され、二重返信しない', async () => {
    const context = createContext({ enabled: true, cooldownSeconds: 60 });
    const base = 1_700_000_000_000;
    // 1件目の reply を保留し、その間に2件目を処理させる (実運用の並行実行の再現)
    let releaseReply: (() => void) | undefined;
    const first = createMessage({
      id: 'msg-race-1',
      reply: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            releaseReply = resolve;
          }),
      ),
    });
    const firstPromise = handleSenryuMessage(context, first, {
      detect: matchDetect,
      now: () => base,
    });
    // 1件目の reply が未完了 (await 中) の状態で2件目を処理する
    const second = createMessage({ id: 'msg-race-2' });
    await handleSenryuMessage(context, second, {
      detect: matchDetect,
      now: () => base + 1000,
    });
    expect(second.reply).not.toHaveBeenCalled();
    releaseReply?.();
    await firstPromise;
    expect(first.reply).toHaveBeenCalledTimes(1);
  });

  it('reply に失敗した場合でもクールダウンは消費される (claim 先行の仕様)', async () => {
    const context = createContext({ enabled: true, cooldownSeconds: 60 });
    const base = 1_700_000_000_000;
    const failing = createMessage({
      id: 'msg-fail-1',
      reply: vi.fn(async () => {
        throw new Error('discord error');
      }),
    });
    await handleSenryuMessage(context, failing, { detect: matchDetect, now: () => base });
    expect(failing.reply).toHaveBeenCalledTimes(1);
    // reply が失敗しても claim 済みのため、クールダウン内の2件目は返信しない
    const second = createMessage({ id: 'msg-fail-2' });
    await handleSenryuMessage(context, second, {
      detect: matchDetect,
      now: () => base + 1000,
    });
    expect(second.reply).not.toHaveBeenCalled();
  });

  it('クールダウンはユーザー単位で、別ユーザーには影響しない', async () => {
    const context = createContext({ enabled: true, cooldownSeconds: 60 });
    const base = 1_700_000_000_000;
    await handleSenryuMessage(context, createMessage({ id: 'msg-u1' }), {
      detect: matchDetect,
      now: () => base,
    });
    const other = createMessage({ id: 'msg-u2', author: { id: '444', bot: false } });
    await handleSenryuMessage(context, other, { detect: matchDetect, now: () => base + 1000 });
    expect(other.reply).toHaveBeenCalledTimes(1);
  });
});

interface TestInteraction {
  guildId: string | null;
  customId?: string;
  user: { id: string };
  memberPermissions?: { has(permission: bigint): boolean } | null;
  member?: { permissions?: { has(permission: bigint): boolean } | null } | null;
  message: { delete: ReturnType<typeof vi.fn> };
  isButton: () => boolean;
  reply: ReturnType<typeof vi.fn>;
}

function createInteraction(overrides: Partial<TestInteraction> = {}): TestInteraction {
  return {
    guildId: '111',
    customId: `${DELETE_BUTTON_CUSTOM_ID_PREFIX}333`,
    user: { id: '333' },
    memberPermissions: null,
    member: null,
    message: { delete: vi.fn(async () => undefined) },
    isButton: () => true,
    reply: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('handleSenryuComponent (削除ボタン)', () => {
  it('元投稿者は検出返信を削除できる', async () => {
    const interaction = createInteraction();
    await handleSenryuComponent(createContext(), interaction);
    expect(interaction.message.delete).toHaveBeenCalledTimes(1);
  });

  it('メッセージ管理権限保持者は他人の検出返信も削除できる', async () => {
    const interaction = createInteraction({
      user: { id: '999' },
      memberPermissions: { has: (permission: bigint) => permission === 8192n },
    });
    await handleSenryuComponent(createContext(), interaction);
    expect(interaction.message.delete).toHaveBeenCalledTimes(1);
  });

  it('第三者は削除できず ephemeral で理由が返る', async () => {
    const interaction = createInteraction({ user: { id: '999' } });
    await handleSenryuComponent(createContext(), interaction);
    expect(interaction.message.delete).not.toHaveBeenCalled();
    expect(interaction.reply).toHaveBeenCalledWith(
      expect.objectContaining({ flags: 64, allowedMentions: { parse: [] } }),
    );
  });

  it('Plugin が無効なときは削除せず無効である旨を返す', async () => {
    const interaction = createInteraction();
    await handleSenryuComponent(createContext({}), interaction);
    expect(interaction.message.delete).not.toHaveBeenCalled();
    expect(interaction.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining('無効') }),
    );
  });

  it('対象外の customId・ボタン以外・Guild 不一致では何もしない', async () => {
    const other = createInteraction({ customId: 'x-embed:delete:333' });
    await handleSenryuComponent(createContext(), other);
    expect(other.message.delete).not.toHaveBeenCalled();
    expect(other.reply).not.toHaveBeenCalled();

    const notButton = createInteraction({ isButton: () => false });
    await handleSenryuComponent(createContext(), notButton);
    expect(notButton.message.delete).not.toHaveBeenCalled();

    const otherGuild = createInteraction({ guildId: '999' });
    await handleSenryuComponent(createContext(), otherGuild);
    expect(otherGuild.message.delete).not.toHaveBeenCalled();
  });

  it('削除に失敗しても例外を投げず失敗を伝える', async () => {
    const context = createContext();
    const interaction = createInteraction({
      message: {
        delete: vi.fn(async () => {
          throw new Error('missing permissions');
        }),
      },
    });
    await expect(handleSenryuComponent(context, interaction)).resolves.toBeUndefined();
    expect(context.logger.warn).toHaveBeenCalled();
    expect(interaction.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining('失敗') }),
    );
  });
});

/** 投票ストアのインメモリ stub (トグル仕様は votes.test.ts で検証済み) */
function createMemoryVoteStore(): SenryuVoteStore & {
  recordDetection: ReturnType<typeof vi.fn>;
  toggleVote: ReturnType<typeof vi.fn>;
} {
  const votes = new Map<string, SenryuVoteKind>();
  const counts = (sourceMessageId: string) => {
    let like = 0;
    let meh = 0;
    for (const [key, vote] of votes) {
      if (!key.startsWith(`${sourceMessageId}:`)) continue;
      if (vote === 'like') like += 1;
      else meh += 1;
    }
    return { like, meh };
  };
  return {
    recordDetection: vi.fn(async () => undefined),
    toggleVote: vi.fn(
      async (input: { sourceMessageId: string; voterId: string; vote: SenryuVoteKind }) => {
        const key = `${input.sourceMessageId}:${input.voterId}`;
        const existing = votes.get(key);
        let userVote: SenryuVoteKind | null;
        if (existing === input.vote) {
          votes.delete(key);
          userVote = null;
        } else {
          votes.set(key, input.vote);
          userVote = input.vote;
        }
        return { counts: counts(input.sourceMessageId), userVote };
      },
    ),
  };
}

interface TestVoteInteraction {
  guildId: string | null;
  customId?: string;
  user: { id: string; bot?: boolean };
  message: { delete: ReturnType<typeof vi.fn> };
  isButton: () => boolean;
  reply: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
}

function createVoteInteraction(overrides: Partial<TestVoteInteraction> = {}): TestVoteInteraction {
  return {
    guildId: '111',
    customId: buildVoteButtonCustomId('like', '1001', '333'),
    user: { id: '999' },
    message: { delete: vi.fn(async () => undefined) },
    isButton: () => true,
    reply: vi.fn(async () => undefined),
    update: vi.fn(async () => undefined),
    ...overrides,
  };
}

function updatedLabels(interaction: TestVoteInteraction): string[] {
  const options = interaction.update.mock.calls[0]?.[0] as {
    components: Array<{ components: Array<{ label: string; custom_id: string }> }>;
  };
  return (options.components[0]?.components ?? []).map((button) => button.label);
}

describe('フィードバックボタンの customId (S5)', () => {
  it('生成と解析が往復する', () => {
    const customId = buildVoteButtonCustomId('meh', '1001', '333');
    expect(customId).toBe(`${VOTE_BUTTON_CUSTOM_ID_PREFIX}meh:1001:333`);
    expect(parseVoteButtonCustomId(customId)).toEqual({
      vote: 'meh',
      sourceMessageId: '1001',
      originalAuthorId: '333',
    });
  });

  it('不正な形式は null を返す', () => {
    expect(parseVoteButtonCustomId('senryu-detection:vote:bad:1001:333')).toBeNull();
    expect(parseVoteButtonCustomId('senryu-detection:vote:like:abc:333')).toBeNull();
    expect(parseVoteButtonCustomId('senryu-detection:vote:like:1001')).toBeNull();
    expect(parseVoteButtonCustomId('senryu-detection:delete:333')).toBeNull();
    expect(parseVoteButtonCustomId('senryu-detection:vote:like:1001:333:extra')).toBeNull();
  });

  it('票数ラベルは0票で数字なし、1票以上で「（N）」が付く', () => {
    expect(formatVoteButtonLabel('いいね', 0)).toBe('いいね');
    expect(formatVoteButtonLabel('いいね', 3)).toBe('いいね（3）');
  });
});

describe('検出返信のボタン行と検出記録 (S5)', () => {
  it('削除・いいね・微妙の3ボタンが並び、検出が記録される', async () => {
    const votes = createMemoryVoteStore();
    const message = createMessage({
      id: '1001',
      reply: vi.fn(async () => ({ id: '5001' })),
    });
    await handleSenryuMessage(createContext(), message, { detect: matchDetect, votes });
    const options = message.reply.mock.calls[0]?.[0] as {
      components: Array<{ components: Array<{ label: string; custom_id: string }> }>;
    };
    const buttons = options.components[0]?.components ?? [];
    expect(buttons.map((button) => button.label)).toEqual(['削除', 'いいね', '微妙']);
    expect(buttons[0]?.custom_id).toBe(`${DELETE_BUTTON_CUSTOM_ID_PREFIX}333`);
    expect(buttons[1]?.custom_id).toBe(buildVoteButtonCustomId('like', '1001', '333'));
    expect(buttons[2]?.custom_id).toBe(buildVoteButtonCustomId('meh', '1001', '333'));
    expect(votes.recordDetection).toHaveBeenCalledWith(
      expect.objectContaining({
        guildId: '111',
        channelId: '222',
        sourceMessageId: '1001',
        replyMessageId: '5001',
        sourceAuthorId: '333',
        sourceText: '古池や蛙飛び込む水の音',
        verseKind: 'five-seven-five',
      }),
    );
  });

  it('検出の記録に失敗しても返信は成立し warn に留まる (fail-soft)', async () => {
    const context = createContext();
    const votes = createMemoryVoteStore();
    votes.recordDetection.mockRejectedValue(new Error('db down'));
    const message = createMessage({ id: '1002' });
    await expect(
      handleSenryuMessage(context, message, { detect: matchDetect, votes }),
    ).resolves.toBeUndefined();
    expect(message.reply).toHaveBeenCalledTimes(1);
    expect(context.logger.warn).toHaveBeenCalled();
  });
});

describe('handleSenryuComponent (フィードバック投票、S5)', () => {
  it('第三者でも投票でき、票数ラベルが更新される', async () => {
    const votes = createMemoryVoteStore();
    const interaction = createVoteInteraction();
    await handleSenryuComponent(createContext(), interaction, { votes });
    expect(votes.toggleVote).toHaveBeenCalledWith(
      expect.objectContaining({
        guildId: '111',
        sourceMessageId: '1001',
        voterId: '999',
        vote: 'like',
      }),
    );
    expect(interaction.update).toHaveBeenCalledTimes(1);
    expect(updatedLabels(interaction)).toEqual(['削除', 'いいね（1）', '微妙']);
    // 更新後の行でも削除ボタンの customId (元投稿者) が保持される
    const options = interaction.update.mock.calls[0]?.[0] as {
      components: Array<{ components: Array<{ custom_id: string }> }>;
    };
    expect(options.components[0]?.components[0]?.custom_id).toBe(
      `${DELETE_BUTTON_CUSTOM_ID_PREFIX}333`,
    );
    expect(interaction.message.delete).not.toHaveBeenCalled();
  });

  it('別種別への変更と再押下での取り消しがラベルへ反映される', async () => {
    const votes = createMemoryVoteStore();
    const context = createContext();
    const like = createVoteInteraction();
    await handleSenryuComponent(context, like, { votes });
    expect(updatedLabels(like)).toEqual(['削除', 'いいね（1）', '微妙']);

    const change = createVoteInteraction({
      customId: buildVoteButtonCustomId('meh', '1001', '333'),
    });
    await handleSenryuComponent(context, change, { votes });
    expect(updatedLabels(change)).toEqual(['削除', 'いいね', '微妙（1）']);

    const cancel = createVoteInteraction({
      customId: buildVoteButtonCustomId('meh', '1001', '333'),
    });
    await handleSenryuComponent(context, cancel, { votes });
    expect(updatedLabels(cancel)).toEqual(['削除', 'いいね', '微妙']);
  });

  it('Plugin が無効なときは投票せず無効である旨を返す', async () => {
    const votes = createMemoryVoteStore();
    const interaction = createVoteInteraction();
    await handleSenryuComponent(createContext({}), interaction, { votes });
    expect(votes.toggleVote).not.toHaveBeenCalled();
    expect(interaction.update).not.toHaveBeenCalled();
    expect(interaction.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining('無効') }),
    );
  });

  it('投票ストアが無い環境 (prisma 未提供) では保存失敗を伝える', async () => {
    const context = createContext();
    const interaction = createVoteInteraction();
    await handleSenryuComponent(context, interaction);
    expect(interaction.update).not.toHaveBeenCalled();
    expect(interaction.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining('投票の保存に失敗') }),
    );
    expect(context.logger.warn).toHaveBeenCalled();
  });

  it('Bot ユーザーの投票は無視する', async () => {
    const votes = createMemoryVoteStore();
    const interaction = createVoteInteraction({ user: { id: '999', bot: true } });
    await handleSenryuComponent(createContext(), interaction, { votes });
    expect(votes.toggleVote).not.toHaveBeenCalled();
    expect(interaction.update).not.toHaveBeenCalled();
    expect(interaction.reply).not.toHaveBeenCalled();
  });

  it('表示更新に失敗しても投票は記録され、受け付けた旨が返る', async () => {
    const context = createContext();
    const votes = createMemoryVoteStore();
    const interaction = createVoteInteraction({
      update: vi.fn(async () => {
        throw new Error('unknown message');
      }),
    });
    await expect(handleSenryuComponent(context, interaction, { votes })).resolves.toBeUndefined();
    expect(votes.toggleVote).toHaveBeenCalledTimes(1);
    expect(context.logger.warn).toHaveBeenCalled();
    expect(interaction.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining('投票を受け付けました') }),
    );
  });
});

/**
 * S7a (#1284) 用の Prisma fake。senryu_detections /
 * senryu_detection_votes / senryu_detection_events の3 delegate を
 * インメモリで再現し、context.prisma 経由の実配線 (ストア＋記録器の
 * 組み立て) を通して検証する。
 */
interface FakeEventRow {
  guildId: string;
  sourceMessageId: string;
  eventType: string;
  actorId: string | null;
  vote: string | null;
  previousVote: string | null;
  deletionKey?: string | null;
}

function createFakePrisma() {
  const detections = new Map<string, Record<string, unknown>>();
  const votes = new Map<
    string,
    {
      id: string;
      guildId: string;
      sourceMessageId: string;
      voterId: string;
      vote: string;
      createdAt: Date;
      updatedAt: Date;
    }
  >();
  const events: FakeEventRow[] = [];
  let sequence = 0;

  const client = {
    senryuDetection: {
      async upsert(args: Record<string, unknown>) {
        const where = args.where as {
          guildId_sourceMessageId: { guildId: string; sourceMessageId: string };
        };
        const key = `${where.guildId_sourceMessageId.guildId}:${where.guildId_sourceMessageId.sourceMessageId}`;
        const existing = detections.get(key);
        if (existing) {
          const update = args.update as { replyMessageId?: string };
          if (update.replyMessageId !== undefined) existing.replyMessageId = update.replyMessageId;
          return existing;
        }
        const row: Record<string, unknown> = {
          id: `det-${(sequence += 1)}`,
          ...(args.create as Record<string, unknown>),
        };
        detections.set(key, row);
        return row;
      },
      async findFirst(args: Record<string, unknown>) {
        const where = args.where as { guildId: string; replyMessageId: string };
        return (
          [...detections.values()].find(
            (detection) =>
              detection.guildId === where.guildId &&
              detection.replyMessageId === where.replyMessageId,
          ) ?? null
        );
      },
    },
    senryuDetectionVote: {
      async findUnique(args: Record<string, unknown>) {
        const where = args.where as {
          guildId_sourceMessageId_voterId?: {
            guildId: string;
            sourceMessageId: string;
            voterId: string;
          };
          id?: string;
        };
        // Prisma と同じく読み取り時点のスナップショット (コピー) を返す
        if (where.guildId_sourceMessageId_voterId) {
          const { guildId, sourceMessageId, voterId } = where.guildId_sourceMessageId_voterId;
          const found = [...votes.values()].find(
            (vote) =>
              vote.guildId === guildId &&
              vote.sourceMessageId === sourceMessageId &&
              vote.voterId === voterId,
          );
          return found ? { ...found } : null;
        }
        const byId = votes.get(where.id ?? '');
        return byId ? { ...byId } : null;
      },
      async create(args: Record<string, unknown>) {
        const data = args.data as {
          guildId: string;
          sourceMessageId: string;
          voterId: string;
          vote: string;
        };
        const duplicated = [...votes.values()].some(
          (vote) =>
            vote.guildId === data.guildId &&
            vote.sourceMessageId === data.sourceMessageId &&
            vote.voterId === data.voterId,
        );
        if (duplicated) {
          throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
        }
        const row = {
          ...data,
          id: `vote-${(sequence += 1)}`,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        votes.set(row.id, row);
        return row;
      },
      async updateMany(args: Record<string, unknown>) {
        // 条件付き更新: id と変更前の vote が両方一致したときだけ更新
        const where = args.where as { id: string; vote: string };
        const row = votes.get(where.id);
        if (!row || row.vote !== where.vote) return { count: 0 };
        Object.assign(row, args.data as { vote: string });
        return { count: 1 };
      },
      async deleteMany(args: Record<string, unknown>) {
        // 条件付き削除: id と変更前の vote が両方一致したときだけ削除
        const where = args.where as { id: string; vote: string };
        const row = votes.get(where.id);
        if (!row || row.vote !== where.vote) return { count: 0 };
        votes.delete(where.id);
        return { count: 1 };
      },
      async count(args: Record<string, unknown>) {
        const where = args.where as { guildId: string; sourceMessageId: string; vote: string };
        return [...votes.values()].filter(
          (vote) =>
            vote.guildId === where.guildId &&
            vote.sourceMessageId === where.sourceMessageId &&
            vote.vote === where.vote,
        ).length;
      },
    },
    senryuDetectionEvent: {
      async create(args: Record<string, unknown>) {
        const row = { ...(args.data as FakeEventRow) };
        // (guild_id, source_message_id, deletion_key) の一意制約を再現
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
      async findFirst(args: Record<string, unknown>) {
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
  return { client, detections, votes, events };
}

function createPrismaContext(fake: ReturnType<typeof createFakePrisma>): Context {
  return { ...createContext(), prisma: fake.client } as unknown as Context;
}

function createDeleteInteractionWithReplyId(
  overrides: {
    user?: { id: string };
    messageDelete?: ReturnType<typeof vi.fn>;
  } = {},
) {
  return {
    guildId: '111',
    customId: `${DELETE_BUTTON_CUSTOM_ID_PREFIX}333`,
    user: overrides.user ?? { id: '333' },
    memberPermissions: null,
    member: null,
    message: { id: '5001', delete: overrides.messageDelete ?? vi.fn(async () => undefined) },
    isButton: () => true,
    reply: vi.fn(async () => undefined),
    update: vi.fn(async () => undefined),
  };
}

/** 検出→返信 (ID 5001) →検出記録までを通す */
async function recordDetectionThroughFlow(
  context: Context,
  fake: ReturnType<typeof createFakePrisma>,
): Promise<void> {
  const message = createMessage({
    id: '1001',
    reply: vi.fn(async () => ({ id: '5001' })),
  });
  await handleSenryuMessage(context, message, { detect: matchDetect });
  expect(fake.detections.size).toBe(1);
}

describe('イベント記録 (S7a、#1284)', () => {
  it('manifest が messageDelete を購読する', () => {
    expect(senryuDetectionManifest.events).toContain('messageDelete');
  });

  it('投票の作成・変更・取り消しがイベント台帳に残る', async () => {
    const fake = createFakePrisma();
    const context = createPrismaContext(fake);

    const like = createVoteInteraction();
    await handleSenryuComponent(context, like);
    const change = createVoteInteraction({
      customId: buildVoteButtonCustomId('meh', '1001', '333'),
    });
    await handleSenryuComponent(context, change);
    const cancel = createVoteInteraction({
      customId: buildVoteButtonCustomId('meh', '1001', '333'),
    });
    await handleSenryuComponent(context, cancel);

    expect(fake.events).toEqual([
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
    // 現在票の正 (votes テーブル) と矛盾しない: 取り消し後は0票
    expect(fake.votes.size).toBe(0);
  });

  it('削除ボタンの成功後に reply_deleted_button (actor つき) が残る', async () => {
    const fake = createFakePrisma();
    const context = createPrismaContext(fake);
    await recordDetectionThroughFlow(context, fake);

    const interaction = createDeleteInteractionWithReplyId();
    await handleSenryuComponent(context, interaction);
    expect(interaction.message.delete).toHaveBeenCalledTimes(1);
    expect(fake.events).toEqual([
      {
        guildId: '111',
        sourceMessageId: '1001',
        eventType: 'reply_deleted_button',
        actorId: '333',
        vote: null,
        previousVote: null,
        deletionKey: 'deleted',
      },
    ]);
  });

  it('ボタン削除の後に messageDelete が来ても削除イベントは二重に残らない', async () => {
    const fake = createFakePrisma();
    const context = createPrismaContext(fake);
    await recordDetectionThroughFlow(context, fake);

    await handleSenryuComponent(context, createDeleteInteractionWithReplyId());
    await handleSenryuMessageDelete(context, { id: '5001', guildId: '111' });

    const deletions = fake.events.filter((event) => event.eventType.startsWith('reply_deleted'));
    expect(deletions).toHaveLength(1);
    expect(deletions[0]?.eventType).toBe('reply_deleted_button');
  });

  it('返信が手で消された場合は reply_deleted_observed (actor は null) が残る', async () => {
    const fake = createFakePrisma();
    const context = createPrismaContext(fake);
    await recordDetectionThroughFlow(context, fake);

    await handleSenryuMessageDelete(context, { id: '5001', guildId: '111' });
    expect(fake.events).toEqual([
      {
        guildId: '111',
        sourceMessageId: '1001',
        eventType: 'reply_deleted_observed',
        actorId: null,
        vote: null,
        previousVote: null,
        deletionKey: 'deleted',
      },
    ]);
  });

  it('messageDelete: 対象外のメッセージ・Guild 不一致・無効設定では何も記録しない', async () => {
    const fake = createFakePrisma();
    const context = createPrismaContext(fake);
    await recordDetectionThroughFlow(context, fake);

    // 検出返信ではないメッセージの削除
    await handleSenryuMessageDelete(context, { id: '9999', guildId: '111' });
    // Guild が違う
    await handleSenryuMessageDelete(context, { id: '5001', guildId: '999' });
    // 元メッセージ (source) 自体の削除は対象外
    await handleSenryuMessageDelete(context, { id: '1001', guildId: '111' });
    // Plugin が無効な Guild では記録しない
    const disabled = { ...createContext({}), prisma: fake.client } as unknown as Context;
    await handleSenryuMessageDelete(disabled, { id: '5001', guildId: '111' });

    expect(fake.events).toHaveLength(0);
  });

  it('イベント記録が失敗しても投票と削除は成功する (fail-soft)', async () => {
    const fake = createFakePrisma();
    fake.client.senryuDetectionEvent.create = vi.fn(async () => {
      throw new Error('events table missing');
    });
    const context = createPrismaContext(fake);
    await recordDetectionThroughFlow(context, fake);

    const vote = createVoteInteraction();
    await expect(handleSenryuComponent(context, vote)).resolves.toBeUndefined();
    expect(vote.update).toHaveBeenCalledTimes(1);
    expect(fake.votes.size).toBe(1);

    const deletion = createDeleteInteractionWithReplyId();
    await expect(handleSenryuComponent(context, deletion)).resolves.toBeUndefined();
    expect(deletion.message.delete).toHaveBeenCalledTimes(1);
    expect(context.logger.warn).toHaveBeenCalled();
  });

  it('投票イベントの記録がハングしても投票の表示更新は完了する (応答パス分離)', async () => {
    const fake = createFakePrisma();
    // 記録が永遠に終わらない状態を再現する
    fake.client.senryuDetectionEvent.create = vi.fn(() => new Promise<never>(() => {}));
    const context = createPrismaContext(fake);

    const vote = createVoteInteraction();
    await expect(handleSenryuComponent(context, vote)).resolves.toBeUndefined();
    expect(fake.votes.size).toBe(1);
    expect(vote.update).toHaveBeenCalledTimes(1);
  });

  it('保存前に返信が手で消されても、保存完了時に削除イベントが残る (取りこぼし対策)', async () => {
    const fake = createFakePrisma();
    const context = createPrismaContext(fake);

    // 検出レコードの保存 (upsert) をゲートし、返信送信〜保存の間に
    // messageDelete が割り込む状況を再現する
    let releaseUpsert: () => void = () => {};
    const upsertGate = new Promise<void>((resolve) => {
      releaseUpsert = resolve;
    });
    const originalUpsert = fake.client.senryuDetection.upsert;
    fake.client.senryuDetection.upsert = async (args: Record<string, unknown>) => {
      await upsertGate;
      return originalUpsert(args);
    };

    const message = createMessage({
      id: '1001',
      reply: vi.fn(async () => ({ id: '5001' })),
    });
    const flow = handleSenryuMessage(context, message, { detect: matchDetect });
    // 返信が送信され、保存がゲートで止まっている状態まで進める
    await vi.waitFor(() => {
      expect(message.reply).toHaveBeenCalledTimes(1);
    });
    // この間に返信が手で消される (検出レコードはまだ無い)
    await handleSenryuMessageDelete(context, { id: '5001', guildId: '111' });
    expect(fake.events).toHaveLength(0);

    releaseUpsert();
    await flow;
    // 保存の完了時に保留が消費され、観測削除として残る
    expect(fake.events).toEqual([
      {
        guildId: '111',
        sourceMessageId: '1001',
        eventType: 'reply_deleted_observed',
        actorId: null,
        vote: null,
        previousVote: null,
        deletionKey: 'deleted',
      },
    ]);
  });

  it('保存前に削除ボタンで消されても、保存完了時にボタン削除として残る', async () => {
    const fake = createFakePrisma();
    const context = createPrismaContext(fake);

    // 検出レコードが無い状態で削除ボタンが押される (保存前)
    const interaction = createDeleteInteractionWithReplyId();
    await handleSenryuComponent(context, interaction);
    expect(interaction.message.delete).toHaveBeenCalledTimes(1);
    expect(fake.events).toHaveLength(0);

    // その後に検出レコードが保存されると、保留が消費される
    await recordDetectionThroughFlow(context, fake);
    expect(fake.events).toEqual([
      {
        guildId: '111',
        sourceMessageId: '1001',
        eventType: 'reply_deleted_button',
        actorId: '333',
        vote: null,
        previousVote: null,
        deletionKey: 'deleted',
      },
    ]);
  });
});

describe('ランキングスケジューラのコンテキスト差し替え', () => {
  function createFakeRankingStore(): SenryuRankingStore {
    return {
      generateDraft: vi.fn(async () => ({
        snapshot: { payload: { hasCandidates: false } },
        created: false,
      })),
      publish: vi.fn(async () => ({
        snapshot: { payload: { hasCandidates: false } },
        published: false,
      })),
      findPublished: vi.fn(async () => null),
      findSnapshot: vi.fn(async () => null),
    } as unknown as SenryuRankingStore;
  }

  it('provideEvents で差し替わった最新 config を tick が参照する (TTL 回復相当)', async () => {
    vi.useFakeTimers();
    try {
      const store = createFakeRankingStore();
      // 2026-12-15 09:00 JST。tick は前月分の確定確認で publish を呼ぶ
      const now = () => Date.parse('2026-12-15T00:00:00.000Z');
      const disabled = createContext({ enabled: false });
      expect(startSenryuRankingScheduler(disabled, { rankingStore: store, now })).toBe(true);

      // 起動直後と1周期分の tick は enabled=false のため何もしない
      await vi.advanceTimersByTimeAsync(SENRYU_RANKING_TICK_INTERVAL_MS);
      expect(store.publish).not.toHaveBeenCalled();
      expect(store.generateDraft).not.toHaveBeenCalled();

      // TTL 回復: loader は onEnable を再実行せず、最新 config の
      // コンテキストで provideEvents だけを呼び直す
      const enabled = createContext({ enabled: true });
      senryuDetectionPlugin.provideEvents?.(enabled);

      // 次の tick は差し替わった config (enabled=true) で実行される
      await vi.advanceTimersByTimeAsync(SENRYU_RANKING_TICK_INTERVAL_MS);
      expect(store.publish).toHaveBeenCalled();
    } finally {
      resetSenryuDetectionState();
      vi.useRealTimers();
    }
  });

  it('スケジューラ未起動の Guild では provideEvents は何もしない', () => {
    const context = createContext({ enabled: true });
    expect(() => senryuDetectionPlugin.provideEvents?.(context)).not.toThrow();
    expect(senryuDetectionPlugin.provideEvents?.(context)).toHaveLength(3);
  });
});

describe('季語・除外語の DB 読み替え (S7a2、#1286)', () => {
  function createFakeRuleStore(
    words: SeasonWordEntry[],
    exclusionWords: string[] = [],
  ): { store: SenryuRuleStore; setSnapshot: (snapshot: SenryuRuleSnapshot) => void } {
    let snapshot: SenryuRuleSnapshot = {
      seasonWordDetector: new ListSeasonWordDetector(words),
      exclusionWords: new Set(exclusionWords),
    };
    return {
      store: {
        getSnapshot: () => snapshot,
        load: async () => {},
        refreshIfStale: () => {},
      },
      setSnapshot: (next) => {
        snapshot = next;
      },
    };
  }

  it('DB 由来の季語を含む文は「俳句っぽい」になる (Admin 追加季語の反映)', async () => {
    const { store } = createFakeRuleStore([{ word: '雪', season: 'winter' }]);
    const message = createMessage({ content: '雪が降る夜は静かに眠りたい' });
    await handleSenryuMessage(createContext(), message, { rules: store });
    expect(message.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining('俳句っぽいのを検出しました！') }),
    );
  }, 30_000);

  it('季語を削除すると同じ文が「川柳っぽい」に戻る', async () => {
    const { store, setSnapshot } = createFakeRuleStore([{ word: '雪', season: 'winter' }]);
    const first = createMessage({ content: '雪が降る夜は静かに眠りたい' });
    await handleSenryuMessage(createContext(), first, { rules: store });
    expect(first.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining('俳句っぽいのを検出しました！') }),
    );

    setSnapshot({
      seasonWordDetector: new ListSeasonWordDetector([]),
      exclusionWords: new Set(),
    });
    // 同一ユーザーはクールダウン (既定60秒) で弾かれるため別ユーザーで送る
    const second = createMessage({
      id: 'msg-2',
      content: '雪が降る夜は静かに眠りたい',
      author: { id: '334', bot: false },
    });
    await handleSenryuMessage(createContext(), second, { rules: store });
    expect(second.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining('川柳っぽいのを検出しました！') }),
    );
  }, 30_000);

  it('除外語を含む文は返信しない', async () => {
    const { store } = createFakeRuleStore([{ word: '蛙', season: 'spring' }], ['蛙']);
    const message = createMessage({ content: '古池や蛙飛び込む水の音' });
    await handleSenryuMessage(createContext(), message, { rules: store });
    expect(message.reply).not.toHaveBeenCalled();
  }, 30_000);

  it('ルールストアが無い環境では内蔵リストで検出を続ける (fail-soft)', async () => {
    // context.prisma が undefined のためモジュール内ストアは作られない。
    // 内蔵リストの蛙が季語として効き、「俳句っぽい」になる。
    const message = createMessage({ content: '古池や蛙飛び込む水の音' });
    await handleSenryuMessage(createContext(), message, {});
    expect(message.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining('俳句っぽいのを検出しました！') }),
    );
  }, 30_000);

  it('onEnable で季語・除外語の初回ロードを kick する', async () => {
    const seasonFindMany = vi.fn(async () => [{ word: '雪', season: 'winter', enabled: true }]);
    const exclusionFindMany = vi.fn(async () => [{ word: 'ガチャ' }]);
    const context = createContext();
    (context as unknown as { prisma: unknown }).prisma = {
      senryuSeasonWord: { findMany: seasonFindMany },
      senryuExclusionWord: { findMany: exclusionFindMany },
    };
    await senryuDetectionPlugin.onEnable?.(context);
    await vi.waitFor(() => expect(seasonFindMany).toHaveBeenCalled());
    expect(exclusionFindMany).toHaveBeenCalled();
  });

  it('provideEvents で TTL 満了時の再読込を kick する', async () => {
    vi.useFakeTimers();
    try {
      const seasonFindMany = vi.fn(async () => [{ word: '雪', season: 'winter', enabled: true }]);
      const exclusionFindMany = vi.fn(async () => []);
      const context = createContext();
      (context as unknown as { prisma: unknown }).prisma = {
        senryuSeasonWord: { findMany: seasonFindMany },
        senryuExclusionWord: { findMany: exclusionFindMany },
      };
      await senryuDetectionPlugin.onEnable?.(context);
      await vi.advanceTimersByTimeAsync(0);
      expect(seasonFindMany).toHaveBeenCalledTimes(1);

      // TTL 内の provideEvents では再読込しない
      senryuDetectionPlugin.provideEvents?.(context);
      await vi.advanceTimersByTimeAsync(0);
      expect(seasonFindMany).toHaveBeenCalledTimes(1);

      // TTL 満了後の provideEvents で再読込する
      await vi.advanceTimersByTimeAsync(SENRYU_RULES_TTL_MS);
      senryuDetectionPlugin.provideEvents?.(context);
      await vi.advanceTimersByTimeAsync(0);
      expect(seasonFindMany).toHaveBeenCalledTimes(2);
    } finally {
      resetSenryuDetectionState();
      vi.useRealTimers();
    }
  });

  it('onEnable の再実行が TTL 内の失敗後の再読込を抑える', async () => {
    // S7a2 修正 (CodeRabbit 指摘): 無条件の load() では、1 Guild 目の
    // ロード失敗後に TTL 内で別 Guild が有効化されると再度読み込み＋
    // 警告が発生し、「再試行は次回 TTL 満了時まで行わない」と食い違う。
    // refreshIfStale() 経由にすることで、初回ロードは維持しつつ TTL
    // 内の再実行では再読込しない。
    vi.useFakeTimers();
    try {
      const seasonFindMany = vi.fn(async () => {
        throw new Error('connection failed');
      });
      const exclusionFindMany = vi.fn(async () => {
        throw new Error('connection failed');
      });
      const prisma = {
        senryuSeasonWord: { findMany: seasonFindMany },
        senryuExclusionWord: { findMany: exclusionFindMany },
      };
      const context = createContext();
      (context as unknown as { prisma: unknown }).prisma = prisma;
      await senryuDetectionPlugin.onEnable?.(context);
      await vi.advanceTimersByTimeAsync(0);
      expect(seasonFindMany).toHaveBeenCalledTimes(1);

      // 別 Guild の onEnable (TTL 内) では再読込しない
      const other = createContext();
      (other as unknown as { guildId: string }).guildId = '222';
      (other as unknown as { prisma: unknown }).prisma = prisma;
      await senryuDetectionPlugin.onEnable?.(other);
      await vi.advanceTimersByTimeAsync(0);
      expect(seasonFindMany).toHaveBeenCalledTimes(1);

      // TTL 満了後の onEnable では再読込する
      await vi.advanceTimersByTimeAsync(SENRYU_RULES_TTL_MS);
      await senryuDetectionPlugin.onEnable?.(other);
      await vi.advanceTimersByTimeAsync(0);
      expect(seasonFindMany).toHaveBeenCalledTimes(2);
    } finally {
      resetSenryuDetectionState();
      vi.useRealTimers();
    }
  });
});
