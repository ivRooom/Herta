import { describe, expect, it } from 'vitest';
import { ChannelType, PermissionFlagsBits, type EmbedBuilder } from 'discord.js';
import type { Logger } from 'pino';
import {
  buildValorantTrollResultEmbed,
  createValorantPortalTrollOperations,
  VALORANT_TROLL_POST_IDEMPOTENCY_TTL_MS,
  VALORANT_TROLL_RARITY_COLORS,
  VALORANT_TROLL_RESULT_DEFAULT_COLOR,
} from './valorant-portal-troll.js';
import type {
  ValorantPortalMemberInfo,
  ValorantPortalTrollAssignment,
  ValorantPortalTrollPostInput,
} from './valorant-portal-api.js';

const GUILD_ID = '123456789012345678';
const CHANNEL_ID = '456789012345678901';
const ACTOR_ID = '234567890123456789';
const OTHER_ACTOR_ID = '345678901234567890';

const actor: ValorantPortalMemberInfo = {
  userId: ACTOR_ID,
  displayName: 'アクター',
  isAdmin: false,
};
const otherActor: ValorantPortalMemberInfo = {
  userId: OTHER_ACTOR_ID,
  displayName: '別人',
  isAdmin: false,
};
const logger = { warn: () => undefined } as unknown as Logger;

const ASSIGNMENTS: ValorantPortalTrollAssignment[] = [
  {
    participantName: 'アクター',
    troll: { text: 'ウルトラレアの縛り', rarity: 'ultra_rare', category: 'punishment' },
  },
  {
    participantName: 'ゲスト',
    troll: { text: 'レアな縛り', rarity: 'rare', category: 'settings' },
  },
  { participantName: '縛りオフの人', troll: null },
];

function postInput(
  overrides: Partial<ValorantPortalTrollPostInput> = {},
): ValorantPortalTrollPostInput {
  return {
    channelId: CHANNEL_ID,
    idempotencyKey: 'post-key-0001',
    assignments: ASSIGNMENTS,
    ...overrides,
  };
}

interface SentOptions {
  embeds: EmbedBuilder[];
  files?: { name?: string }[];
  allowedMentions: { parse: string[] };
}

interface FakeChannel {
  id: string;
  guildId: string;
  type: number;
  isTextBased: () => boolean;
  permissionsFor: () => { has: (permissions?: unknown) => boolean } | null;
  send: (options: SentOptions) => Promise<{ id: string }>;
}

function createFakeChannel(overrides: Partial<FakeChannel> = {}): {
  channel: FakeChannel;
  sent: SentOptions[];
} {
  const sent: SentOptions[] = [];
  const channel: FakeChannel = {
    id: CHANNEL_ID,
    guildId: GUILD_ID,
    type: ChannelType.GuildText,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send: async (options) => {
      sent.push(options);
      return { id: `msg-${sent.length}` };
    },
    ...overrides,
  };
  return { channel, sent };
}

function createFakeClient(
  channel: FakeChannel | null,
  fetchError?: Error,
): { guilds: { cache: { get: (guildId: string) => unknown } } } {
  return {
    guilds: {
      cache: {
        get: (guildId: string) =>
          guildId === GUILD_ID
            ? {
                id: GUILD_ID,
                members: { me: { id: '999999999999999999' } },
                channels: {
                  fetch: async (channelId: string) => {
                    if (fetchError) throw fetchError;
                    return channel && channel.id === channelId ? channel : null;
                  },
                },
              }
            : undefined,
      },
    },
  };
}

describe('buildValorantTrollResultEmbed', () => {
  it('renders one field per participant with rarity and category labels', () => {
    const embed = buildValorantTrollResultEmbed(ASSIGNMENTS);
    expect(embed.title).toBe('🎲 VALORANT 縛りガチャ結果');
    expect(embed.fields).toEqual([
      {
        name: 'アクター',
        value: '**ウルトラレア**（罰ゲーム）\nウルトラレアの縛り',
      },
      { name: 'ゲスト', value: '**レア**（設定変更）\nレアな縛り' },
      { name: '縛りオフの人', value: '縛りオフ（対象外）' },
    ]);
  });

  it('colors the embed by the highest rarity in the result', () => {
    expect(buildValorantTrollResultEmbed(ASSIGNMENTS).color).toBe(
      VALORANT_TROLL_RARITY_COLORS.ultra_rare,
    );
    expect(
      buildValorantTrollResultEmbed([
        { participantName: 'a', troll: { text: 'x', rarity: 'normal', category: 'troll' } },
        { participantName: 'b', troll: { text: 'y', rarity: 'super_rare', category: 'custom' } },
      ]).color,
    ).toBe(VALORANT_TROLL_RARITY_COLORS.super_rare);
  });

  it('falls back to the VALORANT red when everyone is troll-off', () => {
    const embed = buildValorantTrollResultEmbed([{ participantName: 'a', troll: null }]);
    expect(embed.color).toBe(VALORANT_TROLL_RESULT_DEFAULT_COLOR);
  });
});

