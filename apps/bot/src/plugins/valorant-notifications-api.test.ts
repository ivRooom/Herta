import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  ackValorantStoreAnnouncement,
  ackValorantStoreNotification,
  buildValorantNightMarketAnnouncementMessage,
  buildValorantNightMarketAnnounceButton,
  buildValorantNotificationMessages,
  buildValorantNotificationsApiRequest,
  buildValorantNotifySettingsMessage,
  claimValorantStoreAnnouncement,
  claimValorantStoreNotifications,
  failValorantStoreAnnouncement,
  failValorantStoreNotification,
  fetchValorantNotificationSettings,
  formatValorantStoreDateLabel,
  parseValorantAnnouncementClaimResponse,
  parseValorantNotificationClaimResponse,
  parseValorantNotifyComponent,
  runValorantAnnouncementCycle,
  runValorantNotificationCycle,
  updateValorantNotificationSettings,
  ValorantNotificationPermanentPostError,
  VALORANT_ANNOUNCEMENTS_ACK_PATH,
  VALORANT_ANNOUNCEMENTS_CLAIM_PATH,
  VALORANT_ANNOUNCEMENTS_FAIL_PATH,
  VALORANT_NIGHT_MARKET_ANNOUNCE_BUTTON_PREFIX,
  VALORANT_NOTIFICATIONS_ACK_PATH,
  VALORANT_NOTIFICATIONS_CLAIM_PATH,
  VALORANT_NOTIFICATIONS_FAIL_PATH,
  VALORANT_NOTIFICATION_SETTINGS_GET_PATH,
  VALORANT_NOTIFICATION_SETTINGS_UPDATE_PATH,
  type ValorantClaimedAnnouncementView,
  type ValorantClaimedNotificationView,
  type ValorantNightMarketAnnouncementMessage,
  type ValorantNotificationItemView,
  type ValorantNotificationPayloadView,
  type ValorantNotificationsApiConfig,
} from './valorant-notifications-api.js';

const signingKey = ['test', 'secret'].join('-');

