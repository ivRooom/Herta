import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageFlags, type ChatInputCommandInteraction } from 'discord.js';
import type { PrismaClient } from '@herta/db';
import { gameAccountsManifest } from '@herta/plugin-catalog';
import type { PluginRuntimeContext } from '@herta/plugin-sdk';
import {
  type CardFailureLogger,
  buildProgressViewReply,
  buildRankingView,
  buildRankingViewReply,
  buildScoreViewReply,
  gameAccountsPlugin,
  handleGameAccountsRankingSelect,
  handleGameAccountsScoreAutocomplete,
  handleGameAccountsScoreBuildSelect,
  handleGameAccountsScoreButton,
  handleGameAccountsScoreFormulaSelect,
  handleGameAccountsScoreProfileSelect,
  handleGameAccountsScoreViewButton,
  handleGameAccountsUnlinkButton,
} from './game-accounts.js';
import type { GameAccountsRequestInput, IvrmGameAccountsResult } from './game-accounts-ivrm.js';

const guild = '123456789012345678';
const user = '223456789012345678';

type Context = PluginRuntimeContext<{ enabled: boolean }, unknown, PrismaClient>;
type Api = Parameters<typeof handleGameAccountsUnlinkButton>[2];

function makeContext(enabled = true): Context {
  return {
    client: undefined,
    prisma: undefined,
    logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
    guildId: guild,
    config: { enabled },
    manifest: gameAccountsManifest,
  } as unknown as Context;
}

interface FakeInteraction {
  calls: Array<{ method: string; options?: Record<string, unknown> }>;
  interaction: {
    guildId: string | null;
    user: { id: string };
    customId?: string;
    isButton(): boolean;
    reply(options: { content: string; flags: number }): Promise<unknown>;
    update(options: { embeds?: unknown; components?: unknown }): Promise<unknown>;
    deferUpdate(): Promise<unknown>;
    editReply(options: { embeds?: unknown; components?: unknown }): Promise<unknown>;
  };
}

