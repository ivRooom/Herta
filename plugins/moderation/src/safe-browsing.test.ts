import { describe, expect, it, vi } from 'vitest';
import { normalizeModerationConfig } from './config.js';
import type { AutomaticModerationMessageSnapshot } from './detection.js';
import {
  SAFE_BROWSING_API_KEY_ENV,
  SAFE_BROWSING_THREAT_TYPES,
  SafeBrowsingError,
  createSafeBrowsingClient,
  createSafeBrowsingClientFromEnv,
  evaluateSafeBrowsingFindings,
  extractUrls,
  hashSafeBrowsingUrl,
  resolveSafeBrowsingApiKey,
  safeBrowsingUrlDomain,
  type SafeBrowsingClient,
  type SafeBrowsingFetch,
} from './safe-browsing.js';

const MALICIOUS_URL = 'https://evil.example.com/phish';
const SAFE_URL = 'https://example.com/safe';

function message(
  overrides: Partial<AutomaticModerationMessageSnapshot> = {},
): AutomaticModerationMessageSnapshot {
  return {
    guildId: '100',
    channelId: '200',
    userId: '300',
    roleIds: [],
    content: `見て ${MALICIOUS_URL}`,
    mentionCount: 0,
    createdAtMs: 1_000,
    ...overrides,
  };
}

function enabledConfig(overrides: Record<string, unknown> = {}) {
  return normalizeModerationConfig({
    automaticMode: 'observe',
    autoSafeBrowsingEnabled: true,
    ...overrides,
  });
}

function fetchReturning(payload: unknown, status = 200): SafeBrowsingFetch {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  })) as unknown as SafeBrowsingFetch;
}

function matchPayload(url: string, threatType = 'SOCIAL_ENGINEERING') {
  return { matches: [{ threatType, platformType: 'ANY_PLATFORM', threat: { url } }] };
}

describe('Safe Browsing URL抽出', () => {
  it('http/https URLを抽出し重複を除く', () => {
    expect(extractUrls(`a ${SAFE_URL} b ${SAFE_URL} c http://foo.example.org/x`)).toEqual([
      SAFE_URL,
      'http://foo.example.org/x',
    ]);
  });

  it('末尾の句読点を落とし、URLでない文字列を拾わない', () => {
    expect(extractUrls(`これ見て。${SAFE_URL}。`)).toEqual([SAFE_URL]);
    expect(extractUrls('URLなし example.com だけ')).toEqual([]);
    expect(extractUrls('')).toEqual([]);
  });

  it('長い敵対的入力でも線形スキャンで破綻せず抽出できる', () => {
    // スキーム未完成の繰り返し＋終端しない長いURL＋末尾句読点の長い連続。
    // 正規表現のバックトラックでは多項式時間になり得る形を、線形時間で処理できることを示す。
    const adversarial =
      'http:/'.repeat(20_000) +
      ` https://example.com/${'a'.repeat(100_000)}` +
      '.'.repeat(50_000) +
      ` ${SAFE_URL}`;
    const startedAt = Date.now();
    const urls = extractUrls(adversarial);
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(urls).toEqual([`https://example.com/${'a'.repeat(100_000)}`, SAFE_URL]);

    // スキームだけが大量に並ぶ入力でも URL は抽出されない
    expect(extractUrls('https://'.repeat(20_000))).toEqual([]);
    // 大文字スキームも従来どおり（正規表現の i フラグ相当）抽出する
    expect(extractUrls(`HTTPS://EXAMPLE.COM/Path ${SAFE_URL}`)).toEqual([
      'HTTPS://EXAMPLE.COM/Path',
      SAFE_URL,
    ]);
  });

  it('ドメインとハッシュの記録用ヘルパーはURL全文を含まない形で安定する', () => {
    expect(safeBrowsingUrlDomain(MALICIOUS_URL)).toBe('evil.example.com');
    expect(safeBrowsingUrlDomain('not a url')).toBeNull();
    expect(hashSafeBrowsingUrl(MALICIOUS_URL)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashSafeBrowsingUrl(MALICIOUS_URL)).toBe(hashSafeBrowsingUrl(MALICIOUS_URL));
    expect(hashSafeBrowsingUrl(MALICIOUS_URL)).not.toContain('evil');
  });
});

describe('Safe Browsing APIキー解決', () => {
  it('env未設定・空白ならキーなしとして扱う', () => {
    expect(resolveSafeBrowsingApiKey({})).toBeNull();
    expect(resolveSafeBrowsingApiKey({ [SAFE_BROWSING_API_KEY_ENV]: '  ' })).toBeNull();
    expect(resolveSafeBrowsingApiKey({ [SAFE_BROWSING_API_KEY_ENV]: ' key ' })).toBe('key');
    expect(createSafeBrowsingClientFromEnv({})).toBeNull();
    expect(createSafeBrowsingClient({ apiKey: ' ' })).toBeNull();
  });
});