const config: ValorantNotificationsApiConfig = {
  apiBaseUrl: 'https://api.example.test',
  secret: signingKey,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function fetcherReturning(handler: (url: string) => Response | Promise<Response>) {
  return vi.fn(async (url: unknown) => handler(String(url))) as unknown as typeof fetch;
}

function dailyItem(
  overrides: Partial<ValorantNotificationItemView> = {},
): ValorantNotificationItemView {
  return {
    section: 'daily',
    name: 'リーヴァー ヴァンダル',
    iconUrl: 'https://img.example.test/vandal.png',
    tierName: 'プレミアムエディション',
    tierIconUrl: 'https://img.example.test/tier.png',
    tierColor: 'f5955bff',
    costVp: 1775,
    baseCostVp: null,
    discountPercent: null,
    ...overrides,
  };
}

function nightMarketItem(
  overrides: Partial<ValorantNotificationItemView> = {},
): ValorantNotificationItemView {
  return dailyItem({
    section: 'night_market',
    name: 'グリッチポップ オペレーター',
    costVp: 1050,
    baseCostVp: 1750,
    discountPercent: 40,
    ...overrides,
  });
}

function payload(overrides: Partial<ValorantNotificationPayloadView> = {}) {
  return {
    version: 1,
    mode: 'b',
    mention: true,
    discordUserId: 'user-1',
    riotIdName: 'Player',
    riotIdTag: 'JP1',
    storeDate: '2026-12-24',
    tierThreshold: null,
    items: [dailyItem()],
    ...overrides,
  } as unknown as ValorantNotificationPayloadView;
}

function claimed(overrides: Partial<ValorantClaimedNotificationView> = {}) {
  return {
    memberId: 'member-1',
    storeDate: '2026-12-24',
    mode: 'b',
    payload: payload(),
    ...overrides,
  } as ValorantClaimedNotificationView;
}

const tiersBody = [
  { uuid: 'tier-ultra', name: 'ウルトラエディション', rank: 4 },
  { uuid: 'tier-premium', name: 'プレミアムエディション', rank: 2 },
  { uuid: 'tier-select', name: 'セレクトエディション', rank: 0 },
];

const settingsBody = {
  mode: 'b',
  mention: true,
  tierThresholdUuid: null,
  excludeNoEffects: false,
};

describe('buildValorantNotificationsApiRequest', () => {
  it('signs each path with the shared HMAC format', () => {
    for (const path of [
      VALORANT_NOTIFICATIONS_CLAIM_PATH,
      VALORANT_NOTIFICATIONS_ACK_PATH,
      VALORANT_NOTIFICATIONS_FAIL_PATH,
      VALORANT_NOTIFICATION_SETTINGS_GET_PATH,
      VALORANT_NOTIFICATION_SETTINGS_UPDATE_PATH,
    ]) {
      const request = buildValorantNotificationsApiRequest(
        config,
        path,
        { discordUserId: 'user-1', guildId: 'guild-1' },
        { timestamp: '1700000000000', eventId: 'vnt-test' },
      );
      expect(request.url).toBe(`https://api.example.test${path}`);
      expect(request.init.method).toBe('POST');
      const expected = createHmac('sha256', 'test-secret')
        .update(`1700000000000.vnt-test.POST.${path}.${request.init.body}`)
        .digest('hex');
      expect(request.init.headers['X-IVRM-Signature']).toBe(expected);
      expect(request.init.headers['X-IVRM-Event-Id']).toBe('vnt-test');
    }
  });
});

describe('parseValorantNotificationClaimResponse', () => {
  it('parses a well-formed claim response', () => {
    const result = parseValorantNotificationClaimResponse({
      status: 'ok',
      notifications: [
        { memberId: 'member-1', storeDate: '2026-12-24', mode: 'b', payload: payload() },
      ],
    });
    expect(result?.skipped).toBe(0);
    expect(result?.notifications).toHaveLength(1);
    expect(result?.notifications[0]?.payload.items[0]?.name).toBe('リーヴァー ヴァンダル');
    expect(result?.notifications[0]?.payload.mention).toBe(true);
  });

  it('returns null when the envelope is broken', () => {
    expect(parseValorantNotificationClaimResponse(null)).toBeNull();
    expect(parseValorantNotificationClaimResponse({ status: 'error' })).toBeNull();
    expect(parseValorantNotificationClaimResponse({ status: 'ok' })).toBeNull();
  });

  it('skips only the malformed rows and keeps the valid ones', () => {
    const result = parseValorantNotificationClaimResponse({
      status: 'ok',
      notifications: [
        { memberId: 'member-1', storeDate: '2026-12-24', mode: 'b', payload: payload() },
        { memberId: 'member-2', storeDate: '2026-12-24', mode: 'x', payload: payload() },
        { memberId: 'member-3', storeDate: '2026-12-24', mode: 'a', payload: { version: 2 } },
      ],
    });
    expect(result?.notifications).toHaveLength(1);
    expect(result?.skipped).toBe(2);
  });
});

describe('claimValorantStoreNotifications', () => {
  it('forwards the limit and returns the parsed claim', async () => {
    const fetcher = fetcherReturning(() =>
      jsonResponse({
        status: 'ok',
        notifications: [
          {
            memberId: 'member-1',
            storeDate: '2026-12-24',
            mode: 'a',
            payload: payload({ mode: 'a' }),
          },
        ],
      }),
    );
    const result = await claimValorantStoreNotifications(
      config,
      { discordUserId: 'bot-1', guildId: 'guild-1', limit: 5 },
      fetcher,
    );
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') throw new Error('unreachable');
    expect(result.claim.notifications).toHaveLength(1);
    const [url, init] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      { body: string },
    ];
    expect(url).toBe(`https://api.example.test${VALORANT_NOTIFICATIONS_CLAIM_PATH}`);
    expect(JSON.parse(init.body)).toEqual({
      discordUserId: 'bot-1',
      guildId: 'guild-1',
      limit: 5,
    });
  });

  it('maps the flag-off 404 to disabled', async () => {
    const fetcher = fetcherReturning(() =>
      jsonResponse({ status: 'error', code: 'valorant_store_disabled' }, 404),
    );
    const result = await claimValorantStoreNotifications(
      config,
      { discordUserId: 'bot-1', guildId: 'guild-1' },
      fetcher,
    );
    expect(result).toEqual({ status: 'disabled' });
  });

  it('maps a network failure to unavailable', async () => {
    const fetcher = fetcherReturning(() => {
      throw new Error('network down');
    });
    const result = await claimValorantStoreNotifications(
      config,
      { discordUserId: 'bot-1', guildId: 'guild-1' },
      fetcher,
    );
    expect(result.status).toBe('unavailable');
  });
});

