import { PermissionFlagsBits, type Client } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { dailyBonusCardTextModel } from '../plugins/daily-bonus-card.js';
import {
  buildDailyBonusTestContent,
  buildDailyBonusTestResult,
  DAILY_BONUS_TEST_ATTACHMENT_NAME,
  DAILY_BONUS_TEST_PREFIX,
  parseDailyBonusTestSendInput,
  sendDailyBonusTestMessage,
  toDailyBonusTestCandidate,
} from './daily-bonus-test-send.js';

const GUILD_ID = '111111111111111111';
const CHANNEL_ID = '333333333333333333';

const DESIGN = { designId: 'cyrene-petal', theme: 'cyrene' as const };

describe('daily bonus test-send: synthetic receipt (#1273)', () => {
  it('合成 receipt の内訳は 80+30+10=120 / 保有 12,480 でカードの文言モデルと一致する', () => {
    const result = buildDailyBonusTestResult(new Date('2026-12-26T00:00:00.000Z'));
    expect(result.receipt.claimDateJst).toBe('2026-12-26');
    expect(result.receipt.rollPoints).toBe(80);
    expect(result.receipt.rewardPoints).toBe(120);
    const model = dailyBonusCardTextModel(result);
    expect(model.totalText).toBe('+120 pt');
    expect(model.balanceText).toBe('保有ポイント 12,480 pt');
    expect(model.baseRow.value).toBe('+80 pt');
    expect(model.streakRow.value).toBe('+30 pt');
    expect(model.rankRow.value).toBe('+10 pt');
    expect(result.alreadyClaimed).toBe(false);
  });

  it('投稿本文には【テスト送信】と合成データである旨が必ず入る', () => {
    const content = buildDailyBonusTestContent();
    expect(content.startsWith(DAILY_BONUS_TEST_PREFIX)).toBe(true);
    expect(content).toContain('合成データ');
    expect(content).toContain('実際のポイントは付与されていません');
  });
});

describe('daily bonus test-send: input parse (#1273)', () => {
  it('正常な入力を受け付ける', () => {
    const parsed = parseDailyBonusTestSendInput({
      channelId: CHANNEL_ID,
      design: { ...DESIGN, characterMediaId: 'media_1', focalX: 0.5 },
      requestId: 'req-123',
    });
    expect(parsed?.channelId).toBe(CHANNEL_ID);
    expect(parsed?.design.designId).toBe('cyrene-petal');
    expect(parsed?.design.characterMediaId).toBe('media_1');
    expect(parsed?.requestId).toBe('req-123');
  });

  it('不正な入力を弾く', () => {
    expect(parseDailyBonusTestSendInput(null)).toBeNull();
    expect(parseDailyBonusTestSendInput({ channelId: 'x', design: DESIGN })).toBeNull();
    expect(
      parseDailyBonusTestSendInput({
        channelId: CHANNEL_ID,
        design: { designId: 'a', theme: 'x' },
      }),
    ).toBeNull();
    expect(
      parseDailyBonusTestSendInput({
        channelId: CHANNEL_ID,
        design: { ...DESIGN, characterByteSize: 11 * 1024 * 1024 },
      }),
    ).toBeNull();
    expect(
      parseDailyBonusTestSendInput({ channelId: CHANNEL_ID, design: DESIGN, requestId: 'bad id!' }),
    ).toBeNull();
  });

  it('候補への写像で designId と theme が一致する', () => {
    const candidate = toDailyBonusTestCandidate(DESIGN);
    expect(candidate.id).toBe('cyrene-petal');
    expect(candidate.designId).toBe('cyrene-petal');
    expect(candidate.theme).toBe('cyrene');
    expect(candidate.enabled).toBe(true);
  });
});

interface FakeChannelOptions {
  sendable?: boolean;
  send?: (payload: Record<string, unknown>) => Promise<{ id: string }>;
}

function fakeClient(channelOptions: FakeChannelOptions = {}): {
  client: Client;
  send: ReturnType<typeof vi.fn>;
} {
  const send = vi.fn(channelOptions.send ?? (async () => ({ id: '999999999999999999' })));
  const sendable = channelOptions.sendable ?? true;
  const permissions = {
    has: (required: unknown) => {
      const bits = Array.isArray(required) ? required : [required];
      if (!sendable && bits.includes(PermissionFlagsBits.SendMessages)) return false;
      return true;
    },
  };
  const channel = {
    id: CHANNEL_ID,
    isTextBased: () => true,
    permissionsFor: () => permissions,
    send,
  };
  const guild = {
    id: GUILD_ID,
    name: 'テストサーバー',
    memberCount: 42,
    members: {
      me: { id: '222222222222222222' },
      fetchMe: async () => ({ id: '222222222222222222' }),
    },
    channels: {
      fetch: async (id: string) => (id === CHANNEL_ID ? channel : null),
    },
  };
  const client = {
    guilds: { cache: { get: (id: string) => (id === GUILD_ID ? guild : undefined) } },
  };
  return { client: client as unknown as Client, send };
}

