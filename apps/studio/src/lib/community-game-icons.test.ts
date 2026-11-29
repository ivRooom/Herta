import test from 'node:test';
import assert from 'node:assert/strict';
import {
  communityGameIconUrl,
  createCommunityGameIconResolver,
  COMMUNITY_GAME_ICON_FAILURE_TTL_MS,
} from './community-game-icons.ts';

const GENSHIN_ID = '762434991303950386';
const GENSHIN_HASH = '0a7cc00267310bf4afdd78b175a7aeea';
const GENSHIN_URL = `https://cdn.discordapp.com/app-icons/${GENSHIN_ID}/${GENSHIN_HASH}.png`;

test('icon URL builder only builds CDN URLs from plausible ids and hashes', () => {
  assert.equal(communityGameIconUrl(GENSHIN_ID, GENSHIN_HASH), GENSHIN_URL);
  // No id (a name: group) or no icon never fabricates a URL.
  assert.equal(communityGameIconUrl(null, GENSHIN_HASH), null);
  assert.equal(communityGameIconUrl(GENSHIN_ID, null), null);
  assert.equal(communityGameIconUrl('not-a-snowflake', GENSHIN_HASH), null);
  assert.equal(communityGameIconUrl(GENSHIN_ID, 'bad hash!'), null);
  assert.equal(communityGameIconUrl(GENSHIN_ID, ''), null);
});

test('resolver caches per id and shares in-flight lookups', async () => {
  let calls = 0;
  const resolver = createCommunityGameIconResolver(async () => {
    calls += 1;
    return GENSHIN_HASH;
  });
  // Concurrent lookups share one request; later lookups
  // hit the cache.
  const [a, b] = await Promise.all([
    resolver.resolveIconUrl(GENSHIN_ID),
    resolver.resolveIconUrl(GENSHIN_ID),
  ]);
  assert.equal(a, GENSHIN_URL);
  assert.equal(b, GENSHIN_URL);
  assert.equal(await resolver.resolveIconUrl(GENSHIN_ID), GENSHIN_URL);
  assert.equal(calls, 1);
  // An id-less game never reaches the fetcher.
  assert.equal(await resolver.resolveIconUrl(null), null);
  assert.equal(calls, 1);
});

test('resolver degrades failures to null and retries after the failure TTL', async () => {
  let calls = 0;
  let clock = 1_000_000;
  const resolver = createCommunityGameIconResolver(
    async () => {
      calls += 1;
      if (calls === 1) throw new Error('discord down');
      return GENSHIN_HASH;
    },
    () => clock,
  );
  assert.equal(await resolver.resolveIconUrl(GENSHIN_ID), null);
  // Within the failure TTL the failure is cached: no
  // hammering, but not stuck forever either.
  assert.equal(await resolver.resolveIconUrl(GENSHIN_ID), null);
  assert.equal(calls, 1);
  clock += COMMUNITY_GAME_ICON_FAILURE_TTL_MS + 1;
  assert.equal(await resolver.resolveIconUrl(GENSHIN_ID), GENSHIN_URL);
  assert.equal(calls, 2);
});

test('resolver treats a missing icon and an invalid hash as null', async () => {
  const noIcon = createCommunityGameIconResolver(async () => null);
  assert.equal(await noIcon.resolveIconUrl(GENSHIN_ID), null);
  const badHash = createCommunityGameIconResolver(async () => 'bad hash!');
  assert.equal(await badHash.resolveIconUrl(GENSHIN_ID), null);
});

test('attachIcons resolves each distinct id once and preserves the items', async () => {
  const seen: string[] = [];
  const resolver = createCommunityGameIconResolver(async (applicationId) => {
    seen.push(applicationId);
    return applicationId === GENSHIN_ID ? GENSHIN_HASH : null;
  });
  const items = await resolver.attachIcons([
    { key: 'app:762434991303950386', name: 'Genshin Impact', applicationId: GENSHIN_ID },
    { key: 'name:VALORANT', name: 'VALORANT', applicationId: null },
    {
      key: 'app:1274998907620950068',
      name: 'CurseForge',
      applicationId: '1274998907620950068',
    },
    { key: 'app:762434991303950386#again', name: 'Genshin Impact', applicationId: GENSHIN_ID },
  ]);
  assert.deepEqual(items, [
    {
      key: 'app:762434991303950386',
      name: 'Genshin Impact',
      applicationId: GENSHIN_ID,
      iconUrl: GENSHIN_URL,
    },
    { key: 'name:VALORANT', name: 'VALORANT', applicationId: null, iconUrl: null },
    {
      key: 'app:1274998907620950068',
      name: 'CurseForge',
      applicationId: '1274998907620950068',
      iconUrl: null,
    },
    {
      key: 'app:762434991303950386#again',
      name: 'Genshin Impact',
      applicationId: GENSHIN_ID,
      iconUrl: GENSHIN_URL,
    },
  ]);
  assert.deepEqual(seen.sort(), ['1274998907620950068', GENSHIN_ID].sort());
});