describe('ackValorantStoreNotification', () => {
  const input = {
    discordUserId: 'bot-1',
    guildId: 'guild-1',
    memberId: 'member-1',
    storeDate: '2026-12-24',
    messageId: '123456789012345678',
  };

  it('returns ok and distinguishes an idempotent re-ack', async () => {
    const first = await ackValorantStoreNotification(
      config,
      input,
      fetcherReturning(() => jsonResponse({ status: 'ok', state: 'sent' })),
    );
    expect(first).toEqual({ status: 'ok', alreadySent: false });
    const second = await ackValorantStoreNotification(
      config,
      input,
      fetcherReturning(() => jsonResponse({ status: 'ok', state: 'sent', alreadySent: true })),
    );
    expect(second).toEqual({ status: 'ok', alreadySent: true });
  });

  it('maps not_claimed and not_found', async () => {
    const notClaimed = await ackValorantStoreNotification(
      config,
      input,
      fetcherReturning(() =>
        jsonResponse({ status: 'error', code: 'notification_not_claimed' }, 409),
      ),
    );
    expect(notClaimed).toEqual({ status: 'not_claimed' });
    const notFound = await ackValorantStoreNotification(
      config,
      input,
      fetcherReturning(() =>
        jsonResponse({ status: 'error', code: 'notification_not_found' }, 404),
      ),
    );
    expect(notFound).toEqual({ status: 'not_found' });
  });
});

describe('failValorantStoreNotification', () => {
  const input = {
    discordUserId: 'bot-1',
    guildId: 'guild-1',
    memberId: 'member-1',
    storeDate: '2026-12-24',
  };

  it('returns ok for a failed claim', async () => {
    const result = await failValorantStoreNotification(
      config,
      input,
      fetcherReturning(() => jsonResponse({ status: 'ok', state: 'failed' })),
    );
    expect(result).toEqual({ status: 'ok', alreadyFailed: false });
  });

  it('maps already_sent to its own state', async () => {
    const result = await failValorantStoreNotification(
      config,
      input,
      fetcherReturning(() =>
        jsonResponse({ status: 'error', code: 'notification_already_sent' }, 409),
      ),
    );
    expect(result).toEqual({ status: 'already_sent' });
  });
});

