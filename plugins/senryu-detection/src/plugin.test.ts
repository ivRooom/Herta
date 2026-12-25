import type { PluginRuntimeContext } from '@herta/plugin-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SenryuDetectionConfig } from './config.js';
import { detectVerse, type DetectionResult, type VerseDetection } from './detect.js';
import { senryuDetectionManifest } from './manifest.js';
import {
  DELETE_BUTTON_CUSTOM_ID_PREFIX,
  MAX_PROCESSED_MESSAGE_IDS,
  buildDetectionContent,
  handleSenryuComponent,
  handleSenryuMessage,
  resetSenryuDetectionState,
  type SenryuDetectionDependencies,
} from './plugin.js';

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
