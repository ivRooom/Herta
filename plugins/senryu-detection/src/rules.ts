/**
 * 季語・除外語の DB 読み替え (S7a2、Issue #1286)。
 *
 * Bot (プラグイン) の季語判定と除外語適用の実効データを、コード内蔵
 * リストから Herta DB (`senryu_season_words` / `senryu_exclusion_words`)
 * の読み込みへ切り替える。季語・除外語は全 Guild 共通のグローバル
 * リストのため、Guild 単位ではなく Bot プロセス全体で1つのルール
 * スナップショットを保持する。
 *
 * 設計 (Issue #1283 §5・§6、#1286):
 * - 検出のホットパス (メッセージ受信ごと) は DB を叩かない。
 *   ホットパスが見るのはメモリ内のスナップショットだけ。
 * - 再読込は TTL 5分。onEnable 時の初回ロードと、TTL 満了時の
 *   次回アクセス (メッセージ処理・provideEvents) での再読込で回す。
 *   再読込はバックグラウンド非同期で、当該メッセージは旧スナップ
 *   ショットで処理する。Admin の変更は、TTL 満了後の次回リフレッ
 *   シュの成功後に Bot の検出へ反映される (リフレッシュを kick した
 *   当該メッセージは旧スナップショットで処理するため、アイドル期間
 *   が5分を超えた後の1通目も旧ルールで判定され得る)。再起動は不要。
 * - フォールバック (fail-soft): delegate が無い環境 (migration 未適用
 *   など) では createSenryuRuleStore が undefined を返し、呼び出し側は
 *   内蔵リストで検出を続ける。読み取りに失敗した場合は直前のスナップ
 *   ショットを保持し (初回から読めない場合のみ内蔵リスト)、再試行は
 *   次回 TTL 満了時まで行わない。読み込み中の並行実行は単一の
 *   in-flight Promise に集約する。
 * - 季語は enabled:true の行だけを読む。S7b では enabled 切替は範囲外
 *   で常に true だが、将来 S7c 等で切替が追加されても Bot 変更なしで
 *   効く。
 * - votes.ts / events.ts と同じ流儀で、Prisma delegate の構造的な
 *   interface だけを要求する。
 */

import type { SeasonWordDetector } from './detect.js';
import {
  ListSeasonWordDetector,
  defaultSeasonWordDetector,
  type Season,
  type SeasonWordEntry,
} from './season-words.js';

/** ルールスナップショットの有効期間。TTL 満了が再読込のきっかけになるが、反映は次回リフレッシュの成功後 (当該メッセージは旧スナップショットで処理する)。 */
export const SENRYU_RULES_TTL_MS = 5 * 60 * 1000;

const SEASONS: readonly string[] = ['spring', 'summer', 'autumn', 'winter', 'new-year'];

/** 現在の実効ルール。ホットパスはこのスナップショットだけを見る。 */
export interface SenryuRuleSnapshot {
  /** DB 由来の季語判定器 (未ロード時は内蔵リストの判定器) */
  seasonWordDetector: SeasonWordDetector;
  /** DB 由来の除外語集合 (基本形照合、未ロード時は空集合) */
  exclusionWords: ReadonlySet<string>;
}

/** `senryu_season_words` 行のうち本モジュールが読む範囲 */
export interface SenryuSeasonWordRow {
  word: string;
  season: string;
  enabled: boolean;
}

/** `senryu_exclusion_words` 行のうち本モジュールが読む範囲 */
export interface SenryuExclusionWordRow {
  word: string;
}

interface SenryuSeasonWordDelegate {
  findMany(args: Record<string, unknown>): Promise<SenryuSeasonWordRow[]>;
}

interface SenryuExclusionWordDelegate {
  findMany(args: Record<string, unknown>): Promise<SenryuExclusionWordRow[]>;
}

export interface SenryuRulesPrismaClient {
  senryuSeasonWord: SenryuSeasonWordDelegate;
  senryuExclusionWord: SenryuExclusionWordDelegate;
}

export interface CreateSenryuRuleStoreOptions {
  /** 時刻の差し替え (テスト用)。既定は Date.now。 */
  now?: () => number;
  /**
   * 読み取り失敗の通知先。失敗しても検出は直前のスナップショットで
   * 継続するため、呼び出し側は warn ログに留める (fail-soft)。
   * 1回の読み取り試行につき最大1回だけ呼ばれる。
   */
  onLoadError?: (error: unknown) => void;
}