describe('store announcement claim/ack/fail (#1315)', () => {
  const announcementBody = {
    periodKey: 'night_market:2026-12-29',
    kind: 'night_market_started',
    payload: {
      version: 1,
      kind: 'night_market_started',
      periodKey: 'night_market:2026-12-29',
      storeDate: '2026-12-29',
    },
  };
  const identity = { discordUserId: 'bot-1', guildId: 'guild-1' };

  it('signs the announcement paths with the shared HMAC format', () => {
    for (const path of [
      VALORANT_ANNOUNCEMENTS_CLAIM_PATH,
      VALORANT_ANNOUNCEMENTS_ACK_PATH,
      VALORANT_ANNOUNCEMENTS_FAIL_PATH,
    ]) {
      const request = buildValorantNotificationsApiRequest(config, path, identity, {
        timestamp: '1700000000000',
        eventId: 'vnt-test',
      });
      expect(request.url).toBe(`https://api.example.test${path}`);
      const expected = createHmac('sha256', 'test-secret')
        .update(`1700000000000.vnt-test.POST.${path}.${request.init.body}`)
        .digest('hex');
      expect(request.init.headers['X-IVRM-Signature']).toBe(expected);
    }
  });

  it('parses a well-formed announcement claim and a null claim', () => {
    const claimed = parseValorantAnnouncementClaimResponse({
      status: 'ok',
      announcement: announcementBody,
    });
    expect(claimed?.announcement?.periodKey).toBe('night_market:2026-12-29');
    expect(claimed?.announcement?.payload.storeDate).toBe('2026-12-29');
    expect(parseValorantAnnouncementClaimResponse({ status: 'ok', announcement: null })).toEqual({
      announcement: null,
    });
  });

  it('returns null for a broken envelope or a malformed announcement', () => {
    expect(parseValorantAnnouncementClaimResponse(null)).toBeNull();
    expect(parseValorantAnnouncementClaimResponse({ status: 'error' })).toBeNull();
    expect(parseValorantAnnouncementClaimResponse({ status: 'ok' })).toBeNull();
    // 期間キーと開始日の不一致
    expect(
      parseValorantAnnouncementClaimResponse({
        status: 'ok',
        announcement: {
          ...announcementBody,
          payload: { ...announcementBody.payload, storeDate: '2026-12-28' },
        },
      }),
    ).toBeNull();
    // バージョン違い・種別違い
    expect(
      parseValorantAnnouncementClaimResponse({
        status: 'ok',
        announcement: {
          ...announcementBody,
          payload: { ...announcementBody.payload, version: 2 },
        },
      }),
    ).toBeNull();
    expect(
      parseValorantAnnouncementClaimResponse({
        status: 'ok',
        announcement: { ...announcementBody, kind: 'something_else' },
      }),
    ).toBeNull();
  });

  it('claims one announcement and maps the flag-off 404 to disabled', async () => {
    const fetcher = fetcherReturning(() =>
      jsonResponse({ status: 'ok', announcement: announcementBody }),
    );
    const result = await claimValorantStoreAnnouncement(config, identity, fetcher);
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') throw new Error('unreachable');
    expect(result.announcement?.periodKey).toBe('night_market:2026-12-29');
    const [url, init] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      { body: string },
    ];
    expect(url).toBe(`https://api.example.test${VALORANT_ANNOUNCEMENTS_CLAIM_PATH}`);
    expect(JSON.parse(init.body)).toEqual(identity);
    const disabled = await claimValorantStoreAnnouncement(
      config,
      identity,
      fetcherReturning(() =>
        jsonResponse({ status: 'error', code: 'valorant_store_disabled' }, 404),
      ),
    );
    expect(disabled).toEqual({ status: 'disabled' });
  });

  it('acks an announcement and distinguishes an idempotent re-ack', async () => {
    const input = {
      ...identity,
      periodKey: 'night_market:2026-12-29',
      messageId: '123456789012345678',
    };
    const first = await ackValorantStoreAnnouncement(
      config,
      input,
      fetcherReturning(() => jsonResponse({ status: 'ok', state: 'sent' })),
    );
    expect(first).toEqual({ status: 'ok', alreadySent: false });
    const second = await ackValorantStoreAnnouncement(
      config,
      input,
      fetcherReturning(() => jsonResponse({ status: 'ok', state: 'sent', alreadySent: true })),
    );
    expect(second).toEqual({ status: 'ok', alreadySent: true });
    const notClaimed = await ackValorantStoreAnnouncement(
      config,
      input,
      fetcherReturning(() =>
        jsonResponse({ status: 'error', code: 'announcement_not_claimed' }, 409),
      ),
    );
    expect(notClaimed).toEqual({ status: 'not_claimed' });
    const notFound = await ackValorantStoreAnnouncement(
      config,
      input,
      fetcherReturning(() =>
        jsonResponse({ status: 'error', code: 'announcement_not_found' }, 404),
      ),
    );
    expect(notFound).toEqual({ status: 'not_found' });
  });

  it('fails an announcement and maps already_sent to its own state', async () => {
    const input = { ...identity, periodKey: 'night_market:2026-12-29' };
    const failed = await failValorantStoreAnnouncement(
      config,
      input,
      fetcherReturning(() => jsonResponse({ status: 'ok', state: 'failed' })),
    );
    expect(failed).toEqual({ status: 'ok', alreadyFailed: false });
    const alreadySent = await failValorantStoreAnnouncement(
      config,
      input,
      fetcherReturning(() =>
        jsonResponse({ status: 'error', code: 'announcement_already_sent' }, 409),
      ),
    );
    expect(alreadySent).toEqual({ status: 'already_sent' });
  });
});

describe('night market announcement message (#1315)', () => {
  const announcement: ValorantClaimedAnnouncementView = {
    periodKey: 'night_market:2026-12-29',
    kind: 'night_market_started',
    payload: {
      version: 1,
      kind: 'night_market_started',
      periodKey: 'night_market:2026-12-29',
      storeDate: '2026-12-29',
    },
  };

  it('announces only the start date with a view button and no mention', () => {
    const message = buildValorantNightMarketAnnouncementMessage(announcement);
    expect(message.content).toContain('ナイトマーケットが開始されました');
    expect(message.content).toContain('12/29');
    expect(message.embeds[0]?.data.title).toBe('ナイトマーケットが開始されました');
    expect(message.embeds[0]?.data.description ?? '').toContain('12/29');
    expect(message.allowedMentions).toEqual({ users: [] });
    expect(message.components).toHaveLength(1);
    const button = (
      message.components[0] as unknown as {
        components: { data: { custom_id?: string; label?: string } }[];
      }
    ).components[0]!;
    expect(button.data.custom_id).toBe(`${VALORANT_NIGHT_MARKET_ANNOUNCE_BUTTON_PREFIX}show`);
    expect(button.data.label).toBe('ナイトマーケットを見る');
  });

  it('builds the button with the announcement prefix', () => {
    const data = buildValorantNightMarketAnnounceButton().data as unknown as {
      custom_id?: string;
      label?: string;
    };
    expect(data.custom_id).toBe(`${VALORANT_NIGHT_MARKET_ANNOUNCE_BUTTON_PREFIX}show`);
    expect(data.label).toBe('ナイトマーケットを見る');
  });
});