function makeInteraction(
  action: 'confirm' | 'cancel',
  userId: string,
  timeline: string[],
): FakeInteraction {
  const calls: FakeInteraction['calls'] = [];
  const interaction: FakeInteraction['interaction'] = {
    guildId: guild,
    user: { id: userId },
    customId: `game-accounts:unlink:${action}:${userId}:genshin`,
    isButton: () => true,
    async reply(options) {
      timeline.push('reply');
      calls.push({ method: 'reply', options });
    },
    async update(options) {
      timeline.push('update');
      calls.push({ method: 'update', options });
    },
    async deferUpdate() {
      timeline.push('deferUpdate');
      calls.push({ method: 'deferUpdate' });
    },
    async editReply(options) {
      timeline.push('editReply');
      calls.push({ method: 'editReply', options });
    },
  };
  return { calls, interaction };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const unlinkOk: IvrmGameAccountsResult = { status: 'ok', action: 'unlink', gameCode: 'genshin' };

describe('game accounts unlink buttons', () => {
  it('defers before the API call and shows the result via editReply', async () => {
    const timeline: string[] = [];
    const api = vi.fn(async () => {
      timeline.push('api');
      return unlinkOk;
    }) as unknown as Api;
    const { calls, interaction } = makeInteraction('confirm', user, timeline);

    await handleGameAccountsUnlinkButton(makeContext(), interaction, api);

    expect(api).toHaveBeenCalledTimes(1);
    expect(timeline).toEqual(['deferUpdate', 'editReply', 'api', 'editReply']);
    expect(calls.some((call) => call.method === 'update')).toBe(false);
    expect(calls.some((call) => call.method === 'reply')).toBe(false);
    const disable = calls.find(
      (call) => call.method === 'editReply' && call.options?.embeds === undefined,
    );
    expect(JSON.stringify(disable?.options?.components)).toContain('"disabled":true');
    const result = calls.filter((call) => call.method === 'editReply').at(-1);
    expect(JSON.stringify(result?.options?.embeds)).toContain('解除しました');
    expect(result?.options?.components).toEqual([]);
  });

  it('rejects Cancel while Confirm is pending and still completes the unlink', async () => {
    const timeline: string[] = [];
    const apiStarted = deferred<void>();
    const apiGate = deferred<IvrmGameAccountsResult>();
    const api = vi.fn(async () => {
      apiStarted.resolve();
      return apiGate.promise;
    }) as unknown as Api;
    const confirm = makeInteraction('confirm', user, timeline);
    const cancel = makeInteraction('cancel', user, timeline);

    const confirmPromise = handleGameAccountsUnlinkButton(makeContext(), confirm.interaction, api);
    await apiStarted.promise;
    await handleGameAccountsUnlinkButton(makeContext(), cancel.interaction, api);

    expect(cancel.calls).toHaveLength(1);
    expect(cancel.calls[0]?.method).toBe('reply');
    expect(cancel.calls[0]?.options?.content).toContain('進行中です');
    expect(cancel.calls[0]?.options?.content).not.toContain('キャンセルしました');
    expect(cancel.calls.some((call) => call.method === 'update')).toBe(false);
    expect(api).toHaveBeenCalledTimes(1);

    apiGate.resolve(unlinkOk);
    await confirmPromise;

    const result = confirm.calls.filter((call) => call.method === 'editReply').at(-1);
    expect(JSON.stringify(result?.options?.embeds)).toContain('解除しました');
  });

  it('cancels normally when nothing is pending', async () => {
    const timeline: string[] = [];
    const api = vi.fn(async () => unlinkOk) as unknown as Api;
    const { calls, interaction } = makeInteraction('cancel', '323456789012345678', timeline);

    await handleGameAccountsUnlinkButton(makeContext(), interaction, api);

    expect(api).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe('update');
    expect(JSON.stringify(calls[0]?.options?.embeds)).toContain('キャンセルしました');
    expect(calls[0]?.options?.components).toEqual([]);
  });

  it('rejects a second Confirm while one is pending', async () => {
    const timeline: string[] = [];
    const apiStarted = deferred<void>();
    const apiGate = deferred<IvrmGameAccountsResult>();
    const api = vi.fn(async () => {
      apiStarted.resolve();
      return apiGate.promise;
    }) as unknown as Api;
    const first = makeInteraction('confirm', user, timeline);
    const second = makeInteraction('confirm', user, timeline);

    const firstPromise = handleGameAccountsUnlinkButton(makeContext(), first.interaction, api);
    await apiStarted.promise;
    await handleGameAccountsUnlinkButton(makeContext(), second.interaction, api);

    expect(api).toHaveBeenCalledTimes(1);
    expect(second.calls).toHaveLength(1);
    expect(second.calls[0]?.method).toBe('reply');
    expect(second.calls[0]?.options?.content).toContain('進行中です');

    apiGate.resolve(unlinkOk);
    await firstPromise;
  });

  it('shows an API failure via editReply, not a fresh reply', async () => {
    const timeline: string[] = [];
    const api = vi.fn(async () => {
      throw new Error('upstream down');
    }) as unknown as Api;
    const context = makeContext();
    const { calls, interaction } = makeInteraction('confirm', '423456789012345678', timeline);

    await handleGameAccountsUnlinkButton(context, interaction, api);

    expect(calls.some((call) => call.method === 'update')).toBe(false);
    expect(calls.some((call) => call.method === 'reply')).toBe(false);
    const result = calls.filter((call) => call.method === 'editReply').at(-1);
    expect(JSON.stringify(result?.options?.embeds)).toContain('解除できませんでした');
    expect(context.logger.error).toHaveBeenCalled();
  });

  it('ignores buttons from another user and from a disabled plugin', async () => {
    const timeline: string[] = [];
    const api = vi.fn(async () => unlinkOk) as unknown as Api;
    const stranger = makeInteraction('confirm', user, timeline);
    stranger.interaction.user = { id: '523456789012345678' };

    await handleGameAccountsUnlinkButton(makeContext(), stranger.interaction, api);
    expect(api).not.toHaveBeenCalled();
    expect(stranger.calls).toHaveLength(1);
    expect(stranger.calls[0]?.options?.content).toContain('本人だけが使えます');

    const disabled = makeInteraction('confirm', user, timeline);
    await handleGameAccountsUnlinkButton(makeContext(false), disabled.interaction, api);
    expect(api).not.toHaveBeenCalled();
    expect(disabled.calls).toHaveLength(1);
    expect(disabled.calls[0]?.options?.content).toContain('現在無効です');
  });
});

type ScoreApi = NonNullable<Parameters<typeof handleGameAccountsScoreButton>[2]>;
type ScoreResult = Extract<IvrmGameAccountsResult, { status: 'ok'; action: 'score' }>;

const scoreResult: ScoreResult = {
  status: 'ok',
  action: 'score',
  gameCode: 'genshin',
  uid: '812468719',
  showcaseStatus: 'ok',
  fetchedAt: '2026-11-15T14:43:29.060Z',
  hasSnapshot: true,
  characters: [
    {
      id: '10000098',
      name: 'クロリンデ',
      level: 80,
      artifactScore: { total: 160.8, version: 1, perPiece: [{ cv: 34.9, rolls: { critRate: 3 } }] },
    },
    {
      id: '10000046',
      name: '胡桃',
      level: 80,
      artifactScore: { total: 74.5, version: 1, perPiece: [{ cv: 30.3, rolls: { critDmg: 3 } }] },
    },
    { id: '10000061', name: '綺良々', level: 70, artifactScore: null },
  ],
};

const tinyPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

function makeScoreApi(cardFails = false) {
  return vi.fn(
    async (
      _guildId: string,
      _userId: string,
      input: GameAccountsRequestInput,
    ): Promise<IvrmGameAccountsResult> => {
      if (input.action === 'score') return scoreResult;
      if (input.action === 'card') {
        if (cardFails) return { status: 'card-unavailable' };
        return {
          status: 'ok',
          action: 'card',
          gameCode: 'genshin',
          uid: '812468719',
          fetchedAt: '2026-11-15T14:43:29.060Z',
          cards: [
            {
              characterId: input.characterId ?? '',
              name: null,
              score: null,
              png: tinyPng,
            },
          ],
        };
      }
      throw new Error(`unexpected action: ${input.action}`);
    },
  ) as unknown as ScoreApi;
}

function componentsJson(components: unknown): Array<Record<string, unknown>> {
  return JSON.parse(JSON.stringify(components ?? [])) as Array<Record<string, unknown>>;
}

function rowButtons(row: Record<string, unknown>): Array<Record<string, unknown>> {
  // Rows may also hold the formula select menu (#1366 S3); only the
  // button components carry a label.
  return ((row.components as Array<Record<string, unknown>>) ?? []).filter(
    (component) => typeof component.label === 'string',
  );
}

describe('score view reply (initial /game score)', () => {
  it('shows only the first scored character, with its PNG card attached', async () => {
    const api = makeScoreApi();
    const view = await buildScoreViewReply(guild, user, scoreResult, undefined, 'cv', api);

    expect(api).toHaveBeenCalledWith(
      guild,
      user,
      expect.objectContaining({ action: 'card', characterId: '10000098' }),
    );
    expect(view.files).toHaveLength(1);
    expect(view.files?.[0]?.name).toBe('game-card-10000098.png');
    expect(view.embeds).toHaveLength(1);
    expect(view.embeds[0]?.fields).toHaveLength(1);
    expect(view.embeds[0]?.fields?.[0]?.name).toContain('クロリンデ');
    // Buttons exist for the two scored characters only; the selected one
    // is disabled, and the unscored character gets no button.
    const buttons = componentsJson(view.components).flatMap(rowButtons);
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toMatchObject({
      custom_id: `game-accounts:score:${user}:genshin:10000098:cv`,
      label: 'クロリンデ',
      disabled: true,
    });
    expect(buttons[1]).toMatchObject({
      custom_id: `game-accounts:score:${user}:genshin:10000046:cv`,
      label: '胡桃',
    });
    expect(buttons[1]?.disabled).toBeFalsy();
  });

  it('falls back to the text view (no file) when the card cannot be rendered', async () => {
    const api = makeScoreApi(true);
    const view = await buildScoreViewReply(guild, user, scoreResult, undefined, 'cv', api);

    expect(view.files).toBeUndefined();
    expect(view.embeds[0]?.fields).toHaveLength(1);
    expect(view.embeds[0]?.fields?.[0]?.name).toContain('クロリンデ');
    expect(componentsJson(view.components).flatMap(rowButtons)).toHaveLength(2);
  });

  it('keeps the classic all-characters embed when nobody has a score', async () => {
    const api = makeScoreApi();
    const unscored: ScoreResult = {
      ...scoreResult,
      characters: scoreResult.characters.map((character) => ({
        ...character,
        artifactScore: null,
      })),
    };
    const view = await buildScoreViewReply(guild, user, unscored, undefined, 'cv', api);

    expect(api).not.toHaveBeenCalled();
    expect(view.files).toBeUndefined();
    expect(view.components).toEqual([]);
    expect(view.embeds[0]?.fields).toHaveLength(3);
  });
});

interface FakeScoreInteraction {
  calls: Array<{ method: string; options?: Record<string, unknown> }>;
  interaction: {
    guildId: string | null;
    user: { id: string };
    customId?: string;
    isButton(): boolean;
    reply(options: { content: string; flags: number }): Promise<unknown>;
    update(options: { embeds?: unknown; components?: unknown }): Promise<unknown>;
    deferUpdate(): Promise<unknown>;
    editReply(options: {
      embeds?: unknown;
      components?: unknown;
      files?: unknown;
      attachments?: unknown;
    }): Promise<unknown>;
  };
}

function makeScoreInteraction(
  characterId: string,
  userId: string,
  timeline: string[],
): FakeScoreInteraction {
  const calls: FakeScoreInteraction['calls'] = [];
  const interaction: FakeScoreInteraction['interaction'] = {
    guildId: guild,
    user: { id: userId },
    customId: `game-accounts:score:${userId}:genshin:${characterId}`,
    isButton: () => true,
    async reply(options) {
      timeline.push('reply');
      calls.push({ method: 'reply', options });
    },
    async update(options) {
      timeline.push('update');
      calls.push({ method: 'update', options });
    },
    async deferUpdate() {
      timeline.push('deferUpdate');
      calls.push({ method: 'deferUpdate' });
    },
    async editReply(options) {
      timeline.push('editReply');
      calls.push({ method: 'editReply', options });
    },
  };
  return { calls, interaction };
}

describe('game accounts score switcher buttons', () => {
  it('defers, then swaps the attachment and embed to the pressed character', async () => {
    const timeline: string[] = [];
    const api = makeScoreApi();
    const { calls, interaction } = makeScoreInteraction('10000046', user, timeline);

    await handleGameAccountsScoreButton(makeContext(), interaction, api);

    expect(timeline).toEqual(['deferUpdate', 'editReply']);
    const result = calls.filter((call) => call.method === 'editReply').at(-1);
    const files = result?.options?.files as Array<{ name?: string }> | undefined;
    expect(files).toHaveLength(1);
    expect(files?.[0]?.name).toBe('game-card-10000046.png');
    expect(JSON.stringify(result?.options?.embeds)).toContain('胡桃');
    expect(JSON.stringify(result?.options?.embeds)).not.toContain('クロリンデ Lv');
    const buttons = componentsJson(result?.options?.components).flatMap(rowButtons);
    expect(buttons[0]?.disabled).toBeFalsy();
    expect(buttons[1]).toMatchObject({ label: '胡桃', disabled: true });
  });

  it('falls back to the text view and clears the old attachment when the card fails', async () => {
    const timeline: string[] = [];
    const api = makeScoreApi(true);
    const { calls, interaction } = makeScoreInteraction('10000046', user, timeline);

    await handleGameAccountsScoreButton(makeContext(), interaction, api);

    const result = calls.filter((call) => call.method === 'editReply').at(-1);
    expect(result?.options?.files).toBeUndefined();
    expect(result?.options?.attachments).toEqual([]);
    expect(JSON.stringify(result?.options?.embeds)).toContain('胡桃');
    expect(componentsJson(result?.options?.components).flatMap(rowButtons)).toHaveLength(2);
  });

  it('lets anyone in the channel switch, always reading the view owner’s score', async () => {
    const timeline: string[] = [];
    const base = makeScoreApi();
    const seenUserIds: string[] = [];
    const api = vi.fn(async (guildId: string, userId: string, input: GameAccountsRequestInput) => {
      seenUserIds.push(userId);
      return (base as unknown as ScoreApi)(guildId, userId, input);
    }) as unknown as ScoreApi;
    const { calls, interaction } = makeScoreInteraction('10000046', user, timeline);
    interaction.user = { id: '523456789012345678' };

    await handleGameAccountsScoreButton(makeContext(), interaction, api);

    // The score re-read and the card render both name the member whose
    // buttons these are; the presser only changes what is displayed.
    expect(seenUserIds.length).toBeGreaterThan(0);
    expect(seenUserIds.every((id) => id === user)).toBe(true);
    expect(calls.some((call) => call.method === 'reply')).toBe(false);
    const result = calls.filter((call) => call.method === 'editReply').at(-1);
    expect(JSON.stringify(result?.options?.embeds)).toContain('胡桃');
    const buttons = componentsJson(result?.options?.components).flatMap(rowButtons);
    expect(buttons[1]).toMatchObject({
      custom_id: `game-accounts:score:${user}:genshin:10000046:cv`,
      disabled: true,
    });
  });

  it('rejects a second press while a switch is in flight', async () => {
    const timeline: string[] = [];
    const cardStarted = deferred<void>();
    const cardGate = deferred<IvrmGameAccountsResult>();
    const base = makeScoreApi();
    const api = vi.fn(
      async (
        guildId: string,
        userId: string,
        input: GameAccountsRequestInput,
      ): Promise<IvrmGameAccountsResult> => {
        if (input.action === 'card') {
          cardStarted.resolve();
          return cardGate.promise;
        }
        return (base as unknown as ScoreApi)(guildId, userId, input);
      },
    ) as unknown as ScoreApi;
    const first = makeScoreInteraction('10000046', user, timeline);
    const second = makeScoreInteraction('10000098', user, timeline);

    const firstPromise = handleGameAccountsScoreButton(makeContext(), first.interaction, api);
    await cardStarted.promise;
    await handleGameAccountsScoreButton(makeContext(), second.interaction, api);

    expect(second.calls).toHaveLength(1);
    expect(second.calls[0]?.method).toBe('reply');
    expect(second.calls[0]?.options?.content).toContain('切り替え中です');

    cardGate.resolve({
      status: 'ok',
      action: 'card',
      gameCode: 'genshin',
      uid: '812468719',
      fetchedAt: null,
      cards: [{ characterId: '10000046', name: null, score: null, png: tinyPng }],
    });
    await firstPromise;
    const result = first.calls.filter((call) => call.method === 'editReply').at(-1);
    expect(JSON.stringify(result?.options?.embeds)).toContain('胡桃');
  });

  it('ignores malformed custom ids and buttons for other guilds', async () => {
    const timeline: string[] = [];
    const api = makeScoreApi();
    const malformed = makeScoreInteraction('10000046', user, timeline);
    malformed.interaction.customId = 'game-accounts:score:not-a-snowflake:genshin:10000046';
    await handleGameAccountsScoreButton(makeContext(), malformed.interaction, api);
    expect(malformed.calls).toHaveLength(0);

    const otherGuild = makeScoreInteraction('10000046', user, timeline);
    otherGuild.interaction.guildId = '999456789012345678';
    await handleGameAccountsScoreButton(makeContext(), otherGuild.interaction, api);
    expect(otherGuild.calls).toHaveLength(0);
    expect(api).not.toHaveBeenCalled();
  });
});

interface FakeCommandInteraction {
  calls: Array<{ method: string; options?: unknown }>;
  interaction: {
    guildId: string | null;
    user: { id: string };
    options: {
      getSubcommand(): string;
      getString(name: string, required?: boolean): string;
    };
    deferReply(options?: { flags?: number }): Promise<unknown>;
    editReply(options: unknown): Promise<unknown>;
    reply(options: unknown): Promise<unknown>;
  };
}

function makeCommandInteraction(subcommand: string, gameCode = 'genshin'): FakeCommandInteraction {
  const calls: FakeCommandInteraction['calls'] = [];
  const interaction: FakeCommandInteraction['interaction'] = {
    guildId: guild,
    user: { id: user },
    options: {
      getSubcommand: () => subcommand,
      getString: () => gameCode,
    },
    async deferReply(options) {
      calls.push({ method: 'deferReply', options });
    },
    async editReply(options) {
      calls.push({ method: 'editReply', options });
    },
    async reply(options) {
      calls.push({ method: 'reply', options });
    },
  };
  return { calls, interaction };
}

async function runCommand(subcommand: string, gameCode = 'genshin') {
  const { calls, interaction } = makeCommandInteraction(subcommand, gameCode);
  const commands = gameAccountsPlugin.provideCommands!(makeContext());
  await commands[0]!.execute(interaction as unknown as ChatInputCommandInteraction);
  return calls;
}

function deferFlags(calls: FakeCommandInteraction['calls']): number | undefined {
  const defer = calls.find((call) => call.method === 'deferReply');
  return (defer?.options as { flags?: number } | undefined)?.flags;
}

function lastEditEmbedsJson(calls: FakeCommandInteraction['calls']): string {
  const edit = calls.filter((call) => call.method === 'editReply').at(-1);
  return JSON.stringify((edit?.options as { embeds?: unknown })?.embeds ?? null);
}

describe('score card failure visibility (#1296 H-2)', () => {
  function makeThrowingCardApi() {
    return vi.fn(
      async (
        _guildId: string,
        _userId: string,
        input: GameAccountsRequestInput,
      ): Promise<IvrmGameAccountsResult> => {
        if (input.action === 'score') return scoreResult;
        if (input.action === 'card') throw new Error('renderer exploded');
        throw new Error(`unexpected action: ${input.action}`);
      },
    ) as unknown as ScoreApi;
  }

  it('marks the reply, notes the embed and logs when the card fetch throws', async () => {
    const api = makeThrowingCardApi();
    const warn = vi.fn();
    const logger = { warn } as unknown as CardFailureLogger;
    const view = await buildScoreViewReply(
      guild,
      user,
      scoreResult,
      undefined,
      'cv',
      api,
      { buildFormula: 'auto', view: 'card', mode: 'normal', buildIndex: 0, headline: 'legacy' },
      logger,
    );
    expect(view.files).toBeUndefined();
    expect(view.cardFailureReason).toBe('request_exception');
    expect(JSON.stringify(view.embeds)).toContain('カード画像を表示できませんでした');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatchObject({ action: 'card', reason: 'request_exception' });
    expect(warn.mock.calls[0]?.[1]).toContain('card fetch failed');
  });

  it('keeps the previous card attachment when a character switch hits a card failure', async () => {
    const timeline: string[] = [];
    const api = makeThrowingCardApi();
    const { calls, interaction } = makeScoreInteraction('10000046', user, timeline);

    await handleGameAccountsScoreButton(makeContext(), interaction, api);

    const result = calls.filter((call) => call.method === 'editReply').at(-1);
    expect(result?.options?.files).toBeUndefined();
    // No `attachments` key: the card already on the message stays.
    expect(result?.options?.attachments).toBeUndefined();
    expect(JSON.stringify(result?.options?.embeds)).toContain('カード画像を表示できませんでした');
    expect(JSON.stringify(result?.options?.embeds)).toContain('胡桃');
  });

  it('does not mark a legitimately unavailable card as a failure', async () => {
    const timeline: string[] = [];
    const api = makeScoreApi(true);
    const { calls, interaction } = makeScoreInteraction('10000046', user, timeline);

    await handleGameAccountsScoreButton(makeContext(), interaction, api);

    const result = calls.filter((call) => call.method === 'editReply').at(-1);
    // card-unavailable is a normal text view: the old attachment is
    // cleared and no failure note is added.
    expect(result?.options?.attachments).toEqual([]);
    expect(JSON.stringify(result?.options?.embeds)).not.toContain(
      'カード画像を表示できませんでした',
    );
  });
});

describe('score view formula state (#1366 S3, #3508 でセレクト廃止)', () => {
  it('renders the card with the build-score keys and no legacy formula select', async () => {
    const api = makeScoreApi();
    const view = await buildScoreViewReply(guild, user, scoreResult, undefined, 'role', api);

    // #3508: the card request always carries the build-score
    // display keys (auto selection, normal mode in the default
    // state); the legacy formula still rides along for API
    // compatibility but no longer selects anything.
    expect(api).toHaveBeenCalledWith(guild, user, {
      action: 'card',
      gameCode: 'genshin',
      characterId: '10000098',
      formula: 'role',
      buildFormula: 'auto',
      buildScoreMode: 'normal',
    });
    expect(view.files).toHaveLength(1);
    // The character buttons carry the formula so a character switch
    // keeps the id shape; there is no formula dropdown any more.
    const buttons = componentsJson(view.components).flatMap(rowButtons);
    expect(buttons.map((button) => button.custom_id)).toEqual([
      `game-accounts:score:${user}:genshin:10000098:role`,
      `game-accounts:score:${user}:genshin:10000046:role`,
    ]);
    const ids = componentsJson(view.components).flatMap((row) =>
      ((row.components as Array<Record<string, unknown>>) ?? []).map((c) => c.custom_id),
    );
    expect(
      ids.some((id) => typeof id === 'string' && id.startsWith('game-accounts:score-formula:')),
    ).toBe(false);
    // The embed follows the formula too: without a stored role score
    // it says so instead of showing CV numbers.
    expect(JSON.stringify(view.embeds)).toContain('ロール最適化 未計算');
  });

  it('stays within the five-row cap with six scored characters', async () => {
    const api = makeScoreApi();
    const sixScored: ScoreResult = {
      ...scoreResult,
      characters: Array.from({ length: 6 }, (_, index) => ({
        id: `1000000${index}`,
        name: `キャラ${index}`,
        level: 80,
        artifactScore: { total: 10, version: 1, perPiece: [{ cv: 10, rolls: { critRate: 1 } }] },
      })),
    };
    const view = await buildScoreViewReply(guild, user, sixScored, undefined, 'cv', api);
    // Two button rows (5 + 1); the formula dropdown row is gone (#3508).
    expect(view.components).toHaveLength(2);
    expect(componentsJson(view.components).flatMap(rowButtons)).toHaveLength(6);
  });

  it('keeps the formula when a character button is pressed', async () => {
    const timeline: string[] = [];
    const api = makeScoreApi();
    const { calls, interaction } = makeScoreInteraction('10000046', user, timeline);
    interaction.customId = `game-accounts:score:${user}:genshin:10000046:rolls`;

    await handleGameAccountsScoreButton(makeContext(), interaction, api);

    expect(api).toHaveBeenCalledWith(
      guild,
      user,
      {
        action: 'card',
        gameCode: 'genshin',
        characterId: '10000046',
        formula: 'rolls',
        buildFormula: 'auto',
        buildScoreMode: 'normal',
      },
      undefined,
      expect.any(Function),
    );
    const result = calls.filter((call) => call.method === 'editReply').at(-1);
    expect(JSON.stringify(result?.options?.embeds)).toContain('有効ロール数 3');
    const ids = componentsJson(result?.options?.components).flatMap((row) =>
      ((row.components as Array<Record<string, unknown>>) ?? []).map((c) => c.custom_id),
    );
    expect(
      ids.some((id) => typeof id === 'string' && id.startsWith('game-accounts:score-formula:')),
    ).toBe(false);
  });

  it('treats a legacy three-part button id as the default formula', async () => {
    const timeline: string[] = [];
    const api = makeScoreApi();
    const { interaction } = makeScoreInteraction('10000046', user, timeline);

    await handleGameAccountsScoreButton(makeContext(), interaction, api);

    expect(api).toHaveBeenCalledWith(
      guild,
      user,
      {
        action: 'card',
        gameCode: 'genshin',
        characterId: '10000046',
        formula: 'cv',
        buildFormula: 'auto',
        buildScoreMode: 'normal',
      },
      undefined,
      expect.any(Function),
    );
  });
});

interface FakeScoreSelectInteraction {
  calls: Array<{ method: string; options?: Record<string, unknown> }>;
  interaction: {
    guildId: string | null;
    user: { id: string };
    customId?: string;
    values?: string[];
    isButton(): boolean;
    isStringSelectMenu(): boolean;
    reply(options: { content: string; flags: number }): Promise<unknown>;
    deferUpdate(): Promise<unknown>;
    followUp(options: { content: string; flags: number }): Promise<unknown>;
    editReply(options: {
      embeds?: unknown;
      components?: unknown;
      files?: unknown;
      attachments?: unknown;
    }): Promise<unknown>;
  };
}

function makeScoreSelectInteraction(
  characterId: string,
  currentFormula: string,
  values: string[],
  presserId: string,
  timeline: string[],
): FakeScoreSelectInteraction {
  const calls: FakeScoreSelectInteraction['calls'] = [];
  const interaction: FakeScoreSelectInteraction['interaction'] = {
    guildId: guild,
    user: { id: presserId },
    customId: `game-accounts:score-formula:${user}:genshin:${characterId}:${currentFormula}`,
    values,
    isButton: () => false,
    isStringSelectMenu: () => true,
    async reply(options) {
      timeline.push('reply');
      calls.push({ method: 'reply', options });
    },
    async deferUpdate() {
      timeline.push('deferUpdate');
      calls.push({ method: 'deferUpdate' });
    },
    async followUp(options) {
      timeline.push('followUp');
      calls.push({ method: 'followUp', options });
    },
    async editReply(options) {
      timeline.push('editReply');
      calls.push({ method: 'editReply', options });
    },
  };
  return { calls, interaction };
}

describe('game accounts score formula dropdown handler', () => {
  it('re-renders the same character with the selected formula, for the view owner', async () => {
    const timeline: string[] = [];
    const api = makeScoreApi();
    const fake = makeScoreSelectInteraction(
      '10000098',
      'cv',
      ['rolls'],
      '999999999999999999',
      timeline,
    );

    await handleGameAccountsScoreFormulaSelect(makeContext(), fake.interaction, api);

    expect(api).toHaveBeenCalledWith(guild, user, { action: 'score', gameCode: 'genshin' });
    // #3508: even on the legacy formula path (old messages), the
    // rebuilt view's card request carries the build-score
    // display keys — the unified view has no legacy select.
    expect(api).toHaveBeenCalledWith(
      guild,
      user,
      {
        action: 'card',
        gameCode: 'genshin',
        characterId: '10000098',
        formula: 'rolls',
        buildFormula: 'auto',
        buildScoreMode: 'normal',
      },
      undefined,
      expect.any(Function),
    );
    expect(timeline).toEqual(['deferUpdate', 'editReply']);
    const edit = fake.calls.find((call) => call.method === 'editReply');
    expect((edit?.options?.files as unknown[])?.length).toBe(1);
    expect(JSON.stringify(edit?.options?.embeds)).toContain('有効ロール数 3');
  });

  it('falls back to the text view and clears the old attachment when the card fails', async () => {
    const timeline: string[] = [];
    const api = makeScoreApi(true);
    const fake = makeScoreSelectInteraction('10000098', 'cv', ['role'], user, timeline);

    await handleGameAccountsScoreFormulaSelect(makeContext(), fake.interaction, api);

    expect(timeline).toEqual(['deferUpdate', 'editReply']);
    const edit = fake.calls.find((call) => call.method === 'editReply');
    expect(edit?.options?.files).toBeUndefined();
    expect(edit?.options?.attachments).toEqual([]);
    expect(JSON.stringify(edit?.options?.embeds)).toContain('クロリンデ');
  });

  it('keeps the public view untouched and notifies only the presser when the re-read fails', async () => {
    const timeline: string[] = [];
    const api = vi.fn(async () => {
      throw new Error('down');
    }) as unknown as ScoreApi;
    const fake = makeScoreSelectInteraction('10000098', 'cv', ['rolls'], user, timeline);

    await handleGameAccountsScoreFormulaSelect(makeContext(), fake.interaction, api);

    expect(timeline).toEqual(['deferUpdate', 'followUp']);
    expect(fake.calls.find((call) => call.method === 'editReply')).toBeUndefined();
    const followUp = fake.calls.find((call) => call.method === 'followUp');
    expect(followUp?.options?.flags).toBe(64);
  });

  it('rejects a second switch while one is in flight', async () => {
    const timeline: string[] = [];
    const cardStarted = deferred<void>();
    const cardGate = deferred<IvrmGameAccountsResult>();
    const base = makeScoreApi();
    const api = vi.fn(
      async (
        guildId: string,
        userId: string,
        input: GameAccountsRequestInput,
      ): Promise<IvrmGameAccountsResult> => {
        if (input.action === 'card') {
          cardStarted.resolve();
          return cardGate.promise;
        }
        return (base as unknown as ScoreApi)(guildId, userId, input);
      },
    ) as unknown as ScoreApi;
    const first = makeScoreSelectInteraction('10000098', 'cv', ['rolls'], user, timeline);
    const second = makeScoreSelectInteraction('10000098', 'cv', ['role'], user, timeline);

    const firstPromise = handleGameAccountsScoreFormulaSelect(
      makeContext(),
      first.interaction,
      api,
    );
    await cardStarted.promise;
    await handleGameAccountsScoreFormulaSelect(makeContext(), second.interaction, api);

    expect(second.calls).toHaveLength(1);
    expect(second.calls[0]?.method).toBe('reply');
    expect(second.calls[0]?.options?.content).toContain('切り替え中です');

    cardGate.resolve({
      status: 'ok',
      action: 'card',
      gameCode: 'genshin',
      uid: '812468719',
      fetchedAt: null,
      cards: [{ characterId: '10000098', name: null, score: null, png: tinyPng }],
    });
    await firstPromise;
  });

  it('ignores malformed custom ids and unknown formula values', async () => {
    const timeline: string[] = [];
    const api = makeScoreApi();
    const malformed = makeScoreSelectInteraction('10000098', 'cv', ['rolls'], user, timeline);
    malformed.interaction.customId = 'game-accounts:score-formula:bad';
    await handleGameAccountsScoreFormulaSelect(makeContext(), malformed.interaction, api);
    expect(malformed.calls).toEqual([]);

    const bogusValue = makeScoreSelectInteraction('10000098', 'cv', ['bogus'], user, timeline);
    await handleGameAccountsScoreFormulaSelect(makeContext(), bogusValue.interaction, api);
    expect(bogusValue.calls).toEqual([]);
    expect(api).not.toHaveBeenCalled();
  });
});

describe('game command reply visibility (#923)', () => {
  beforeEach(() => {
    // No integration configured: the client answers "unconfigured"
    // without any network access, which is enough to observe how the
    // command defers its reply.
    vi.stubEnv('IVRM_WEB_API_BASE_URL', '');
    vi.stubEnv('HERTA_MBTI_SYNC_SECRET', '');
    vi.stubEnv('IVRM_INTEGRATION_GUILD_ID', '');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('defers publicly for list, score and progress', async () => {
    for (const subcommand of ['list', 'score', 'progress']) {
      const calls = await runCommand(subcommand);
      expect(deferFlags(calls)).toBeUndefined();
      // The unconfigured integration still lands in an editReply.
      expect(lastEditEmbedsJson(calls)).toContain('未設定です');
    }
  });

  it('keeps link ephemeral: it handles the member’s own UID', async () => {
    const calls = await runCommand('link');
    expect(deferFlags(calls)).toBe(MessageFlags.Ephemeral);
  });

  it('keeps unlink ephemeral with its confirmation buttons', async () => {
    const { calls, interaction } = makeCommandInteraction('unlink');
    const commands = gameAccountsPlugin.provideCommands!(makeContext());
    await commands[0]!.execute(interaction as unknown as ChatInputCommandInteraction);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe('reply');
    expect((calls[0]?.options as { flags?: number }).flags).toBe(MessageFlags.Ephemeral);
    expect(JSON.stringify(calls[0]?.options)).toContain('解除');
  });

  it('answers progress for an unsupported game without the API', async () => {
    const calls = await runCommand('progress', 'endfield');
    expect(deferFlags(calls)).toBeUndefined();
    expect(lastEditEmbedsJson(calls)).toContain('探索度（HoYoLAB戦績）の表示に未対応です');
  });

  it('renders the progress image card when the API returns a Genshin snapshot', async () => {
    vi.stubEnv('IVRM_WEB_API_BASE_URL', 'https://api.ivrm.jp');
    vi.stubEnv('HERTA_MBTI_SYNC_SECRET', 'test-secret');
    vi.stubEnv('IVRM_INTEGRATION_GUILD_ID', guild);
    const snapshot = {
      provider: 'hoyolab',
      gameCode: 'genshin',
      uid: '812468719',
      server: 'os_asia',
      player: { nickname: 'いゔる。', level: 56 },
      stats: { totalChests: 2270 },
      explorations: [{ id: 1, name: 'フォンテーヌ', percent: 100, level: 10, offerings: [] }],
      endgame: [],
      roster: [],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init: RequestInit) => {
        const request = JSON.parse(init.body as string) as Record<string, unknown>;
        return Response.json({
          schemaVersion: 2,
          requestId: request.requestId,
          discordUserId: user,
          action: request.action,
          gameCode: 'genshin',
          uid: '812468719',
          status: 'ok',
          fetchedAt: '2026-11-16T01:15:00.000Z',
          succeededAt: '2026-11-16T01:15:00.000Z',
          hasProgress: true,
          progress: snapshot,
        });
      }),
    );

    const calls = await runCommand('progress');
    expect(deferFlags(calls)).toBeUndefined();
    const lastEdit = calls.filter((call) => call.method === 'editReply').at(-1);
    const options = lastEdit?.options as
      { files?: Array<{ name?: string }>; content?: string; embeds?: unknown } | undefined;
    expect(options?.files).toHaveLength(1);
    expect(options?.files?.[0]?.name).toBe('genshin-progress-card.png');
    expect(options?.content).toContain('原神の探索度');
    expect(options?.embeds).toEqual([]);
  }, 30_000);

  it('falls back to the progress text embed when the card render fails', async () => {
    const result: IvrmGameAccountsResult = {
      status: 'ok',
      action: 'progress',
      gameCode: 'genshin',
      uid: '812468719',
      progressStatus: 'ok',
      fetchedAt: '2026-11-16T01:15:00.000Z',
      succeededAt: '2026-11-16T01:15:00.000Z',
      hasProgress: true,
      progress: {
        gameCode: 'genshin',
        uid: '812468719',
        player: { nickname: 'いゔる。', level: 56 },
        stats: { totalChests: 2270 },
        explorations: [{ id: 1, name: 'フォンテーヌ', percent: 100, level: 10, offerings: [] }],
        endgame: [],
      },
    };
    const view = await buildProgressViewReply(result, async () => {
      throw new Error('render failed');
    });
    expect(view.files).toBeUndefined();
    expect(view.content).toBeUndefined();
    const embeds = JSON.stringify(view.embeds);
    expect(embeds).toContain('エリア別探索度');
    expect(embeds).toContain('フォンテーヌ');
    expect(embeds).toContain('合計 2,270');
  });

  it('renders the StarRail progress image card when a snapshot exists', async () => {
    const result: IvrmGameAccountsResult = {
      status: 'ok',
      action: 'progress',
      gameCode: 'starrail',
      uid: '800000002',
      progressStatus: 'ok',
      fetchedAt: '2026-11-16T01:15:00.000Z',
      succeededAt: '2026-11-16T01:15:00.000Z',
      hasProgress: true,
      progress: {
        gameCode: 'starrail',
        uid: '800000002',
        player: { nickname: 'いゔる。', level: 70 },
        stats: { chests: 123 },
        explorations: [],
        endgame: [],
      },
    };
    const renderGenshin = vi.fn(async () => Buffer.from('genshin'));
    const renderStarRail = vi.fn(async () => Buffer.from('starrail'));
    const view = await buildProgressViewReply(
      result,
      renderGenshin as never,
      renderStarRail as never,
    );
    expect(renderGenshin).not.toHaveBeenCalled();
    expect(renderStarRail).toHaveBeenCalledTimes(1);
    expect(view.files).toHaveLength(1);
    expect(view.files?.[0]?.name).toBe('starrail-progress-card.png');
    expect(view.content).toContain('崩壊：スターレイルの戦績');
    expect(view.embeds).toEqual([]);
  });

  it('falls back to the StarRail text embed when the card render fails', async () => {
    const result: IvrmGameAccountsResult = {
      status: 'ok',
      action: 'progress',
      gameCode: 'starrail',
      uid: '800000002',
      progressStatus: 'ok',
      fetchedAt: '2026-11-16T01:15:00.000Z',
      succeededAt: '2026-11-16T01:15:00.000Z',
      hasProgress: true,
      progress: {
        gameCode: 'starrail',
        uid: '800000002',
        player: { nickname: 'いゔる。', level: 70 },
        stats: { chests: 123 },
        explorations: [],
        endgame: [],
      },
    };
    const view = await buildProgressViewReply(
      result,
      (async () => Buffer.from('genshin')) as never,
      (async () => {
        throw new Error('render failed');
      }) as never,
    );
    expect(view.files).toBeUndefined();
    expect(view.content).toBeUndefined();
    expect(JSON.stringify(view.embeds)).toContain('記録');
  });

  it('renders the ZZZ progress image card when a snapshot exists', async () => {
    const result: IvrmGameAccountsResult = {
      status: 'ok',
      action: 'progress',
      gameCode: 'zzz',
      uid: '1300123456',
      progressStatus: 'ok',
      fetchedAt: '2026-11-16T01:15:00.000Z',
      succeededAt: '2026-11-16T01:15:00.000Z',
      hasProgress: true,
      progress: {
        gameCode: 'zzz',
        uid: '1300123456',
        player: { nickname: null, level: null },
        stats: { activeDays: 320, interKnotReputation: 'インターノットレベル 55' },
        explorations: [],
        endgame: [],
      },
    };
    const renderGenshin = vi.fn(async () => Buffer.from('genshin'));
    const renderStarRail = vi.fn(async () => Buffer.from('starrail'));
    const renderZzz = vi.fn(async () => Buffer.from('zzz'));
    const view = await buildProgressViewReply(
      result,
      renderGenshin as never,
      renderStarRail as never,
      renderZzz as never,
    );
    expect(renderGenshin).not.toHaveBeenCalled();
    expect(renderStarRail).not.toHaveBeenCalled();
    expect(renderZzz).toHaveBeenCalledTimes(1);
    expect(view.files).toHaveLength(1);
    expect(view.files?.[0]?.name).toBe('zzz-progress-card.png');
    expect(view.content).toContain('ゼンレスゾーンゼロの戦績');
    expect(view.embeds).toEqual([]);
  });

  it('falls back to the ZZZ text embed when the card render fails', async () => {
    const result: IvrmGameAccountsResult = {
      status: 'ok',
      action: 'progress',
      gameCode: 'zzz',
      uid: '1300123456',
      progressStatus: 'ok',
      fetchedAt: '2026-11-16T01:15:00.000Z',
      succeededAt: '2026-11-16T01:15:00.000Z',
      hasProgress: true,
      progress: {
        gameCode: 'zzz',
        uid: '1300123456',
        player: { nickname: null, level: null },
        stats: { activeDays: 320, interKnotReputation: 'インターノットレベル 55' },
        explorations: [],
        endgame: [],
      },
    };
    const view = await buildProgressViewReply(
      result,
      (async () => Buffer.from('genshin')) as never,
      (async () => Buffer.from('starrail')) as never,
      (async () => {
        throw new Error('render failed');
      }) as never,
    );
    expect(view.files).toBeUndefined();
    expect(view.content).toBeUndefined();
    const embeds = JSON.stringify(view.embeds);
    expect(embeds).toContain('記録');
    expect(embeds).toContain('インターノットレベル 55');
  });

  it('forwards the invoker avatar URL to the progress card renderer (#1114)', async () => {
    const result: IvrmGameAccountsResult = {
      status: 'ok',
      action: 'progress',
      gameCode: 'genshin',
      uid: '812468719',
      progressStatus: 'ok',
      fetchedAt: '2026-11-16T01:15:00.000Z',
      succeededAt: '2026-11-16T01:15:00.000Z',
      hasProgress: true,
      progress: {
        gameCode: 'genshin',
        uid: '812468719',
        player: { nickname: 'いゔる。', level: 56 },
        stats: { totalChests: 2270 },
        explorations: [],
        endgame: [],
      },
    };
    const renderGenshin = vi.fn(async () => Buffer.from('genshin'));
    const avatarUrl = 'https://cdn.discordapp.com/avatars/223456789012345678/abcdef.png?size=128';
    const view = await buildProgressViewReply(
      result,
      renderGenshin as never,
      undefined,
      undefined,
      avatarUrl,
    );
    expect(renderGenshin).toHaveBeenCalledTimes(1);
    expect(renderGenshin).toHaveBeenCalledWith(expect.objectContaining({ avatarUrl }));
    expect(view.files).toHaveLength(1);
    expect(view.files?.[0]?.name).toBe('genshin-progress-card.png');
  });
});

const rankingEntryFixture = {
  rank: 1,
  memberName: '他の人',
  isSelf: false,
  characterId: '10000046',
  characterNameJa: '胡桃',
  score: 180.2,
  slot: null,
  rollsTotal: 12,
  fetchedAt: '2026-11-18T00:00:00.000Z',
};
const rankingResultFixture: IvrmGameAccountsResult = {
  status: 'ok',
  action: 'ranking',
  gameCode: 'genshin',
  axis: 'character',
  formula: 'cv',
  characterId: null,
  slot: null,
  limit: 10,
  populationSize: 2,
  viewerInPopulation: true,
  entries: [rankingEntryFixture],
  selfEntries: [],
  availableCharacters: [
    { characterId: '10000046', characterNameJa: '胡桃', memberCount: 1 },
    { characterId: '10000098', characterNameJa: 'クロリンデ', memberCount: 1 },
  ],
  availableSlots: ['flower', 'plume', 'sands', 'goblet', 'circlet'],
};
const rankingSelectionFixture = {
  axis: 'character' as const,
  characterId: null,
  slot: null,
  formula: 'cv' as const,
};

function makeRankingApi(cardFails = false) {
  return vi.fn(
    async (
      _guildId: string,
      _userId: string,
      input: GameAccountsRequestInput,
    ): Promise<IvrmGameAccountsResult> => {
      if (input.action === 'ranking') return rankingResultFixture;
      if (input.action === 'ranking_card') {
        if (cardFails) return { status: 'ranking-card-unavailable' };
        return {
          status: 'ok',
          action: 'ranking_card',
          gameCode: 'genshin',
          axis: 'character',
          formula: 'cv',
          characterId: null,
          slot: null,
          populationSize: 2,
          entryCount: 1,
          selfRank: null,
          png: tinyPng,
        };
      }
      throw new Error(`unexpected action: ${input.action}`);
    },
  ) as unknown as Api;
}

describe('ranking view with image card (#1402 S3)', () => {
  it('attaches the ranking card PNG next to the text embed and dropdowns', async () => {
    const api = makeRankingApi();
    const view = await buildRankingViewReply(
      guild,
      user,
      rankingResultFixture,
      rankingSelectionFixture,
      api,
    );

    expect(api).toHaveBeenCalledWith(guild, user, {
      action: 'ranking_card',
      gameCode: 'genshin',
      axis: 'character',
    });
    expect(view.files).toHaveLength(1);
    expect(view.files?.[0]?.name).toBe('ranking-card.png');
    expect(view.embeds).toHaveLength(1);
    expect(view.components).toHaveLength(2);
  });

  it('falls back to the text view (no file) when the card cannot be rendered', async () => {
    const api = makeRankingApi(true);
    const view = await buildRankingViewReply(
      guild,
      user,
      rankingResultFixture,
      rankingSelectionFixture,
      api,
    );

    expect(view.files).toBeUndefined();
    expect(view.embeds).toHaveLength(1);
    expect(view.components).toHaveLength(2);
  });
});

describe('ranking view (initial /game ranking)', () => {
  it('builds the axis dropdown plus the character filter dropdown', () => {
    const view = buildRankingView(user, rankingResultFixture, rankingSelectionFixture);
    expect(view.components).toHaveLength(2);
    const axisRow = view.components[0]?.toJSON();
    const charRow = view.components[1]?.toJSON();
    expect(axisRow?.components[0]?.custom_id).toBe(
      `game-accounts:ranking:axis:${user}:genshin:character:cv`,
    );
    expect(charRow?.components[0]?.custom_id).toBe(
      `game-accounts:ranking:char:${user}:genshin:character:cv`,
    );
    const charOptions = (
      charRow?.components[0] as { options: { value: string; default?: boolean }[] }
    ).options;
    expect(charOptions[0]?.value).toBe('__all__');
    expect(charOptions[0]?.default).toBe(true);
    expect(charOptions.map((option) => option.value)).toContain('10000046');
  });

  it('builds the formula dropdown under the formula axis', () => {
    const view = buildRankingView(user, rankingResultFixture, {
      axis: 'formula',
      characterId: null,
      slot: null,
      formula: 'rolls',
    });
    expect(view.components).toHaveLength(2);
    const formulaRow = view.components[1]?.toJSON();
    expect(formulaRow?.components[0]?.custom_id).toBe(
      `game-accounts:ranking:formula:${user}:genshin:formula:rolls`,
    );
  });
});

interface FakeRankingInteraction {
  calls: Array<{ method: string; options?: Record<string, unknown> }>;
  interaction: {
    guildId: string | null;
    user: { id: string };
    customId?: string;
    values?: string[];
    isButton(): boolean;
    isStringSelectMenu(): boolean;
    reply(options: { content: string; flags: number }): Promise<unknown>;
    deferUpdate(): Promise<unknown>;
    followUp(options: { content: string; flags: number }): Promise<unknown>;
    editReply(options: { embeds?: unknown; components?: unknown }): Promise<unknown>;
  };
}

function makeRankingInteraction(
  customId: string,
  values: string[],
  presserId: string,
  timeline: string[],
): FakeRankingInteraction {
  const calls: FakeRankingInteraction['calls'] = [];
  const interaction: FakeRankingInteraction['interaction'] = {
    guildId: guild,
    user: { id: presserId },
    customId,
    values,
    isButton: () => false,
    isStringSelectMenu: () => true,
    async reply(options) {
      timeline.push('reply');
      calls.push({ method: 'reply', options });
    },
    async deferUpdate() {
      timeline.push('deferUpdate');
      calls.push({ method: 'deferUpdate' });
    },
    async followUp(options) {
      timeline.push('followUp');
      calls.push({ method: 'followUp', options });
    },
    async editReply(options) {
      timeline.push('editReply');
      calls.push({ method: 'editReply', options });
    },
  };
  return { calls, interaction };
}

describe('game accounts ranking dropdowns', () => {
  it('re-reads the ranking for the view owner when anyone switches the axis', async () => {
    const timeline: string[] = [];
    const api = vi.fn(async () => rankingResultFixture) as unknown as Api;
    const fake = makeRankingInteraction(
      `game-accounts:ranking:axis:${user}:genshin:character:cv`,
      ['piece'],
      '999999999999999999',
      timeline,
    );
    await handleGameAccountsRankingSelect(makeContext(), fake.interaction, api);
    expect(api).toHaveBeenCalledWith(guild, user, {
      action: 'ranking',
      gameCode: 'genshin',
      axis: 'piece',
      limit: 10,
    });
    expect(timeline).toEqual(['deferUpdate', 'editReply']);
    const edit = fake.calls.find((call) => call.method === 'editReply');
    expect(edit?.options?.embeds).toHaveLength(1);
  });

  it('applies a character filter from the dropdown', async () => {
    const timeline: string[] = [];
    const api = vi.fn(async () => rankingResultFixture) as unknown as Api;
    const fake = makeRankingInteraction(
      `game-accounts:ranking:char:${user}:genshin:character:cv`,
      ['10000046'],
      user,
      timeline,
    );
    await handleGameAccountsRankingSelect(makeContext(), fake.interaction, api);
    expect(api).toHaveBeenCalledWith(guild, user, {
      action: 'ranking',
      gameCode: 'genshin',
      axis: 'character',
      characterId: '10000046',
      limit: 10,
    });
  });

  it('attaches the ranking card when anyone switches the axis', async () => {
    const timeline: string[] = [];
    const api = makeRankingApi();
    const fake = makeRankingInteraction(
      `game-accounts:ranking:axis:${user}:genshin:character:cv`,
      ['piece'],
      '999999999999999999',
      timeline,
    );
    await handleGameAccountsRankingSelect(makeContext(), fake.interaction, api);
    expect(api).toHaveBeenCalledWith(guild, user, {
      action: 'ranking',
      gameCode: 'genshin',
      axis: 'piece',
      limit: 10,
    });
    expect(api).toHaveBeenCalledWith(
      guild,
      user,
      {
        action: 'ranking_card',
        gameCode: 'genshin',
        axis: 'piece',
      },
      undefined,
      expect.any(Function),
    );
    expect(timeline).toEqual(['deferUpdate', 'editReply']);
    const edit = fake.calls.find((call) => call.method === 'editReply');
    expect((edit?.options?.files as unknown[])?.length).toBe(1);
  });

  it('clears the previous card attachment when the new card cannot be rendered', async () => {
    const timeline: string[] = [];
    const api = makeRankingApi(true);
    const fake = makeRankingInteraction(
      `game-accounts:ranking:axis:${user}:genshin:character:cv`,
      ['piece'],
      user,
      timeline,
    );
    await handleGameAccountsRankingSelect(makeContext(), fake.interaction, api);
    expect(timeline).toEqual(['deferUpdate', 'editReply']);
    const edit = fake.calls.find((call) => call.method === 'editReply');
    expect(edit?.options?.files).toBeUndefined();
    expect(edit?.options?.attachments).toEqual([]);
    expect(edit?.options?.embeds).toHaveLength(1);
  });

  it('rejects a second switch while one is in flight', async () => {
    const timeline: string[] = [];
    const gate = deferred<IvrmGameAccountsResult>();
    const api = vi.fn(() => gate.promise) as unknown as Api;
    const first = makeRankingInteraction(
      `game-accounts:ranking:axis:${user}:genshin:character:cv`,
      ['formula'],
      user,
      timeline,
    );
    const second = makeRankingInteraction(
      `game-accounts:ranking:axis:${user}:genshin:character:cv`,
      ['piece'],
      user,
      timeline,
    );
    const firstPromise = handleGameAccountsRankingSelect(makeContext(), first.interaction, api);
    await handleGameAccountsRankingSelect(makeContext(), second.interaction, api);
    const reply = second.calls.find((call) => call.method === 'reply');
    expect(reply?.options?.content).toContain('切り替え中');
    gate.resolve(rankingResultFixture);
    await firstPromise;
  });

  it('ignores malformed custom ids', async () => {
    const timeline: string[] = [];
    const api = vi.fn(async () => rankingResultFixture) as unknown as Api;
    const fake = makeRankingInteraction(
      'game-accounts:ranking:axis:bad',
      ['piece'],
      user,
      timeline,
    );
    await handleGameAccountsRankingSelect(makeContext(), fake.interaction, api);
    expect(api).not.toHaveBeenCalled();
    expect(fake.calls).toEqual([]);
  });

  it('resets the formula to the default when the axis changes', async () => {
    const timeline: string[] = [];
    const api = vi.fn(async () => rankingResultFixture) as unknown as Api;
    const fake = makeRankingInteraction(
      `game-accounts:ranking:axis:${user}:genshin:formula:rolls`,
      ['character'],
      user,
      timeline,
    );
    await handleGameAccountsRankingSelect(makeContext(), fake.interaction, api);
    expect(api).toHaveBeenCalledWith(guild, user, {
      action: 'ranking',
      gameCode: 'genshin',
      axis: 'character',
      limit: 10,
    });
    const edit = fake.calls.find((call) => call.method === 'editReply');
    const components = edit?.options?.components as { toJSON(): unknown }[];
    const axisRow = components[0]?.toJSON() as { components: { custom_id: string }[] };
    expect(axisRow.components[0]?.custom_id).toBe(
      `game-accounts:ranking:axis:${user}:genshin:character:cv`,
    );
  });

  it('keeps the public view untouched and notifies only the presser when a switch fails', async () => {
    const timeline: string[] = [];
    const api = vi.fn(async () => {
      throw new Error('down');
    }) as unknown as Api;
    const fake = makeRankingInteraction(
      `game-accounts:ranking:axis:${user}:genshin:character:cv`,
      ['piece'],
      user,
      timeline,
    );
    await handleGameAccountsRankingSelect(makeContext(), fake.interaction, api);
    expect(timeline).toEqual(['deferUpdate', 'followUp']);
    expect(fake.calls.find((call) => call.method === 'editReply')).toBeUndefined();
    const followUp = fake.calls.find((call) => call.method === 'followUp');
    expect(followUp?.options?.flags).toBe(64);
  });

  it('truncates dropdown labels longer than 100 characters', () => {
    const longName = 'あ'.repeat(101);
    const view = buildRankingView(
      user,
      {
        ...rankingResultFixture,
        availableCharacters: [
          { characterId: '10000046', characterNameJa: longName, memberCount: 1 },
        ],
      },
      rankingSelectionFixture,
    );
    const charRow = view.components[1]?.toJSON();
    const options = (charRow?.components[0] as { options: { label: string; value: string }[] })
      .options;
    const longOption = options.find((option) => option.value === '10000046');
    expect(longOption?.label.length).toBe(100);
    expect(longOption?.label.endsWith('…')).toBe(true);
  });
});

describe('score build-score controls (#3385 S6)', () => {
  const catalogue = [
    { id: 'genshin_atk_pct', labelJa: '攻撃%簡易', version: 1, family: 'jabrek' },
    { id: 'genshin_def_pct', labelJa: '防御%簡易', version: 1, family: 'jabrek' },
  ];
  const s6Result: ScoreResult = {
    ...scoreResult,
    buildScoreFormulas: catalogue,
    characters: scoreResult.characters.map((character, index) =>
      index === 0
        ? {
            ...character,
            buildScore: {
              kind: 'score',
              selection: {
                state: 'auto',
                formulaId: 'genshin_def_pct',
                version: 1,
                reason: 'role_profile',
                provisional: false,
              },
              settingsVersion: 2,
              formula: {
                id: 'genshin_def_pct',
                version: 1,
                labelJa: '防御%簡易',
                family: 'jabrek',
                sourceUrl: 'https://example.com/guide',
                descriptionJa: '防御%で評価する',
              },
              availableFormulaIds: ['genshin_atk_pct', 'genshin_def_pct'],
              total: 47.6,
              perPiece: [{ score: 7.3, contributions: [] }],
              scoredPieceCount: 1,
              historySupported: false,
            },
          }
        : character,
    ),
  };

  function makeS6Api() {
    return vi.fn(
      async (
        _guildId: string,
        _userId: string,
        input: GameAccountsRequestInput,
      ): Promise<IvrmGameAccountsResult> => {
        if (input.action === 'score') return s6Result;
        if (input.action === 'card') {
          return {
            status: 'ok',
            action: 'card',
            gameCode: 'genshin',
            uid: '812468719',
            fetchedAt: '2026-11-15T14:43:29.060Z',
            cards: [
              {
                characterId: input.characterId ?? '',
                name: null,
                score: null,
                png: tinyPng,
              },
            ],
          };
        }
        throw new Error(`unexpected action: ${input.action}`);
      },
    ) as unknown as ScoreApi;
  }

  it('adds the build select and view controls, and sends build keys to the card action', async () => {
    const api = makeS6Api();
    const view = await buildScoreViewReply(guild, user, s6Result, undefined, 'cv', api, {
      buildFormula: 'auto',
      view: 'card',
      mode: 'normal',
      buildIndex: 0,
      headline: 'build',
    });
    expect(api).toHaveBeenCalledWith(guild, user, {
      action: 'card',
      gameCode: 'genshin',
      characterId: '10000098',
      formula: 'cv',
      buildFormula: 'auto',
      buildScoreMode: 'normal',
    });
    const ids = componentsJson(view.components).flatMap((row) =>
      ((row.components as Array<Record<string, unknown>>) ?? []).map((c) => c.custom_id),
    );
    expect(
      ids.some((id) => typeof id === 'string' && id.startsWith('game-accounts:score-build:')),
    ).toBe(true);
    expect(
      ids.some((id) => typeof id === 'string' && id.startsWith('game-accounts:score-view:')),
    ).toBe(true);
    expect(JSON.stringify(view.embeds)).toContain('ビルドスコア 47.6');
  });

  it('shows the build select and view controls in the default state (#1295 H-1)', async () => {
    const api = makeS6Api();
    const view = await buildScoreViewReply(guild, user, s6Result, undefined, 'cv', api);
    // #3508: the card request carries the build-score keys even
    // in the default state, so the PNG draws the build score the
    // summary names (previously it kept the pre-S6 shape and drew
    // the CV score — the card/text mismatch Kanata reported).
    expect(api).toHaveBeenCalledWith(guild, user, {
      action: 'card',
      gameCode: 'genshin',
      characterId: '10000098',
      formula: 'cv',
      buildFormula: 'auto',
      buildScoreMode: 'normal',
    });
    const buttons = componentsJson(view.components).flatMap(rowButtons);
    // The character buttons keep their tokenless legacy ids; the
    // view-toggle buttons are additional rows from H-1.
    expect(
      buttons
        .map((button) => button.custom_id)
        .filter((id) => typeof id === 'string' && id.startsWith('game-accounts:score:')),
    ).toEqual([
      `game-accounts:score:${user}:genshin:10000098:cv`,
      `game-accounts:score:${user}:genshin:10000046:cv`,
    ]);
    const ids = componentsJson(view.components).flatMap((row) =>
      ((row.components as Array<Record<string, unknown>>) ?? []).map((c) => c.custom_id),
    );
    // The build-score formula select is visible from the first
    // reply, with tokenless (legacy-shaped) custom ids.
    expect(ids.some((id) => id === `game-accounts:score-build:${user}:genshin:10000098:cv`)).toBe(
      true,
    );
    expect(
      ids.some((id) => typeof id === 'string' && id.startsWith('game-accounts:score-view:')),
    ).toBe(true);
    // With the PNG card attached, the embed is the summary: the
    // build score and the selected formula, no per-piece detail.
    expect(view.files).toHaveLength(1);
    const embedJson = JSON.stringify(view.embeds);
    expect(embedJson).toContain('ビルドスコア 47.6');
    expect(embedJson).toContain('計算基準：');
    expect(embedJson).not.toContain('CV 34.9');
  });

  it('keeps the build select after a headline toggle returns the state to the default (#1295 H-1)', async () => {
    // Regression for the canary finding: the state token round-trip
    // itself was sound, but the old display gate dropped the extra
    // rows whenever the state returned to the default, so switching
    // the headline back to the legacy score made the build select
    // disappear. The token below is the build-headline state
    // (x0cn0b); since #3508 the headline button no longer toggles
    // (it converges to the build headline), and the build select
    // must still be there either way.
    const timeline: string[] = [];
    const api = makeS6Api();
    const { calls, interaction } = makeScoreInteraction('10000098', user, timeline);
    interaction.customId = `game-accounts:score-view:headline:${user}:genshin:10000098:cv:x0cn0b`;
    const withFollowUp = {
      ...interaction,
      async followUp(options: { content: string; flags: number }) {
        timeline.push('followUp');
        calls.push({ method: 'followUp', options });
      },
    };

    await handleGameAccountsScoreViewButton(makeContext(), withFollowUp as never, api);

    const edit = calls.filter((call) => call.method === 'editReply').at(-1);
    const ids = componentsJson(edit?.options?.components).flatMap((row) =>
      ((row.components as Array<Record<string, unknown>>) ?? []).map((c) => c.custom_id),
    );
    expect(ids.some((id) => id === `game-accounts:score-build:${user}:genshin:10000098:cv`)).toBe(
      true,
    );
  });

  it('stays within the five-row cap with six characters and a catalogue (#1295 H-1)', async () => {
    const api = makeS6Api();
    const sixScored: ScoreResult = {
      ...s6Result,
      characters: Array.from({ length: 6 }, (_, index) => ({
        ...s6Result.characters[0]!,
        id: `1000000${index}`,
        name: `キャラ${index}`,
      })),
    };
    const view = await buildScoreViewReply(guild, user, sixScored, undefined, 'cv', api);
    // 2 character rows + build select + view buttons (the legacy
    // select row is gone since #3508).
    expect(view.components).toHaveLength(4);
    const ids = componentsJson(view.components).flatMap((row) =>
      ((row.components as Array<Record<string, unknown>>) ?? []).map((c) => c.custom_id),
    );
    expect(
      ids.some((id) => typeof id === 'string' && id.startsWith('game-accounts:score-build:')),
    ).toBe(true);
  });

  it('re-reads with the selected build formula when the build dropdown changes', async () => {
    const timeline: string[] = [];
    const api = makeS6Api();
    const fake = makeScoreSelectInteraction('10000098', 'cv', ['genshin_def_pct'], user, timeline);
    fake.interaction.customId = `game-accounts:score-build:${user}:genshin:10000098:cv`;

    await handleGameAccountsScoreBuildSelect(makeContext(), fake.interaction, api);

    expect(api).toHaveBeenCalledWith(guild, user, {
      action: 'score',
      gameCode: 'genshin',
      buildFormula: 'genshin_def_pct',
    });
    expect(timeline).toEqual(['deferUpdate', 'editReply']);
  });

  it('switches to the detail view from the view button', async () => {
    const timeline: string[] = [];
    const api = makeS6Api();
    const { calls, interaction } = makeScoreInteraction('10000098', user, timeline);
    interaction.customId = `game-accounts:score-view:view:${user}:genshin:10000098:cv`;
    const withFollowUp = {
      ...interaction,
      async followUp(options: { content: string; flags: number }) {
        timeline.push('followUp');
        calls.push({ method: 'followUp', options });
      },
    };

    await handleGameAccountsScoreViewButton(makeContext(), withFollowUp as never, api);

    const edit = calls.filter((call) => call.method === 'editReply').at(-1);
    expect(JSON.stringify(edit?.options?.embeds)).toContain('表示：詳細');
  });

  // #1302 (S7 ext 3): the same build+mode carries an `any` and a
  // `signature` target profile; both must be selectable and the
  // cycle button must visit each of them.
  const variantTargetRow = {
    statId: 'critRate',
    targetBasis: 'final',
    unit: 'percent',
    comparator: 'gte',
    value: 60,
    valueHigh: null,
    sortOrder: 0,
    currentValue: 58.2,
    comparison: { status: 'short', diff: 1.8, diffUnit: 'pt' },
    source: {
      kind: 'guide',
      name: '攻略ガイド',
      url: null,
      timestamp: null,
      checkedOn: '2026-12-20',
    },
  };
  const anyVariantProfile = {
    buildId: 'b1',
    buildName: '標準ビルド',
    isDefaultBuild: true,
    mode: 'normal',
    weaponConditionKind: 'any',
    weaponId: '',
    weaponMatch: 'not_applicable',
    levelRequirement: null,
    conditionNote: null,
    weaponNotice: null,
    gameVersion: null,
    source: {
      kind: 'guide',
      name: '攻略ガイド',
      url: null,
      timestamp: null,
      checkedOn: '2026-12-20',
    },
    targets: [variantTargetRow],
  };
  const signatureVariantProfile = {
    ...anyVariantProfile,
    weaponConditionKind: 'signature',
    weaponMatch: 'unknown',
    levelRequirement: 'Lv.90以上',
    conditionNote: '戦闘中バフ込みの数値です（出典明記）',
    weaponNotice: null,
    source: { ...anyVariantProfile.source, name: 'モチーフ攻略ガイド' },
    targets: [
      { ...variantTargetRow, source: { ...variantTargetRow.source, name: 'モチーフ攻略ガイド' } },
    ],
  };
  const variantResult: ScoreResult = {
    ...s6Result,
    characters: s6Result.characters.map((character, index) =>
      index === 0
        ? { ...character, targetProfiles: [anyVariantProfile, signatureVariantProfile] }
        : character,
    ),
  };

  function makeVariantApi() {
    return vi.fn(
      async (
        _guildId: string,
        _userId: string,
        input: GameAccountsRequestInput,
      ): Promise<IvrmGameAccountsResult> => {
        if (input.action === 'score') return variantResult;
        throw new Error(`unexpected action: ${input.action}`);
      },
    ) as unknown as ScoreApi;
  }

  it('selects the signature variant by its weapon-condition value (#1302)', async () => {
    const timeline: string[] = [];
    const api = makeVariantApi();
    const fake = makeScoreSelectInteraction(
      '10000098',
      'cv',
      ['normal:b1:signature'],
      user,
      timeline,
    );
    fake.interaction.customId = `game-accounts:score-profile:${user}:genshin:10000098:cv`;

    await handleGameAccountsScoreProfileSelect(makeContext(), fake.interaction, api);

    const edit = fake.calls.filter((call) => call.method === 'editReply').at(-1);
    expect(JSON.stringify(edit?.options?.embeds)).toContain('モチーフ攻略ガイド');
    expect(JSON.stringify(edit?.options?.embeds)).toContain('戦闘中バフ込みの数値です（出典明記）');
    expect(JSON.stringify(edit?.options?.embeds)).toContain('Lv.90以上');
  });

  it('resolves a legacy profile value to the first build profile (#1302)', async () => {
    const timeline: string[] = [];
    const api = makeVariantApi();
    const fake = makeScoreSelectInteraction('10000098', 'cv', ['normal:b1'], user, timeline);
    fake.interaction.customId = `game-accounts:score-profile:${user}:genshin:10000098:cv`;

    await handleGameAccountsScoreProfileSelect(makeContext(), fake.interaction, api);

    const edit = fake.calls.filter((call) => call.method === 'editReply').at(-1);
    expect(edit).toBeDefined();
    expect(JSON.stringify(edit?.options?.embeds)).toContain('出典：攻略ガイド');
    expect(JSON.stringify(edit?.options?.embeds)).not.toContain('戦闘中バフ込み');
    expect(timeline).not.toContain('followUp');
  });

  it('cycles through both weapon variants and back (#1302)', async () => {
    const api = makeVariantApi();
    const pressBuild = async (token: string) => {
      const timeline: string[] = [];
      const { calls, interaction } = makeScoreInteraction('10000098', user, timeline);
      interaction.customId = `game-accounts:score-view:build:${user}:genshin:10000098:cv:${token}`;
      const withFollowUp = {
        ...interaction,
        async followUp(options: { content: string; flags: number }) {
          timeline.push('followUp');
          calls.push({ method: 'followUp', options });
        },
      };
      await handleGameAccountsScoreViewButton(makeContext(), withFollowUp as never, api);
      return calls.filter((call) => call.method === 'editReply').at(-1);
    };

    // buildIndex 1 (any) -> 2 (signature): the note appears.
    const toSignature = await pressBuild('x0dn1l');
    expect(JSON.stringify(toSignature?.options?.embeds)).toContain('戦闘中バフ込みの数値です');
    // buildIndex 2 (signature) -> wraps to 1 (any): the note is gone.
    const backToAny = await pressBuild('x0dn2l');
    expect(JSON.stringify(backToAny?.options?.embeds)).not.toContain('戦闘中バフ込み');
    expect(JSON.stringify(backToAny?.options?.embeds)).toContain('出典：攻略ガイド');
  });
});

describe('S8-HERTA: autocomplete, detail paging and abnormal cases (#1305)', () => {
  const catalogue = [
    {
      id: 'genshin.relicer.def',
      labelJa: '防御（固定値込み）',
      version: 1,
      family: 'relicer',
      sourceUrl: 'https://example.com/relicer',
      descriptionJa: '固定値も含めて評価する',
    },
    {
      id: 'genshin.relicer.atk',
      labelJa: '攻撃（固定値込み）',
      version: 1,
      family: 'relicer',
      sourceUrl: 'https://example.com/relicer',
      descriptionJa: '固定値も含めて評価する',
    },
  ];
  const acResult: ScoreResult = { ...scoreResult, buildScoreFormulas: catalogue };

  function makeAutocompleteInteraction(options: {
    game?: string | null;
    focusedValue?: string;
    subcommand?: string;
  }) {
    const responded: Array<Array<{ name: string; value: string }>> = [];
    const interaction = {
      guildId: guild,
      user: { id: user },
      commandName: 'game',
      isAutocomplete: () => true,
      options: {
        getSubcommand: () => options.subcommand ?? 'score',
        getFocused: () => ({ name: 'formula', value: options.focusedValue ?? '' }),
        getString: (name: string) =>
          name === 'game' ? (options.game === undefined ? 'genshin' : options.game) : null,
      },
      async respond(choices: Array<{ name: string; value: string }>) {
        responded.push(choices);
      },
    };
    return { interaction, responded };
  }

  it('answers formula autocomplete from the API catalogue for the chosen game', async () => {
    const api = vi.fn(async () => acResult) as unknown as ScoreApi;
    const { interaction, responded } = makeAutocompleteInteraction({ focusedValue: '防御' });
    await handleGameAccountsScoreAutocomplete(makeContext(), interaction as never, api);
    expect(responded).toEqual([
      [
        { name: '自動選択', value: 'auto' },
        { name: '防御（固定値込み）', value: 'genshin.relicer.def' },
      ],
    ]);
  });

  it('answers guidance only while no game is chosen, and nothing on API failure', async () => {
    const api = vi.fn(async () => acResult) as unknown as ScoreApi;
    const noGame = makeAutocompleteInteraction({ game: null });
    await handleGameAccountsScoreAutocomplete(makeContext(), noGame.interaction as never, api);
    expect(noGame.responded).toEqual([
      [{ name: 'ゲームを選ぶと計算基準の候補が表示されます', value: 'auto' }],
    ]);
    expect(api).not.toHaveBeenCalled();

    const failing = vi.fn(async () => {
      throw new Error('timeout');
    }) as unknown as ScoreApi;
    const failed = makeAutocompleteInteraction({});
    await handleGameAccountsScoreAutocomplete(makeContext(), failed.interaction as never, failing);
    expect(failed.responded).toEqual([[]]);
  });

  it('pages an overflowing detail and keeps the state on page switches', async () => {
    const longTargets = Array.from({ length: 30 }, (_, index) => ({
      statId: `stat${index}`,
      targetBasis: 'final',
      unit: 'percent',
      comparator: 'gte',
      value: 60,
      valueHigh: null,
      sortOrder: index,
      currentValue: 58.2,
      comparison: { status: 'short', diff: 1.8, diffUnit: 'pt' },
      source: {
        kind: 'guide',
        name: '攻略ガイド',
        url: null,
        timestamp: null,
        checkedOn: '2026-12-20',
      },
    }));
    const pagedResult: ScoreResult = {
      ...acResult,
      characters: scoreResult.characters.map((character, index) =>
        index === 0
          ? {
              ...character,
              buildScore: {
                kind: 'score',
                selection: {
                  state: 'auto',
                  formulaId: 'genshin.relicer.def',
                  version: 1,
                  reason: 'role_profile',
                  provisional: false,
                },
                settingsVersion: 2,
                formula: catalogue[0] as never,
                availableFormulaIds: ['genshin.relicer.def'],
                total: 47.6,
                perPiece: [{ score: 47.6, contributions: [] }],
                scoredPieceCount: 1,
                historySupported: false,
              },
              targetProfiles: [
                {
                  buildId: 'b1',
                  buildName: '標準ビルド',
                  isDefaultBuild: true,
                  mode: 'normal',
                  weaponConditionKind: 'any',
                  weaponId: '',
                  weaponMatch: 'not_applicable',
                  levelRequirement: null,
                  conditionNote: null,
                  weaponNotice: null,
                  gameVersion: null,
                  source: {
                    kind: 'guide',
                    name: '攻略ガイド',
                    url: null,
                    timestamp: null,
                    checkedOn: '2026-12-20',
                  },
                  targets: longTargets,
                },
              ],
            }
          : character,
      ),
    };
    const api = vi.fn(
      async (
        _guildId: string,
        _userId: string,
        input: GameAccountsRequestInput,
      ): Promise<IvrmGameAccountsResult> => {
        if (input.action === 'score') return pagedResult;
        throw new Error(`unexpected action: ${input.action}`);
      },
    ) as unknown as ScoreApi;
    const detailState = {
      buildFormula: 'auto',
      view: 'detail' as const,
      mode: 'normal' as const,
      buildIndex: 0,
      headline: 'build' as const,
    };
    const view = await buildScoreViewReply(
      guild,
      user,
      pagedResult,
      undefined,
      'cv',
      api,
      detailState,
    );
    expect(JSON.stringify(view.embeds)).toContain('ページ 1 /');
    const ids = componentsJson(view.components).flatMap((row) =>
      ((row.components as Array<Record<string, unknown>>) ?? []).map((c) => c.custom_id),
    );
    const nextId = ids.find(
      (id) => typeof id === 'string' && id.includes(':page:') && id.endsWith(':1'),
    );
    expect(nextId).toBeTruthy();

    // Pressing 次へ re-reads the score and shows page 2 with the
    // same state token (character / formula / mode / build kept).
    const timeline: string[] = [];
    const { calls, interaction } = makeScoreInteraction('10000098', user, timeline);
    interaction.customId = nextId as string;
    const withFollowUp = {
      ...interaction,
      async followUp(options: { content: string; flags: number }) {
        timeline.push('followUp');
        calls.push({ method: 'followUp', options });
      },
    };
    await handleGameAccountsScoreViewButton(makeContext(), withFollowUp as never, api);
    const edit = calls.filter((call) => call.method === 'editReply').at(-1);
    expect(JSON.stringify(edit?.options?.embeds)).toContain('ページ 2 /');
  });

  it('leaves the message untouched when the interaction acknowledgement has expired', async () => {
    const api = vi.fn(async () => acResult) as unknown as ScoreApi;
    const timeline: string[] = [];
    const { calls, interaction } = makeScoreInteraction('10000098', user, timeline);
    interaction.customId = `game-accounts:score-view:view:${user}:genshin:10000098:cv`;
    const expired = {
      ...interaction,
      async deferUpdate() {
        throw new Error('Unknown interaction');
      },
      async followUp(options: { content: string; flags: number }) {
        calls.push({ method: 'followUp', options });
      },
    };
    await handleGameAccountsScoreViewButton(makeContext(), expired as never, api);
    expect(calls.some((call) => call.method === 'editReply')).toBe(false);
    expect(api).not.toHaveBeenCalled();
  });

  it('notifies only the presser when the selected profile no longer exists', async () => {
    // The build cycle button on a character whose target profiles
    // were deleted since the message was posted resolves to no
    // next state: the public message stays as-is.
    const api = vi.fn(async () => acResult) as unknown as ScoreApi;
    const timeline: string[] = [];
    const { calls, interaction } = makeScoreInteraction('10000098', user, timeline);
    interaction.customId = `game-accounts:score-view:build:${user}:genshin:10000098:cv:x0dh0l`;
    const withFollowUp = {
      ...interaction,
      async followUp(options: { content: string; flags: number }) {
        timeline.push('followUp');
        calls.push({ method: 'followUp', options });
      },
    };
    await handleGameAccountsScoreViewButton(makeContext(), withFollowUp as never, api);
    expect(calls.some((call) => call.method === 'editReply')).toBe(false);
    const followUp = calls.find((call) => call.method === 'followUp');
    expect(followUp?.options?.content).toContain('その選択肢は現在利用できません');
  });
});
