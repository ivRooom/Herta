import { describe, expect, it } from 'vitest';
import {
  buildDailyBonusCardSelectionSeed,
  eligibleDailyBonusCardCandidates,
  selectDailyBonusCardDesign,
} from './daily-bonus-card-selector.js';
import {
  parseDailyBonusCardConfig,
  type DailyBonusCardCandidateConfig,
} from './daily-bonus-card-config.js';

const cand = (
  id: string,
  theme: 'herta' | 'cyrene',
  designId: string,
  extra: Partial<DailyBonusCardCandidateConfig> = {},
): DailyBonusCardCandidateConfig => ({
  id,
  theme,
  designId,
  enabled: true,
  published: true,
  characterMediaId: null,
  ...extra,
});

/** Skewed pool from the spec: Herta 3 designs vs Cyrene 1 design. */
const skewedPool: DailyBonusCardCandidateConfig[] = [
  cand('h1', 'herta', 'herta-classic'),
  cand('h2', 'herta', 'herta-sparkle'),
  cand('h3', 'herta', 'herta-midnight'),
  cand('c1', 'cyrene', 'cyrene-petal'),
];

const input = (memberKey: string, claimDateJst = '2026-12-26', revision = 'rev-1') => ({
  memberKey,
  claimDateJst,
  revision,
});