describe('runValorantAnnouncementCycle', () => {
  const identity = { discordUserId: 'bot-1', guildId: 'guild-1' };
  const announcementBody = {
    periodKey: 'night_market:2026-12-29',
    kind: 'night_market_started',
    payload: {
      version: 1,
      kind: 'night_market_started',
      periodKey: 'night_market:2026-12-29',
      storeDate: '2026-12-29',
    },
  };

  function apiFetcher(overrides: {
    claim?: () => Response;
    ack?: () => Response;
    fail?: () => Response;
  }) {
    const calls: string[] = [];
    const fetcher = vi.fn(async (url: unknown) => {
      const path = String(url).replace('https://api.example.test', '');
      calls.push(path);
      if (path === VALORANT_ANNOUNCEMENTS_CLAIM_PATH)
        return (overrides.claim ?? (() => jsonResponse({ status: 'ok', announcement: null })))();
      if (path === VALORANT_ANNOUNCEMENTS_ACK_PATH)
        return (overrides.ack ?? (() => jsonResponse({ status: 'ok', state: 'sent' })))();
      if (path === VALORANT_ANNOUNCEMENTS_FAIL_PATH)
        return (overrides.fail ?? (() => jsonResponse({ status: 'ok', state: 'failed' })))();
      throw new Error(`unexpected path ${path}`);
    }) as unknown as typeof fetch;
    return { fetcher, calls };
  }

  it('claims, posts and acks one announcement in a pass', async () => {
    const { fetcher, calls } = apiFetcher({
      claim: () => jsonResponse({ status: 'ok', announcement: announcementBody }),
    });
    let postedMessage: ValorantNightMarketAnnouncementMessage | undefined;
    const postAnnouncement = vi.fn(async (message: ValorantNightMarketAnnouncementMessage) => {
      postedMessage = message;
      return '999888777666555444';
    });
    const summary = await runValorantAnnouncementCycle({
      config,
      identity,
      poster: { postAnnouncement },
      fetcher,
    });
    expect(summary).toEqual({ claimed: 1, posted: 1, failed: 0, deferred: 0 });
    expect(postAnnouncement).toHaveBeenCalledOnce();
    expect(postedMessage?.content).toContain('ナイトマーケットが開始されました');
    expect(calls).toEqual([VALORANT_ANNOUNCEMENTS_CLAIM_PATH, VALORANT_ANNOUNCEMENTS_ACK_PATH]);
  });

  it('does nothing when there is no announcement to claim', async () => {
    const { fetcher, calls } = apiFetcher({});
    const postAnnouncement = vi.fn(async () => '999888777666555444');
    const summary = await runValorantAnnouncementCycle({
      config,
      identity,
      poster: { postAnnouncement },
      fetcher,
    });
    expect(summary).toEqual({ claimed: 0, posted: 0, failed: 0, deferred: 0 });
    expect(postAnnouncement).not.toHaveBeenCalled();
    expect(calls).toEqual([VALORANT_ANNOUNCEMENTS_CLAIM_PATH]);
  });

  it('reports a permanent post error through fail', async () => {
    const { fetcher, calls } = apiFetcher({
      claim: () => jsonResponse({ status: 'ok', announcement: announcementBody }),
    });
    const postAnnouncement = vi.fn(async () => {
      throw new ValorantNotificationPermanentPostError('thread gone');
    });
    const summary = await runValorantAnnouncementCycle({
      config,
      identity,
      poster: { postAnnouncement },
      fetcher,
    });
    expect(summary.failed).toBe(1);
    expect(summary.posted).toBe(0);
    expect(calls).toEqual([VALORANT_ANNOUNCEMENTS_CLAIM_PATH, VALORANT_ANNOUNCEMENTS_FAIL_PATH]);
  });

  it('leaves a transient post error to the lease without ack or fail', async () => {
    const { fetcher, calls } = apiFetcher({
      claim: () => jsonResponse({ status: 'ok', announcement: announcementBody }),
    });
    const postAnnouncement = vi.fn(async () => {
      throw new Error('socket reset');
    });
    const summary = await runValorantAnnouncementCycle({
      config,
      identity,
      poster: { postAnnouncement },
      fetcher,
    });
    expect(summary.deferred).toBe(1);
    expect(calls).toEqual([VALORANT_ANNOUNCEMENTS_CLAIM_PATH]);
  });

  it('does nothing while the store flag is off', async () => {
    const { fetcher } = apiFetcher({
      claim: () => jsonResponse({ status: 'error', code: 'valorant_store_disabled' }, 404),
    });
    const postAnnouncement = vi.fn(async () => '999888777666555444');
    const summary = await runValorantAnnouncementCycle({
      config,
      identity,
      poster: { postAnnouncement },
      fetcher,
    });
    expect(summary).toEqual({ claimed: 0, posted: 0, failed: 0, deferred: 0 });
    expect(postAnnouncement).not.toHaveBeenCalled();
  });
});

