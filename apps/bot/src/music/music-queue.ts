/**
 * 音楽セッションの再生待ちキュー。
 *
 * Lavalink 側のキューは使わず、Herta 側で保持する (S0 設計)。
 * これによりクライアントライブラリ (lavalink-client / Shoukaku) の
 * 差し替えがセッション管理へ漏れない。
 */

export interface QueuedTrack {
  /** Lavalink の base64 エンコード済みトラック */
  encoded: string;
  title: string;
  author: string;
  /** 再生時間 (ms)。ライブ配信等は null */
  durationMs: number | null;
  uri: string | null;
  /** リクエストした Discord ユーザー ID */
  requesterId: string;
}

export class MusicQueue {
  private items: QueuedTrack[] = [];

  constructor(private readonly maxSize: number) {}

  get size(): number {
    return this.items.length;
  }

  /** 残り容量。current はキューに含めないため、ここでは待ち件数だけを見る。 */
  get remainingCapacity(): number {
    return Math.max(0, this.maxSize - this.items.length);
  }

  /**
   * 容量の範囲で先頭から追加し、実際に追加できた件数を返す。
   * プレイリストの一括追加で上限を超えた分は切り捨てる用途を想定する。
   */
  enqueue(tracks: readonly QueuedTrack[]): number {
    const accepted = tracks.slice(0, this.remainingCapacity);
    this.items.push(...accepted);
    return accepted.length;
  }

  /** 次に再生する曲を取り出す。空なら null。 */
  shift(): QueuedTrack | null {
    return this.items.shift() ?? null;
  }

  peek(): QueuedTrack | null {
    return this.items[0] ?? null;
  }

  clear(): void {
    this.items = [];
  }

  /** 0始まりの位置にある曲を取り除いて返す。範囲外なら null。 */
  removeAt(index: number): QueuedTrack | null {
    if (!Number.isInteger(index) || index < 0 || index >= this.items.length) return null;
    return this.items.splice(index, 1)[0] ?? null;
  }

  /** キューの順番をシャッフルする (Fisher–Yates)。乱数源はテスト用に差し替え可能。 */
  shuffle(random: () => number = Math.random): void {
    for (let i = this.items.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      const current = this.items[i]!;
      this.items[i] = this.items[j]!;
      this.items[j] = current;
    }
  }

  /** 表示用のスナップショット (先頭から limit 件)。 */
  list(limit?: number): QueuedTrack[] {
    return limit === undefined ? [...this.items] : this.items.slice(0, limit);
  }
}