describe('daily bonus card selector', () => {
  it('is stable for the same member + claim date + revision (first view, re-display, retry, restart)', () => {
    const first = selectDailyBonusCardDesign(skewedPool, input('member-alpha'));
    expect(first).not.toBeNull();
    for (let i = 0; i < 50; i++) {
      expect(selectDailyBonusCardDesign(skewedPool, input('member-alpha'))).toEqual(first);
    }
    // Candidate order in the config must not matter: selection sorts by id.
    const shuffled = [...skewedPool].reverse();
    expect(selectDailyBonusCardDesign(shuffled, input('member-alpha'))).toEqual(first);
  });

  it('does not depend on alreadyClaimed, balance or click identity (seed has no such input)', () => {
    const seed = buildDailyBonusCardSelectionSeed(input('member-alpha'));
    expect(seed).toBe('daily-bonus-card:v1:rev-1:2026-12-26:member-alpha');
    // Same triple in a different call shape still selects identically.
    expect(selectDailyBonusCardDesign(skewedPool, input('member-alpha'))).toEqual(
      selectDailyBonusCardDesign(skewedPool, {
        memberKey: 'member-alpha',
        claimDateJst: '2026-12-26',
        revision: 'rev-1',
      }),
    );
  });

  it('re-draws across claim dates (selection is not constant over a month of dates)', () => {
    const seen = new Set<string>();
    for (let day = 1; day <= 30; day++) {
      const date = `2027-01-${String(day).padStart(2, '0')}`;
      const sel = selectDailyBonusCardDesign(skewedPool, input('member-alpha', date));
      seen.add(sel!.candidate.id);
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  it('changes the seed when the published revision changes', () => {
    expect(buildDailyBonusCardSelectionSeed(input('m', '2026-12-26', 'rev-1'))).not.toBe(
      buildDailyBonusCardSelectionSeed(input('m', '2026-12-26', 'rev-2')),
    );
    // Over many members a revision change must actually re-draw some selections.
    let changed = 0;
    for (let i = 0; i < 60; i++) {
      const a = selectDailyBonusCardDesign(skewedPool, input(`member-${i}`, '2026-12-26', 'rev-1'));
      const b = selectDailyBonusCardDesign(skewedPool, input(`member-${i}`, '2026-12-26', 'rev-2'));
      if (a!.candidate.id !== b!.candidate.id) changed++;
    }
    expect(changed).toBeGreaterThan(0);
  });

  it('chooses themes uniformly even with skewed candidate counts (3 vs 1), deterministically', () => {
    // Fixed member keys -> fixed selections. No statistical sampling: these
    // exact inputs always produce these counts.
    let herta = 0;
    let cyrene = 0;
    const hertaDesigns = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const sel = selectDailyBonusCardDesign(skewedPool, input(`member-${i}`))!;
      if (sel.theme === 'herta') {
        herta++;
        hertaDesigns.add(sel.designId);
      } else {
        cyrene++;
        expect(sel.designId).toBe('cyrene-petal');
      }
      // Never mix background/character across themes: theme and designId
      // always come from the same candidate.
      expect(sel.candidate.theme).toBe(sel.theme);
      expect(sel.candidate.designId).toBe(sel.designId);
    }
    // 50/50 themes despite 3:1 candidate counts (deterministic band).
    expect(herta).toBeGreaterThanOrEqual(70);
    expect(herta).toBeLessThanOrEqual(130);
    expect(cyrene).toBeGreaterThanOrEqual(70);
    expect(cyrene).toBeLessThanOrEqual(130);
    // Within Herta, all three designs are reachable.
    expect(hertaDesigns.size).toBe(3);
  });

  it('excludes themes with no candidates and uses a single candidate as-is', () => {
    const hertaOnly = skewedPool.filter((c) => c.theme === 'herta');
    for (let i = 0; i < 20; i++) {
      expect(selectDailyBonusCardDesign(hertaOnly, input(`m-${i}`))!.theme).toBe('herta');
    }
    const single = [cand('only', 'cyrene', 'cyrene-petal')];
    expect(selectDailyBonusCardDesign(single, input('anyone'))).toEqual({
      candidate: single[0],
      theme: 'cyrene',
      designId: 'cyrene-petal',
    });
  });

  it('returns null when every candidate is disabled or unpublished', () => {
    const off = skewedPool.map((c) => ({ ...c, enabled: false }));
    expect(selectDailyBonusCardDesign(off, input('m'))).toBeNull();
    const draft = skewedPool.map((c) => ({ ...c, published: false }));
    expect(selectDailyBonusCardDesign(draft, input('m'))).toBeNull();
    expect(selectDailyBonusCardDesign([], input('m'))).toBeNull();
    expect(eligibleDailyBonusCardCandidates(off)).toHaveLength(0);
  });

  it('fixed mode pins the candidate while it stays eligible', () => {
    for (let i = 0; i < 20; i++) {
      const sel = selectDailyBonusCardDesign(skewedPool, {
        ...input(`member-${i}`),
        fixedCandidateId: 'c1',
      });
      expect(sel!.candidate.id).toBe('c1');
    }
    // A pinned candidate that was disabled falls back to normal selection.
    const pool = skewedPool.map((c) => (c.id === 'c1' ? { ...c, enabled: false } : c));
    const sel = selectDailyBonusCardDesign(pool, { ...input('m'), fixedCandidateId: 'c1' });
    expect(sel).not.toBeNull();
    expect(sel!.candidate.id).not.toBe('c1');
  });
});

describe('daily bonus card config parsing', () => {
  it('parses the current shape and fails closed on flags', () => {
    const config = parseDailyBonusCardConfig({
      revision: 'rev-9',
      resultCardEnabled: true,
      fixedCandidateId: null,
      candidates: [
        { id: 'h1', theme: 'herta', designId: 'herta-classic', enabled: true, published: true },
        { id: 'bad', theme: 'other', designId: 'x', enabled: true, published: true },
        { id: 'off', theme: 'cyrene', designId: 'cyrene-petal', enabled: 'yes', published: true },
      ],
    });
    expect(config?.revision).toBe('rev-9');
    expect(config?.resultCardEnabled).toBe(true);
    expect(config?.candidates.map((c) => c.id)).toEqual(['h1', 'off']);
    expect(config?.candidates.find((c) => c.id === 'off')?.enabled).toBe(false);
  });

  it('maps the old API shape onto candidates with a stable legacy revision', () => {
    const config = parseDailyBonusCardConfig({
      enabled: true,
      designs: [
        { key: 'h1', theme: 'herta', design: 'herta-classic', active: true },
        { key: 'c1', theme: 'cyrene', design: 'cyrene-petal', active: false },
      ],
    });
    expect(config?.revision).toBe('legacy-0');
    expect(config?.resultCardEnabled).toBe(true);
    expect(config?.candidates).toHaveLength(2);
    const sel = selectDailyBonusCardDesign(config!.candidates, input('m'));
    expect(sel!.candidate.id).toBe('h1');
  });

  it('returns null for corrupt or unknown shapes', () => {
    expect(parseDailyBonusCardConfig(null)).toBeNull();
    expect(parseDailyBonusCardConfig('nope')).toBeNull();
    expect(parseDailyBonusCardConfig({ candidates: 'x' })).toBeNull();
    expect(parseDailyBonusCardConfig({ candidates: [], revision: '' })).toBeNull();
    expect(parseDailyBonusCardConfig({ revision: 'r', candidates: [] })?.candidates).toEqual([]);
  });
});