describe('notification settings client', () => {
  it('fetches settings with tiers sorted by rank', async () => {
    const fetcher = fetcherReturning(() =>
      jsonResponse({ status: 'ok', settings: settingsBody, tiers: tiersBody }),
    );
    const result = await fetchValorantNotificationSettings(
      config,
      { discordUserId: 'user-1', guildId: 'guild-1' },
      fetcher,
    );
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') throw new Error('unreachable');
    expect(result.settings).toEqual(settingsBody);
    expect(result.tiers.map((tier) => tier.rank)).toEqual([0, 2, 4]);
  });

  it('maps member_not_found on the settings get', async () => {
    const fetcher = fetcherReturning(() =>
      jsonResponse({ status: 'error', code: 'member_not_found' }, 404),
    );
    const result = await fetchValorantNotificationSettings(
      config,
      { discordUserId: 'user-1', guildId: 'guild-1' },
      fetcher,
    );
    expect(result).toEqual({ status: 'member_not_found' });
  });

  it('sends only the patch keys, keeping an explicit null tier', async () => {
    const fetcher = fetcherReturning(() =>
      jsonResponse({
        status: 'ok',
        settings: { ...settingsBody, mode: 'c', tierThresholdUuid: null },
      }),
    );
    const result = await updateValorantNotificationSettings(
      config,
      {
        discordUserId: 'user-1',
        guildId: 'guild-1',
        patch: { mode: 'c', tierThresholdUuid: null },
      },
      fetcher,
    );
    expect(result.status).toBe('ok');
    const [, init] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      { body: string },
    ];
    expect(JSON.parse(init.body)).toEqual({
      discordUserId: 'user-1',
      guildId: 'guild-1',
      mode: 'c',
      tierThresholdUuid: null,
    });
  });

  it('maps a 422 to invalid', async () => {
    const fetcher = fetcherReturning(() =>
      jsonResponse({ status: 'error', code: 'invalid_request' }, 422),
    );
    const result = await updateValorantNotificationSettings(
      config,
      { discordUserId: 'user-1', guildId: 'guild-1', patch: { mode: 'a' } },
      fetcher,
    );
    expect(result).toEqual({ status: 'invalid' });
  });
});

describe('formatValorantStoreDateLabel', () => {
  it('renders M/D and passes through unreadable values', () => {
    expect(formatValorantStoreDateLabel('2026-12-24')).toBe('12/24');
    expect(formatValorantStoreDateLabel('2026-01-05')).toBe('1/5');
    expect(formatValorantStoreDateLabel('not-a-date')).toBe('not-a-date');
  });
});

