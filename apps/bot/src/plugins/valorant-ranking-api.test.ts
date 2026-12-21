import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildValorantRankingApiRequest,
  buildValorantRankingEmbeds,
  fetchValorantRanking,
  parseValorantRankingResponse,
  VALORANT_RANKING_PATH,
  type ValorantRankingBoardView,
} from './valorant-ranking-api.js';

const config = { apiBaseUrl: 'https://api.example.test', secret: 'test-secret' };

function sampleBoard(): ValorantRankingBoardView {
  return {
    metric: { key: 'valorant_kills', label: 'キル数', days: 90 },
    metrics: [
      { key: 'valorant_kills', label: 'キル数', available: true },
      { key: 'valorant_winrate', label: '勝率', available: true },
    ],
    populationSize: 12,
    rankedCount: 12,
    entries: [
      {
        rank: 1,
        memberName: 'プレイヤー01',
        value: 300,
        displayValue: '300',
        detail: null,
        details: [
          { label: '平均KDA', value: '3.50', iconUrl: null },
          { label: '最高KDA', value: '5.25', iconUrl: null },
        ],
        isSelf: false,
      },
      {
        rank: 2,
        memberName: 'プレイヤー02',
        value: 280,
        displayValue: '280',
        detail: null,
        details: [],
        isSelf: false,
      },
    ],
    self: {
      rank: 11,
      memberName: '呼び出し主',
      value: 100,
      displayValue: '100',
      detail: null,
      details: [{ label: '平均KDA', value: '1.50', iconUrl: null }],
      isSelf: true,
    },
  };
}

function okResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function boardJson(board: ValorantRankingBoardView): Record<string, unknown> {
  return { status: 'ok', game: 'valorant', ...board };
}

describe('buildValorantRankingApiRequest', () => {
  it('signs the request in the troll Bot API format', () => {
    const request = buildValorantRankingApiRequest(
      config,
      { discordUserId: 'user-1', guildId: 'guild-1' },
      { timestamp: '1700000000000', eventId: 'vr-fixed' },
    );
    expect(request.url).toBe(`https://api.example.test${VALORANT_RANKING_PATH}`);
    expect(request.init.method).toBe('POST');
    const body = JSON.stringify({ discordUserId: 'user-1', guildId: 'guild-1' });
    expect(request.init.body).toBe(body);
    const expected = createHmac('sha256', 'test-secret')
      .update(`1700000000000.vr-fixed.POST.${VALORANT_RANKING_PATH}.${body}`)
      .digest('hex');
    expect(request.init.headers['X-IVRM-Signature']).toBe(expected);
    expect(request.init.headers['X-IVRM-Timestamp']).toBe('1700000000000');
    expect(request.init.headers['X-IVRM-Event-Id']).toBe('vr-fixed');
  });

  it('includes metric and days only when given', () => {
    const request = buildValorantRankingApiRequest(
      config,
      { discordUserId: 'user-1', guildId: 'guild-1', metric: 'valorant_win_streak', days: 30 },
      { timestamp: '1700000000000', eventId: 'vr-fixed' },
    );
    expect(JSON.parse(request.init.body)).toEqual({
      discordUserId: 'user-1',
      guildId: 'guild-1',
      metric: 'valorant_win_streak',
      days: 30,
    });
  });
});

describe('parseValorantRankingResponse', () => {
  it('accepts a full board', () => {
    const board = parseValorantRankingResponse(boardJson(sampleBoard()));
    expect(board).not.toBeNull();
    expect(board!.entries).toHaveLength(2);
    expect(board!.self?.rank).toBe(11);
    expect(board!.metric).toEqual({ key: 'valorant_kills', label: 'キル数', days: 90 });
  });

  it('accepts the empty board (metric null, no entries)', () => {
    const board = parseValorantRankingResponse({
      status: 'ok',
      game: 'valorant',
      metric: null,
      metrics: [{ key: 'valorant_kills', label: 'キル数', available: false }],
      populationSize: 0,
      rankedCount: 0,
      entries: [],
      self: null,
    });
    expect(board).not.toBeNull();
    expect(board!.metric).toBeNull();
    expect(board!.entries).toEqual([]);
    expect(board!.self).toBeNull();
  });

  it('rejects malformed payloads', () => {
    expect(parseValorantRankingResponse(null)).toBeNull();
    expect(parseValorantRankingResponse({ status: 'error' })).toBeNull();
    expect(
      parseValorantRankingResponse({ ...boardJson(sampleBoard()), game: 'genshin' }),
    ).toBeNull();
    expect(
      parseValorantRankingResponse({
        ...boardJson(sampleBoard()),
        entries: [{ rank: '1' }],
      }),
    ).toBeNull();
    expect(
      parseValorantRankingResponse({ ...boardJson(sampleBoard()), self: { rank: 1 } }),
    ).toBeNull();
  });
});