export interface SenryuRuleStore {
  /** 現在のスナップショットを返す (未ロード時は内蔵リスト相当) */
  getSnapshot(): SenryuRuleSnapshot;
  /**
   * DB から読み込んでスナップショットを更新する。読み込み中なら
   * 進行中の Promise を返す (並行実行の集約)。失敗しても例外は
   * 投げず、直前のスナップショットを保持する。
   */
  load(): Promise<void>;
  /**
   * 前回の読み取り試行から TTL が経過していれば再読込を kick する
   * (バックグラウンド非同期)。TTL 内なら何もしない。
   */
  refreshIfStale(): void;
}

/** 内蔵リスト相当のスナップショット (フォールバック兼・初期状態) */
export function buildBuiltinSenryuRuleSnapshot(): SenryuRuleSnapshot {
  return {
    seasonWordDetector: defaultSeasonWordDetector,
    exclusionWords: new Set<string>(),
  };
}

/**
 * context.prisma からルールストアを組み立てる。delegate が揃っていない
 * 環境 (migration 未適用・テスト等) では undefined を返す。
 */
export function createSenryuRuleStore(
  prisma: unknown,
  options: CreateSenryuRuleStoreOptions = {},
): SenryuRuleStore | undefined {
  if (!isSenryuRulesPrismaClient(prisma)) return undefined;
  const seasonWordDelegate = prisma.senryuSeasonWord;
  const exclusionWordDelegate = prisma.senryuExclusionWord;
  const now = options.now ?? Date.now;

  let snapshot: SenryuRuleSnapshot = buildBuiltinSenryuRuleSnapshot();
  /** 前回の読み取り試行の開始時刻。成功・失敗を問わず更新する。 */
  let lastAttemptAt: number | null = null;
  let inFlight: Promise<void> | null = null;

  async function load(): Promise<void> {
    if (inFlight) return inFlight;
    lastAttemptAt = now();
    inFlight = (async () => {
      try {
        const [seasonRows, exclusionRows] = await Promise.all([
          seasonWordDelegate.findMany({ where: { enabled: true } }),
          exclusionWordDelegate.findMany({}),
        ]);
        snapshot = buildSenryuRuleSnapshot(seasonRows, exclusionRows);
      } catch (error) {
        // 直前のスナップショットを保持し、検出は継続する (fail-soft)。
        // 再試行は次回 TTL 満了時まで行わない (lastAttemptAt は試行
        // 開始時に更新済み)。通知は1試行につき1回だけ。
        options.onLoadError?.(error);
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  return {
    getSnapshot(): SenryuRuleSnapshot {
      return snapshot;
    },

    load,

    refreshIfStale(): void {
      if (lastAttemptAt !== null && now() - lastAttemptAt < SENRYU_RULES_TTL_MS) return;
      void load();
    },
  };
}

/**
 * DB 行からスナップショットを構築する。enabled:false の季語と、
 * 季節が定義済み5種でない行は無視する (DB 側の不整合が検出を壊さない
 * ようにする)。除外語は空文字を除いて集合化する。
 */
export function buildSenryuRuleSnapshot(
  seasonRows: readonly SenryuSeasonWordRow[],
  exclusionRows: readonly SenryuExclusionWordRow[],
): SenryuRuleSnapshot {
  const entries: SeasonWordEntry[] = [];
  for (const row of seasonRows) {
    if (!row.enabled || typeof row.word !== 'string' || row.word.length === 0) continue;
    if (!SEASONS.includes(row.season)) continue;
    entries.push({ word: row.word, season: row.season as Season });
  }
  const exclusionWords = new Set<string>();
  for (const row of exclusionRows) {
    if (typeof row.word === 'string' && row.word.length > 0) {
      exclusionWords.add(row.word);
    }
  }
  return {
    seasonWordDetector: new ListSeasonWordDetector(entries),
    exclusionWords,
  };
}

function isSenryuRulesPrismaClient(value: unknown): value is SenryuRulesPrismaClient {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as {
    senryuSeasonWord?: unknown;
    senryuExclusionWord?: unknown;
  };
  return (
    hasMethods(candidate.senryuSeasonWord, ['findMany']) &&
    hasMethods(candidate.senryuExclusionWord, ['findMany'])
  );
}

function hasMethods(value: unknown, methods: string[]): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return methods.every((method) => typeof record[method] === 'function');
}