describe('buildValorantNotificationMessages', () => {
  it('mode b with mention on mentions the member and labels the section', () => {
    const messages = buildValorantNotificationMessages(claimed());
    expect(messages).toHaveLength(1);
    expect(messages[0]?.content).toBe(
      '<@user-1> さんのほしいものリストのスキンが出ました（12/24）',
    );
    expect(messages[0]?.allowedMentions.users).toEqual(['user-1']);
    expect(messages[0]?.embeds).toHaveLength(1);
    expect(messages[0]?.embeds[0]?.data.title).toBe('リーヴァー ヴァンダル');
    expect(messages[0]?.embeds[0]?.data.description).toContain('デイリーストア');
    expect(messages[0]?.embeds[0]?.data.description).toContain('1,775 VP');
  });

  it('mode b with mention off names the Riot ID instead and allows no mention', () => {
    const messages = buildValorantNotificationMessages(
      claimed({ payload: payload({ mention: false }) }),
    );
    expect(messages[0]?.content).toContain('`Player#JP1` さん');
    expect(messages[0]?.content).not.toContain('<@');
    expect(messages[0]?.allowedMentions.users).toEqual([]);
  });

  it('mode a stays one message without a night market and carries the opt-in footer', () => {
    const messages = buildValorantNotificationMessages(
      claimed({
        mode: 'a',
        payload: payload({ mode: 'a', items: [dailyItem(), dailyItem({ name: 'スキン2' })] }),
      }),
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]?.content).toBe('<@user-1> さんの今日のストア（12/24）');
    expect(messages[0]?.embeds[0]?.data.title).toBe('今日のストア');
    expect(messages[0]?.embeds[0]?.data.footer?.text).toContain('モードA');
    expect(messages[0]?.embeds).toHaveLength(3);
  });

  it('mode a splits the night market into a second message', () => {
    const messages = buildValorantNotificationMessages(
      claimed({
        mode: 'a',
        payload: payload({ mode: 'a', items: [dailyItem(), nightMarketItem()] }),
      }),
    );
    expect(messages).toHaveLength(2);
    expect(messages[1]?.content).toBe('');
    expect(messages[1]?.embeds[0]?.data.title).toBe('ナイトマーケット');
    expect(messages[1]?.embeds[1]?.data.description).toContain('-40%');
    expect(messages[1]?.embeds[1]?.data.description).toContain('定価 1,750 VP');
    expect(messages[1]?.allowedMentions.users).toEqual([]);
  });

  it('mode c names the threshold tier in the content line', () => {
    const messages = buildValorantNotificationMessages(
      claimed({
        mode: 'c',
        payload: payload({
          mode: 'c',
          tierThreshold: { uuid: 'tier-premium', name: 'プレミアムエディション' },
        }),
      }),
    );
    expect(messages[0]?.content).toBe(
      '<@user-1> さんのストアにプレミアムエディション以上のスキンが出ました（12/24）',
    );
  });

  it('falls back to the unresolved label for an unnamed item', () => {
    const messages = buildValorantNotificationMessages(
      claimed({ payload: payload({ items: [dailyItem({ name: null })] }) }),
    );
    expect(messages[0]?.embeds[0]?.data.title).toBe('名称未取得のアイテム');
  });
});