describe('Safe Browsing クライアント', () => {
  it('threatMatches:findへ4種のthreat typeとURLを送り一致を返す', async () => {
    const fetchFn = fetchReturning(matchPayload(MALICIOUS_URL));
    const client = createSafeBrowsingClient({ apiKey: 'test-key', fetchFn });
    expect(client).not.toBeNull();

    const matches = await client!.findThreatMatches([MALICIOUS_URL, SAFE_URL]);

    expect(matches).toEqual([{ url: MALICIOUS_URL, threatType: 'SOCIAL_ENGINEERING' }]);
    const [endpoint, init] = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      { body: string },
    ];
    expect(endpoint).toContain('https://safebrowsing.googleapis.com/v4/threatMatches:find');
    expect(endpoint).toContain('key=test-key');
    const body = JSON.parse(init.body) as {
      threatInfo: { threatTypes: string[]; threatEntries: Array<{ url: string }> };
    };
    expect(body.threatInfo.threatTypes).toEqual([...SAFE_BROWSING_THREAT_TYPES]);
    expect(body.threatInfo.threatEntries).toEqual([{ url: MALICIOUS_URL }, { url: SAFE_URL }]);
  });

  it('一致がなければ空を返し、同一URLの再照合はキャッシュでAPIを呼ばない', async () => {
    const fetchFn = fetchReturning({});
    const client = createSafeBrowsingClient({ apiKey: 'test-key', fetchFn });

    await expect(client!.findThreatMatches([SAFE_URL])).resolves.toEqual([]);
    await expect(client!.findThreatMatches([SAFE_URL])).resolves.toEqual([]);
    await expect(client!.findThreatMatches([])).resolves.toEqual([]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('悪性URLの照合結果もキャッシュし、TTL経過後は再照合する', async () => {
    let now = 1_000_000;
    const fetchFn = fetchReturning(matchPayload(MALICIOUS_URL, 'MALWARE'));
    const client = createSafeBrowsingClient({
      apiKey: 'test-key',
      fetchFn,
      cacheTtlMs: 1_000,
      now: () => now,
    });

    await client!.findThreatMatches([MALICIOUS_URL]);
    await client!.findThreatMatches([MALICIOUS_URL]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    now += 1_001;
    await client!.findThreatMatches([MALICIOUS_URL]);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('HTTPエラーはSafeBrowsingErrorとして失敗させる', async () => {
    const client = createSafeBrowsingClient({
      apiKey: 'test-key',
      fetchFn: fetchReturning({ error: { status: 'RESOURCE_EXHAUSTED' } }, 429),
    });
    await expect(client!.findThreatMatches([MALICIOUS_URL])).rejects.toBeInstanceOf(
      SafeBrowsingError,
    );
  });
});

describe('Safe Browsing 検知 (fail-soft)', () => {
  it('悪性URLで url_malicious finding を発行する', async () => {
    const client: SafeBrowsingClient = {
      findThreatMatches: vi.fn(async () => [
        { url: MALICIOUS_URL, threatType: 'SOCIAL_ENGINEERING' },
      ]),
    };

    const findings = await evaluateSafeBrowsingFindings({
      message: message(),
      config: enabledConfig(),
      client,
    });

    expect(findings).toEqual([
      { kind: 'url_malicious', messageLength: message().content.length, observedCount: 1 },
    ]);
  });

  it('設定OFFならAPIを呼ばない', async () => {
    const client: SafeBrowsingClient = { findThreatMatches: vi.fn(async () => []) };

    const findings = await evaluateSafeBrowsingFindings({
      message: message(),
      config: normalizeModerationConfig({ automaticMode: 'observe' }),
      client,
    });

    expect(findings).toEqual([]);
    expect(client.findThreatMatches).not.toHaveBeenCalled();
  });

  it('APIキー未設定 (client=null) なら検知なしで他処理に影響しない', async () => {
    const findings = await evaluateSafeBrowsingFindings({
      message: message(),
      config: enabledConfig(),
      client: null,
    });
    expect(findings).toEqual([]);
  });

  it('URLを含まないメッセージではAPIを呼ばない', async () => {
    const client: SafeBrowsingClient = { findThreatMatches: vi.fn(async () => []) };

    const findings = await evaluateSafeBrowsingFindings({
      message: message({ content: 'URLなしの本文' }),
      config: enabledConfig(),
      client,
    });

    expect(findings).toEqual([]);
    expect(client.findThreatMatches).not.toHaveBeenCalled();
  });

  it('照合エラー・タイムアウト時は検知なしとして扱い onError へ通知する', async () => {
    const onError = vi.fn();
    const failing: SafeBrowsingClient = {
      findThreatMatches: vi.fn(async () => {
        throw new SafeBrowsingError('timeout');
      }),
    };

    const findings = await evaluateSafeBrowsingFindings({
      message: message(),
      config: enabledConfig(),
      client: failing,
      onError,
    });

    expect(findings).toEqual([]);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('除外ユーザー・チャンネルではAPIを呼ばない', async () => {
    const client: SafeBrowsingClient = { findThreatMatches: vi.fn(async () => []) };

    const byUser = await evaluateSafeBrowsingFindings({
      message: message(),
      config: enabledConfig({ autoExemptUserIds: ['300'] }),
      client,
    });
    const byChannel = await evaluateSafeBrowsingFindings({
      message: message(),
      config: enabledConfig({ autoExemptChannelIds: ['200'] }),
      client,
    });

    expect(byUser).toEqual([]);
    expect(byChannel).toEqual([]);
    expect(client.findThreatMatches).not.toHaveBeenCalled();
  });
});