describe('createValorantPortalTrollOperations', () => {
  it('posts one embed with mentions disabled', async () => {
    const { channel, sent } = createFakeChannel();
    const operations = createValorantPortalTrollOperations({
      client: createFakeClient(channel),
      guildId: GUILD_ID,
      logger,
    });
    const outcome = await operations.postResult(actor, postInput());
    expect(outcome).toEqual({ status: 'ok', messageId: 'msg-1' });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.allowedMentions).toEqual({ parse: [] });
    const embedJson = sent[0]?.embeds[0]?.toJSON();
    expect(embedJson?.title).toBe('🎲 VALORANT 縛りガチャ結果');
    expect(embedJson?.color).toBe(VALORANT_TROLL_RARITY_COLORS.ultra_rare);
    expect(embedJson?.fields).toHaveLength(3);
    expect(embedJson?.fields?.[0]).toMatchObject({
      name: 'アクター',
      value: '**ウルトラレア**（罰ゲーム）\nウルトラレアの縛り',
    });
  });

  it('blocks a duplicate post with the same idempotency key', async () => {
    const { channel, sent } = createFakeChannel();
    const operations = createValorantPortalTrollOperations({
      client: createFakeClient(channel),
      guildId: GUILD_ID,
      logger,
    });
    const first = await operations.postResult(actor, postInput());
    const second = await operations.postResult(actor, postInput());
    expect(first).toEqual({ status: 'ok', messageId: 'msg-1' });
    expect(second).toEqual({ status: 'ok', messageId: 'msg-1', alreadyPosted: true });
    expect(sent).toHaveLength(1);
  });

  it('scopes idempotency keys per actor and per key value', async () => {
    const { channel, sent } = createFakeChannel();
    const operations = createValorantPortalTrollOperations({
      client: createFakeClient(channel),
      guildId: GUILD_ID,
      logger,
    });
    await operations.postResult(actor, postInput());
    const other = await operations.postResult(otherActor, postInput());
    const otherKey = await operations.postResult(
      actor,
      postInput({ idempotencyKey: 'post-key-0002' }),
    );
    expect(other).toEqual({ status: 'ok', messageId: 'msg-2' });
    expect(otherKey).toEqual({ status: 'ok', messageId: 'msg-3' });
    expect(sent).toHaveLength(3);
  });

  it('allows a repost after the idempotency TTL expires', async () => {
    const { channel, sent } = createFakeChannel();
    let current = 1_700_000_000_000;
    const operations = createValorantPortalTrollOperations({
      client: createFakeClient(channel),
      guildId: GUILD_ID,
      logger,
      now: () => current,
    });
    await operations.postResult(actor, postInput());
    current += VALORANT_TROLL_POST_IDEMPOTENCY_TTL_MS + 1;
    const outcome = await operations.postResult(actor, postInput());
    expect(outcome).toEqual({ status: 'ok', messageId: 'msg-2' });
    expect(sent).toHaveLength(2);
  });

  it('rejects a channel that does not exist in the guild', async () => {
    const { channel, sent } = createFakeChannel();
    const operations = createValorantPortalTrollOperations({
      client: createFakeClient(channel),
      guildId: GUILD_ID,
      logger,
    });
    const outcome = await operations.postResult(
      actor,
      postInput({ channelId: '567890123456789012' }),
    );
    expect(outcome).toEqual({ status: 'channel_not_found' });
    expect(sent).toHaveLength(0);
  });

  it('rejects a channel whose fetch fails as not found (fail-closed)', async () => {
    const { channel, sent } = createFakeChannel();
    const operations = createValorantPortalTrollOperations({
      client: createFakeClient(channel, new Error('Unknown Channel')),
      guildId: GUILD_ID,
      logger,
    });
    const outcome = await operations.postResult(actor, postInput());
    expect(outcome).toEqual({ status: 'channel_not_found' });
    expect(sent).toHaveLength(0);
  });

  it('rejects a voice channel and a channel from another guild', async () => {
    const voice = createFakeChannel({
      type: ChannelType.GuildVoice,
      isTextBased: () => false,
    });
    const voiceOps = createValorantPortalTrollOperations({
      client: createFakeClient(voice.channel),
      guildId: GUILD_ID,
      logger,
    });
    expect(await voiceOps.postResult(actor, postInput())).toEqual({
      status: 'channel_not_found',
    });
    expect(voice.sent).toHaveLength(0);

    const foreign = createFakeChannel({ guildId: '999999999999999999' });
    const foreignOps = createValorantPortalTrollOperations({
      client: createFakeClient(foreign.channel),
      guildId: GUILD_ID,
      logger,
    });
    expect(await foreignOps.postResult(actor, postInput())).toEqual({
      status: 'channel_not_found',
    });
    expect(foreign.sent).toHaveLength(0);
  });

  it('rejects a channel the bot cannot post to', async () => {
    const { channel, sent } = createFakeChannel({
      permissionsFor: () => ({ has: () => false }),
    });
    const operations = createValorantPortalTrollOperations({
      client: createFakeClient(channel),
      guildId: GUILD_ID,
      logger,
    });
    const outcome = await operations.postResult(actor, postInput());
    expect(outcome).toEqual({ status: 'channel_not_postable' });
    expect(sent).toHaveLength(0);
  });

  it('does not burn the idempotency key when sending fails', async () => {
    let attempts = 0;
    const { channel, sent } = createFakeChannel({
      send: async (options) => {
        attempts += 1;
        if (attempts === 1) throw new Error('Missing Permissions');
        sent.push(options);
        return { id: 'msg-retry' };
      },
    });
    const operations = createValorantPortalTrollOperations({
      client: createFakeClient(channel),
      guildId: GUILD_ID,
      logger,
    });
    const failed = await operations.postResult(actor, postInput());
    expect(failed).toEqual({ status: 'unavailable' });
    const retried = await operations.postResult(actor, postInput());
    expect(retried).toEqual({ status: 'ok', messageId: 'msg-retry' });
    expect(attempts).toBe(2);
  });

  it('attaches the generated result card when the bot may attach files (S9-4)', async () => {
    const { channel, sent } = createFakeChannel();
    const card = Buffer.from('fake-png');
    const operations = createValorantPortalTrollOperations({
      client: createFakeClient(channel),
      guildId: GUILD_ID,
      logger,
      renderCard: async () => card,
    });
    const outcome = await operations.postResult(actor, postInput());
    expect(outcome).toEqual({ status: 'ok', messageId: 'msg-1' });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.files).toHaveLength(1);
    expect(sent[0]?.files?.[0]?.name).toBe('valorant-troll-result.png');
    expect(sent[0]?.embeds[0]?.toJSON().image?.url).toBe('attachment://valorant-troll-result.png');
  });

  it('posts the embed only when the bot cannot attach files (S9-4 fail-soft)', async () => {
    const granted = new Set<bigint>([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
    ]);
    const { channel, sent } = createFakeChannel({
      permissionsFor: () => ({
        has: (permissions?: unknown) => {
          const list = Array.isArray(permissions) ? permissions : [permissions];
          return list.every((flag) => granted.has(flag as bigint));
        },
      }),
    });
    let renderCalls = 0;
    const operations = createValorantPortalTrollOperations({
      client: createFakeClient(channel),
      guildId: GUILD_ID,
      logger,
      renderCard: async () => {
        renderCalls += 1;
        return Buffer.from('fake-png');
      },
    });
    const outcome = await operations.postResult(actor, postInput());
    expect(outcome).toEqual({ status: 'ok', messageId: 'msg-1' });
    expect(renderCalls).toBe(0);
    expect(sent[0]?.files).toBeUndefined();
    expect(sent[0]?.embeds[0]?.toJSON().image).toBeUndefined();
  });

  it('posts the embed only when card generation fails (S9-4 fail-soft)', async () => {
    const { channel, sent } = createFakeChannel();
    const operations = createValorantPortalTrollOperations({
      client: createFakeClient(channel),
      guildId: GUILD_ID,
      logger,
      renderCard: async () => {
        throw new Error('render boom');
      },
    });
    const outcome = await operations.postResult(actor, postInput());
    expect(outcome).toEqual({ status: 'ok', messageId: 'msg-1' });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.files).toBeUndefined();
    expect(sent[0]?.embeds[0]?.toJSON().image).toBeUndefined();
    // 生成失敗でも冪等キーは通常どおり消費され、再送は alreadyPosted になる
    const second = await operations.postResult(actor, postInput());
    expect(second).toEqual({ status: 'ok', messageId: 'msg-1', alreadyPosted: true });
    expect(sent).toHaveLength(1);
  });
});