describe('runValorantNotificationCycle', () => {
  const identity = { discordUserId: 'bot-1', guildId: 'guild-1' };

  function apiFetcher(overrides: {
    claim?: () => Response;
    ack?: () => Response;
    fail?: () => Response;
  }) {
    const calls: string[] = [];
    const fetcher = vi.fn(async (url: unknown) => {
      const path = String(url).replace('https://api.example.test', '');
      calls.push(path);
      if (path === VALORANT_NOTIFICATIONS_CLAIM_PATH)
        return (overrides.claim ?? (() => jsonResponse({ status: 'ok', notifications: [] })))();
      if (path === VALORANT_NOTIFICATIONS_ACK_PATH)
        return (overrides.ack ?? (() => jsonResponse({ status: 'ok', state: 'sent' })))();
      if (path === VALORANT_NOTIFICATIONS_FAIL_PATH)
        return (overrides.fail ?? (() => jsonResponse({ status: 'ok', state: 'failed' })))();
      throw new Error(`unexpected path ${path}`);
    }) as unknown as typeof fetch;
    return { fetcher, calls };
  }

  function oneClaim() {
    return jsonResponse({
      status: 'ok',
      notifications: [
        { memberId: 'member-1', storeDate: '2026-12-24', mode: 'b', payload: payload() },
      ],
    });
  }

  it('claims, posts and acks in one pass', async () => {
    const { fetcher, calls } = apiFetcher({ claim: oneClaim });
    const post = vi.fn(async () => '999888777666555444');
    const summary = await runValorantNotificationCycle({
      config,
      identity,
      poster: { post },
      fetcher,
    });
    expect(summary).toEqual({ claimed: 1, posted: 1, failed: 0, deferred: 0, skipped: 0 });
    expect(post).toHaveBeenCalledOnce();
    expect(calls).toEqual([VALORANT_NOTIFICATIONS_CLAIM_PATH, VALORANT_NOTIFICATIONS_ACK_PATH]);
  });

  it('reports a permanent post error through fail', async () => {
    const { fetcher, calls } = apiFetcher({ claim: oneClaim });
    const post = vi.fn(async () => {
      throw new ValorantNotificationPermanentPostError('thread gone');
    });
    const summary = await runValorantNotificationCycle({
      config,
      identity,
      poster: { post },
      fetcher,
    });
    expect(summary.failed).toBe(1);
    expect(summary.posted).toBe(0);
    expect(calls).toEqual([VALORANT_NOTIFICATIONS_CLAIM_PATH, VALORANT_NOTIFICATIONS_FAIL_PATH]);
  });

  it('leaves a transient post error to the lease without ack or fail', async () => {
    const { fetcher, calls } = apiFetcher({ claim: oneClaim });
    const post = vi.fn(async () => {
      throw new Error('socket reset');
    });
    const summary = await runValorantNotificationCycle({
      config,
      identity,
      poster: { post },
      fetcher,
    });
    expect(summary.deferred).toBe(1);
    expect(calls).toEqual([VALORANT_NOTIFICATIONS_CLAIM_PATH]);
  });

  it('counts a post whose ack could not be recorded as posted', async () => {
    const { fetcher } = apiFetcher({
      claim: oneClaim,
      ack: () => jsonResponse({ status: 'error', code: 'boom' }, 500),
    });
    const post = vi.fn(async () => '999888777666555444');
    const summary = await runValorantNotificationCycle({
      config,
      identity,
      poster: { post },
      fetcher,
    });
    expect(summary.posted).toBe(1);
  });

  it('does nothing while the store flag is off', async () => {
    const { fetcher } = apiFetcher({
      claim: () => jsonResponse({ status: 'error', code: 'valorant_store_disabled' }, 404),
    });
    const post = vi.fn(async () => '999888777666555444');
    const summary = await runValorantNotificationCycle({
      config,
      identity,
      poster: { post },
      fetcher,
    });
    expect(summary).toEqual({ claimed: 0, posted: 0, failed: 0, deferred: 0, skipped: 0 });
    expect(post).not.toHaveBeenCalled();
  });
});

describe('notify settings UI', () => {
  const tiers = [
    { uuid: 'tier-select', name: 'セレクトエディション', rank: 0 },
    { uuid: 'tier-premium', name: 'プレミアムエディション', rank: 2 },
  ];

  it('summarizes the current settings and the mode-a visibility', () => {
    const message = buildValorantNotifySettingsMessage(
      { mode: 'b', mention: true, tierThresholdUuid: null, excludeNoEffects: false },
      tiers,
      'owner',
    );
    const description = message.embeds[0]?.data.description ?? '';
    expect(description).toContain('B（ほしいものリスト）');
    expect(description).toContain('参加者全員に見える');
    expect(message.components).toHaveLength(3);
  });

  it('marks the current mode and tier as the select defaults', () => {
    const message = buildValorantNotifySettingsMessage(
      { mode: 'c', mention: false, tierThresholdUuid: 'tier-premium', excludeNoEffects: true },
      tiers,
      'owner',
    );
    const rows = message.components as unknown as {
      components: {
        data: { custom_id?: string };
        options?: { data: { value: string; default?: boolean } }[];
      }[];
    }[];
    const modeRow = rows[0]!.components[0]!;
    expect(modeRow.data.custom_id).toBe('herta:valorant:notify:v1:mode:owner');
    expect(modeRow.options?.find((option) => option.data.default)?.data.value).toBe('c');
    const tierRow = rows[1]!.components[0]!;
    expect(tierRow.options?.find((option) => option.data.default)?.data.value).toBe('tier-premium');
  });

  it('parses component ids and rejects foreign prefixes', () => {
    expect(parseValorantNotifyComponent('herta:valorant:notify:v1:mention:owner')).toEqual({
      kind: 'mention',
      ownerId: 'owner',
    });
    expect(parseValorantNotifyComponent('herta:valorant:store:v1:accessory:owner')).toBeNull();
    expect(parseValorantNotifyComponent('herta:valorant:notify:v1:bogus:owner')).toBeNull();
  });
});