describe('fetchValorantRanking', () => {
  it('returns the board on 200', async () => {
    const fetcher = async () => okResponse(boardJson(sampleBoard()));
    const result = await fetchValorantRanking(
      config,
      { discordUserId: 'user-1', guildId: 'guild-1' },
      fetcher as typeof fetch,
    );
    expect(result.status).toBe('ok');
    if (result.status === 'ok') expect(result.board.rankedCount).toBe(12);
  });

  it('maps the disabled and member_not_found 404s to their states', async () => {
    const disabled = await fetchValorantRanking(
      config,
      { discordUserId: 'user-1', guildId: 'guild-1' },
      (async () =>
        okResponse({ status: 'error', code: 'valorant_store_disabled' }, 404)) as typeof fetch,
    );
    expect(disabled.status).toBe('disabled');
    const missing = await fetchValorantRanking(
      config,
      { discordUserId: 'user-1', guildId: 'guild-1' },
      (async () => okResponse({ status: 'error', code: 'member_not_found' }, 404)) as typeof fetch,
    );
    expect(missing.status).toBe('member_not_found');
  });

  it('rounds other failures into unavailable without throwing', async () => {
    const failing = await fetchValorantRanking(
      config,
      { discordUserId: 'user-1', guildId: 'guild-1' },
      (async () => {
        throw new Error('network down');
      }) as unknown as typeof fetch,
    );
    expect(failing).toEqual({ status: 'unavailable', httpStatus: 0, code: null });
    const invalid = await fetchValorantRanking(
      config,
      { discordUserId: 'user-1', guildId: 'guild-1' },
      (async () => okResponse({ status: 'ok', game: 'valorant' })) as typeof fetch,
    );
    expect(invalid.status).toBe('unavailable');
    if (invalid.status === 'unavailable') expect(invalid.code).toBe('invalid_response');
  });
});

describe('buildValorantRankingEmbeds', () => {
  it('renders the Top entries with details, the self rank outside the Top 10, and the note', () => {
    const embeds = buildValorantRankingEmbeds(sampleBoard());
    expect(embeds).toHaveLength(1);
    const data = embeds[0]!.data;
    expect(data.title).toBe('VALORANT ランキング — キル数');
    const description = data.description ?? '';
    expect(description).toContain('過去90日・コンペティティブ');
    expect(description).toContain('1. **プレイヤー01** — 300');
    expect(description).toContain('平均KDA 3.50 ・ 最高KDA 5.25');
    expect(description).toContain('11. **呼び出し主** — 100（あなた）');
    expect(description).toContain('（全12人中 Top 2 を表示）');
    expect(data.footer?.text).toBe('対象はストア連携済みメンバーのみです');
  });

  it('marks the caller inside the Top 10 instead of repeating them at the end', () => {
    const board = sampleBoard();
    board.entries[1] = { ...board.entries[1]!, isSelf: true, memberName: '呼び出し主' };
    board.self = board.entries[1]!;
    const description = buildValorantRankingEmbeds(board)[0]!.data.description ?? '';
    expect(description).toContain('2. **呼び出し主** — 280（あなた）');
    expect(description).not.toContain('11.');
  });

  it('renders the no-data guidance for an empty board', () => {
    const board: ValorantRankingBoardView = {
      metric: null,
      metrics: [],
      populationSize: 0,
      rankedCount: 0,
      entries: [],
      self: null,
    };
    const data = buildValorantRankingEmbeds(board)[0]!.data;
    expect(data.title).toBe('VALORANT ランキング');
    expect(data.description).toContain('まだランキングデータがありません');
    expect(data.description).toContain('https://member.ivrm.jp/games/valorant');
    expect(data.footer?.text).toBe('対象はストア連携済みメンバーのみです');
  });

  it('escapes markdown in member names', () => {
    const board = sampleBoard();
    board.entries[0] = { ...board.entries[0]!, memberName: '**悪意**' };
    const description = buildValorantRankingEmbeds(board)[0]!.data.description ?? '';
    expect(description).not.toContain('**悪意** — ');
    expect(description).toContain('\\*\\*悪意\\*\\*');
  });
});
