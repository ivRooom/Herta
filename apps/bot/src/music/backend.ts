import type { QueuedTrack } from './music-queue.js';
import type { MusicQuery } from './query.js';

/**
 * 再生基盤 (Lavalink) への抽象境界。
 *
 * セッション管理・プラグインはこの interface だけに依存し、具体的な
 * クライアントライブラリ (lavalink-client / Shoukaku) は
 * lavalink-backend.ts の中に閉じる (S0 #1167 の確定事項)。
 */

export interface LoadedTrackInfo {
  encoded: string;
  title: string;
  author: string;
  durationMs: number | null;
  uri: string | null;
}

export type LoadOutcome =
  | { status: 'tracks'; tracks: LoadedTrackInfo[]; playlistName: string | null }
  | { status: 'empty' }
  | { status: 'error'; message: string };

export type MusicTerminalKind = 'ended' | 'failed' | 'disconnected';

export interface MusicTerminalEvent {
  guildId: string;
  kind: MusicTerminalKind;
  /** 終了したトラックの encoded。disconnected では未指定。 */
  encoded?: string;
}

export type MusicTerminalHandler = (event: MusicTerminalEvent) => void;

let terminalHandler: MusicTerminalHandler | null = null;

/** セッション管理側が終端イベントの受け口を登録する。 */
export function setMusicTerminalHandler(handler: MusicTerminalHandler): void {
  terminalHandler = handler;
}

export function emitMusicTerminal(event: MusicTerminalEvent): void {
  terminalHandler?.(event);
}

export interface MusicBackend {
  /** Lavalink へ接続済みで再生可能な状態か。 */
  isReady(): boolean;
  /** クエリを解決してトラック一覧を返す。失敗は例外ではなく outcome で表す。 */
  load(query: MusicQuery): Promise<LoadOutcome>;
  /** 指定 VC へ接続する (既存プレイヤーがあれば再利用する)。 */
  connect(input: { guildId: string; voiceChannelId: string; textChannelId: string }): Promise<void>;
  /** 1曲を即時再生する (キュー管理は Herta 側で行う)。 */
  play(guildId: string, track: QueuedTrack): Promise<void>;
  /** プレイヤーを破棄し VC から退出する。 */
  destroy(guildId: string): Promise<void>;
  /** 再生を一時停止する。 */
  pause(guildId: string): Promise<void>;
  /** 一時停止した再生を再開する。 */
  resume(guildId: string): Promise<void>;
  /** 現在の曲だけを止める (プレイヤーと VC 接続は維持する)。 */
  stop(guildId: string): Promise<void>;
  /** 音量を設定する (0〜100)。 */
  setVolume(guildId: string, volume: number): Promise<void>;
  /** 指定位置 (ms) へシークする。 */
  seek(guildId: string, positionMs: number): Promise<void>;
  /** 現在の再生位置 (ms)。プレイヤーが無ければ null。 */
  getPositionMs(guildId: string): number | null;
}