const renderStub = async () => Buffer.from('png-bytes');

describe('daily bonus test-send: send (#1273)', () => {
  it('合成カードを添付して投稿し、本文はテスト明示になる', async () => {
    const { client, send } = fakeClient();
    const result = await sendDailyBonusTestMessage(
      client,
      GUILD_ID,
      { channelId: CHANNEL_ID, design: DESIGN },
      { renderCard: renderStub },
    );
    expect(result).toEqual({
      status: 'sent',
      messageId: '999999999999999999',
      channelId: CHANNEL_ID,
      characterAttached: false,
    });
    expect(send).toHaveBeenCalledTimes(1);
    const payload = send.mock.calls[0]![0] as {
      content: string;
      files: { name: string }[];
      allowedMentions: { parse: string[] };
    };
    expect(payload.content.startsWith(DAILY_BONUS_TEST_PREFIX)).toBe(true);
    expect(payload.files[0]!.name).toBe(DAILY_BONUS_TEST_ATTACHMENT_NAME);
    expect(payload.allowedMentions.parse).toEqual([]);
  });

  it('キャラ素材が取得できれば合成し、取得できなければキャラなしで送る', async () => {
    const withChar = fakeClient();
    const attached = await sendDailyBonusTestMessage(
      withChar.client,
      GUILD_ID,
      {
        channelId: CHANNEL_ID,
        design: { ...DESIGN, characterMediaId: 'media_1' },
      },
      {
        renderCard: renderStub,
        fetchCharacterImage: async () => Buffer.from('char'),
      },
    );
    expect(attached.status).toBe('sent');
    if (attached.status === 'sent') expect(attached.characterAttached).toBe(true);

    const withoutChar = fakeClient();
    const detached = await sendDailyBonusTestMessage(
      withoutChar.client,
      GUILD_ID,
      {
        channelId: CHANNEL_ID,
        design: { ...DESIGN, characterMediaId: 'media_1' },
        requestId: 'req-no-char',
      },
      { renderCard: renderStub, fetchCharacterImage: async () => null },
    );
    expect(detached.status).toBe('sent');
    if (detached.status === 'sent') expect(detached.characterAttached).toBe(false);
  });

  it('投稿権限が無いチャンネルは channel_not_sendable', async () => {
    const { client, send } = fakeClient({ sendable: false });
    const result = await sendDailyBonusTestMessage(
      client,
      GUILD_ID,
      { channelId: CHANNEL_ID, design: DESIGN },
      { renderCard: renderStub },
    );
    expect(result).toEqual({ status: 'channel_not_sendable' });
    expect(send).not.toHaveBeenCalled();
  });

  it('同じ requestId のリトライは再投稿せず保持した結果を返す', async () => {
    const { client, send } = fakeClient();
    const input = { channelId: CHANNEL_ID, design: DESIGN, requestId: 'req-replay-1' };
    const first = await sendDailyBonusTestMessage(client, GUILD_ID, input, {
      renderCard: renderStub,
    });
    const second = await sendDailyBonusTestMessage(client, GUILD_ID, input, {
      renderCard: renderStub,
    });
    expect(second).toEqual(first);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('同じ requestId で別チャンネルを指定すると channel_conflict', async () => {
    const { client } = fakeClient();
    await sendDailyBonusTestMessage(
      client,
      GUILD_ID,
      { channelId: CHANNEL_ID, design: DESIGN, requestId: 'req-conflict-1' },
      { renderCard: renderStub },
    );
    const conflict = await sendDailyBonusTestMessage(
      client,
      GUILD_ID,
      { channelId: '444444444444444444', design: DESIGN, requestId: 'req-conflict-1' },
      { renderCard: renderStub },
    );
    expect(conflict).toEqual({ status: 'channel_conflict' });
  });

  it('期限切れは投稿しない', async () => {
    const { client, send } = fakeClient();
    const result = await sendDailyBonusTestMessage(
      client,
      GUILD_ID,
      { channelId: CHANNEL_ID, design: DESIGN, deadlineAt: Date.now() - 1 },
      { renderCard: renderStub },
    );
    expect(result).toEqual({ status: 'deadline_exceeded' });
    expect(send).not.toHaveBeenCalled();
  });
});
