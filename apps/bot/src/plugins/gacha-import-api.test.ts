import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  buildGachaImportApiRequest,
  buildGachaImportLinkMessage,
  buildGachaImportRelinkMessage,
  buildGachaImportSummaryEmbed,
  fetchGachaImport,
  GACHA_IMPORT_PATH,
  parseGachaImportResponse,
  type GachaImportResult,
} from './gacha-import-api.js';

const config = { apiBaseUrl: 'https://api.example.test', secret: 'test-secret' };
const input = { discordUserId: '223456789012345678', guildId: '123456789012345678' };

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('buildGachaImportApiRequest', () => {
  it('signs the request exactly like the troll/store Bot APIs', () => {
    const request = buildGachaImportApiRequest(
      config,
      { ...input, gameCode: 'genshin' },
      { timestamp: '1766000000000', eventId: 'gi-test-event' },
    );
    expect(request.url).toBe(`https://api.example.test${GACHA_IMPORT_PATH}`);
    expect(request.init.method).toBe('POST');
    const body = JSON.stringify({ ...input, gameCode: 'genshin' });
    expect(request.init.body).toBe(body);
    const expected = createHmac('sha256', config.secret)
      .update(`1766000000000.gi-test-event.POST.${GACHA_IMPORT_PATH}.${body}`)
      .digest('hex');
    expect(request.init.headers['X-IVRM-Signature']).toBe(expected);
    expect(request.init.headers['X-IVRM-Timestamp']).toBe('1766000000000');
    expect(request.init.headers['X-IVRM-Event-Id']).toBe('gi-test-event');
  });
});

describe('parseGachaImportResponse', () => {
  it('parses an imported result', () => {
    expect(
      parseGachaImportResponse({
        status: 'ok',
        gameCode: 'zzz',
        importStatus: 'ok',
        addedCount: 3,
        fetchedCount: 9,
        backfillComplete: false,
      }),
    ).toEqual({
      status: 'imported',
      gameCode: 'zzz',
      importStatus: 'ok',
      addedCount: 3,
      fetchedCount: 9,
      backfillComplete: false,
    });
  });

  it('parses the guidance states', () => {
    expect(parseGachaImportResponse({ status: 'ok', state: 'credential_not_registered' })).toEqual({
      status: 'credential_not_registered',
    });
    expect(parseGachaImportResponse({ status: 'ok', state: 'credential_expired' })).toEqual({
      status: 'credential_expired',
    });
    expect(
      parseGachaImportResponse({ status: 'ok', state: 'account_not_found', gameCode: 'genshin' }),
    ).toEqual({ status: 'account_not_found', gameCode: 'genshin' });
    expect(
      parseGachaImportResponse({ status: 'ok', state: 'auto_unsupported', gameCode: 'starrail' }),
    ).toEqual({ status: 'auto_unsupported', gameCode: 'starrail' });
  });

  it('rejects malformed payloads', () => {
    expect(parseGachaImportResponse(null)).toBeNull();
    expect(parseGachaImportResponse({ status: 'error' })).toBeNull();
    expect(parseGachaImportResponse({ status: 'ok', state: 'unknown_state' })).toBeNull();
    expect(
      parseGachaImportResponse({ status: 'ok', state: 'account_not_found', gameCode: 'wuwa' }),
    ).toBeNull();
    expect(
      parseGachaImportResponse({
        status: 'ok',
        gameCode: 'genshin',
        importStatus: 'ok',
        addedCount: '3',
        fetchedCount: 9,
        backfillComplete: true,
      }),
    ).toBeNull();
  });
});

describe('fetchGachaImport', () => {
  it('returns the parsed result on 200', async () => {
    const fetcher = vi.fn(async () =>
      jsonResponse(200, {
        status: 'ok',
        gameCode: 'genshin',
        importStatus: 'partial',
        addedCount: 40,
        fetchedCount: 120,
        backfillComplete: false,
      }),
    ) as unknown as typeof fetch;
    const result = await fetchGachaImport(config, { ...input, gameCode: 'genshin' }, fetcher);
    expect(result.status).toBe('imported');
  });

  it('maps the disabled and member_not_found 404s to dedicated states', async () => {
    const disabled = vi.fn(async () =>
      jsonResponse(404, {
        status: 'error',
        error: 'gacha_import_disabled',
        code: 'gacha_import_disabled',
      }),
    ) as unknown as typeof fetch;
    expect(await fetchGachaImport(config, { ...input, gameCode: 'genshin' }, disabled)).toEqual({
      status: 'disabled',
    });
    const missing = vi.fn(async () =>
      jsonResponse(404, { status: 'error', error: 'member_not_found', code: 'member_not_found' }),
    ) as unknown as typeof fetch;
    expect(await fetchGachaImport(config, { ...input, gameCode: 'genshin' }, missing)).toEqual({
      status: 'member_not_found',
    });
  });

  it('fails soft on network errors and invalid payloads', async () => {
    const broken = vi.fn(async () => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    const failed = await fetchGachaImport(config, { ...input, gameCode: 'zzz' }, broken);
    expect(failed.status).toBe('unavailable');
    const invalid = vi.fn(async () =>
      jsonResponse(200, { status: 'ok' }),
    ) as unknown as typeof fetch;
    const invalidResult = await fetchGachaImport(config, { ...input, gameCode: 'zzz' }, invalid);
    expect(invalidResult.status).toBe('unavailable');
  });
});

describe('guidance messages', () => {
  it('the relink message carries what happened, what to do, and a direct link', () => {
    const message = buildGachaImportRelinkMessage();
    const embed = message.embeds[0]!.toJSON();
    expect(embed.title).toContain('有効期限');
    expect(embed.description).toContain('登録し直してください');
    const components = message.components.map((row) => row.toJSON());
    const buttons = components.flatMap((row) => row.components ?? []);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toMatchObject({ style: 5, url: 'https://member.ivrm.jp/profile' });
  });

  it('the link message points at the portal profile too', () => {
    const message = buildGachaImportLinkMessage();
    const buttons = message.components
      .map((row) => row.toJSON())
      .flatMap((row) => row.components ?? []);
    expect(buttons[0]).toMatchObject({ style: 5, url: 'https://member.ivrm.jp/profile' });
  });

  it('the summary embed renders per-title lines and the starrail paste guidance', () => {
    const results: GachaImportResult[] = [
      {
        status: 'imported',
        gameCode: 'genshin',
        importStatus: 'ok',
        addedCount: 5,
        fetchedCount: 12,
        backfillComplete: true,
      },
      { status: 'auto_unsupported', gameCode: 'starrail' },
      { status: 'account_not_found', gameCode: 'zzz' },
    ];
    const message = buildGachaImportSummaryEmbed(results);
    const embed = message.embeds[0]!.toJSON();
    expect(embed.description).toContain('原神: 12件取り込みました（新しく5件）');
    expect(embed.description).toContain('崩壊：スターレイル: Discordからは取り込めません');
    expect(embed.description).toContain('ゼンレスゾーンゼロ: ゲームアカウントが未登録です');
    const buttons = message.components
      .map((row) => row.toJSON())
      .flatMap((row) => row.components ?? []);
    expect(buttons[0]).toMatchObject({ style: 5, url: 'https://member.ivrm.jp/games/hsr' });
  });
});
