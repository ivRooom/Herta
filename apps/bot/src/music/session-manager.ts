import { isVcRecapActive } from '../voice/vc-recap-session-manager.js';
import { setMusicTerminalHandler, type MusicBackend, type MusicTerminalEvent } from './backend.js';
import { getMusicBackend } from './lavalink-backend.js';
import { MusicQueue, type QueuedTrack } from './music-queue.js';
import { classifyMusicQuery } from './query.js';

/**
 * 音楽セッション管理 (Guild 単位・プロセス内メモリのみ)。
 *
 * VC Recap と同じ割り切りで Bot 再起動を跨いだ復元は行わない。
 * VoiceConnection が Guild 単位で1本しか持てないため、Recap とは
 * 双方向排他にする (S0 #1167 確定):
 * - Recap 記録中の Guild では音楽を開始しない
 * - 音楽再生中の Guild では Recap を開始しない (vc-recap 側で isMusicActive を参照)
 *
 * 制御系 (S2 #1169) もここで扱う。キュー・ループ・音量・一時停止状態は
 * Herta 側が正本で、Lavalink への反映は MusicBackend 経由でのみ行う。
 * S3a (#1170) では保存済みプレイリストの直接投入 (requestTracks) と、
 * 再生開始の通知 (onTrackStarted、履歴記録用) を追加した。
 */

export interface MusicSessionConfig {
  maxQueueSize: number;
  /** キューが尽きてから退出するまでの猶予 (ms) */
  idleLeaveMs: number;
}

export const DEFAULT_IDLE_LEAVE_MS = 60_000;
export const DEFAULT_VOLUME = 100;

export type LoopMode = 'off' | 'track' | 'queue';

interface MusicSession {
  guildId: string;
  voiceChannelId: string;
  textChannelId: string;
  current: QueuedTrack | null;
  queue: MusicQueue;
  idleLeaveMs: number;
  idleTimer: NodeJS.Timeout | null;
  loopMode: LoopMode;
  paused: boolean;
  volume: number;
}

export type PlayRequestResult =
  | {
      status: 'playing';
      track: QueuedTrack;
      addedCount: number;
      loadedCount: number;
      playlistName: string | null;
    }
  | {
      status: 'queued';
      track: QueuedTrack;
      position: number;
      addedCount: number;
      loadedCount: number;
      playlistName: string | null;
    }
  | { status: 'recap_active' }
  | { status: 'backend_unavailable' }
  | { status: 'unsupported'; reason: 'spotify' | 'other-url' | 'empty' }
  | { status: 'not_found' }
  | { status: 'load_failed'; message: string }
  | { status: 'queue_full' }
  | { status: 'busy' };

export interface MusicQueueSnapshot {
  voiceChannelId: string;
  textChannelId: string;
  current: QueuedTrack | null;
  upcoming: QueuedTrack[];
  loopMode: LoopMode;
  paused: boolean;
  volume: number;
  /** 現在の再生位置 (ms)。取得できなければ null */
  positionMs: number | null;
}

export type SkipResult =
  | { status: 'skipped'; skipped: QueuedTrack; next: QueuedTrack | null }
  | { status: 'no_session' }
  | { status: 'not_playing' };

export type PauseResult =
  | { status: 'paused' }
  | { status: 'already_paused' }
  | { status: 'no_session' }
  | { status: 'not_playing' };

export type ResumeResult =
  | { status: 'resumed' }
  | { status: 'started_next'; track: QueuedTrack }
  | { status: 'already_playing' }
  | { status: 'no_session' }
  | { status: 'not_playing' };

export type StopResult =
  { status: 'stopped'; queuedCount: number } | { status: 'no_session' } | { status: 'not_playing' };

export type LoopResult = { status: 'set'; mode: LoopMode } | { status: 'no_session' };

export type ShuffleResult =
  | { status: 'shuffled'; count: number }
  | { status: 'too_few'; count: number }
  | { status: 'no_session' };

export type VolumeResult =
  | { status: 'set'; volume: number }
  | { status: 'invalid' }
  | { status: 'no_session' }
  | { status: 'not_playing' };

export type SeekResult =
  | { status: 'seeked'; positionMs: number }
  | { status: 'invalid_position' }
  | { status: 'out_of_range' }
  | { status: 'live_stream' }
  | { status: 'no_session' }
  | { status: 'not_playing' };

export type RemoveResult =
  { status: 'removed'; track: QueuedTrack } | { status: 'out_of_range' } | { status: 'no_session' };

export type ClearResult = { status: 'cleared'; count: number } | { status: 'no_session' };

export interface MusicSessionDeps {
  getBackend: () => MusicBackend | null;
  isRecapActive: (guildId: string) => boolean;
  /** 再生中の曲が変わったときの通知 (プラグインのパネル更新用)。 */
  onTrackChanged?: (guildId: string) => void;
  /**
   * 新しい曲の再生が実際に開始されたときの通知 (再生履歴の記録用、S3a #1170)。
   * トラックループでの再生し直しや一時停止からの再開では通知しない。
   */
  onTrackStarted?: (guildId: string, track: QueuedTrack) => void;
}

export interface MusicSessionManager {
  requestPlay(input: {
    guildId: string;
    voiceChannelId: string;
    textChannelId: string;
    requesterId: string;
    rawQuery: string;
    config: MusicSessionConfig;
  }): Promise<PlayRequestResult>;
  /**
   * 解決済みトラック (保存済みプレイリスト等) を直接キューへ投入する (S3a #1170)。
   * 検索・URL解決を経由しない以外は requestPlay と同じ進行規則に従う。
   */
  requestTracks(input: {
    guildId: string;
    voiceChannelId: string;
    textChannelId: string;
    requesterId: string;
    tracks: readonly QueuedTrack[];
    config: MusicSessionConfig;
    /** 結果表示用の由来名 (保存済みプレイリスト名など)。 */
    playlistName?: string | null;
  }): Promise<PlayRequestResult>;
  leave(guildId: string): Promise<boolean>;
  snapshot(guildId: string): MusicQueueSnapshot | null;
  isActive(guildId: string): boolean;
  handleTerminal(event: MusicTerminalEvent): Promise<void>;
  handleVoiceEmpty(guildId: string, voiceChannelId: string): Promise<void>;
  skip(guildId: string): Promise<SkipResult>;
  pause(guildId: string): Promise<PauseResult>;
  resume(guildId: string): Promise<ResumeResult>;
  stopPlayback(guildId: string): Promise<StopResult>;
  setLoopMode(guildId: string, mode: LoopMode): LoopResult;
  shuffleQueue(guildId: string): ShuffleResult;
  setVolume(guildId: string, volume: number): Promise<VolumeResult>;
  seek(guildId: string, positionMs: number): Promise<SeekResult>;
  removeFromQueue(guildId: string, position: number): RemoveResult;
  clearQueue(guildId: string): ClearResult;
}

export function createMusicSessionManager(deps: MusicSessionDeps): MusicSessionManager {
  const sessions = new Map<string, MusicSession>();
  const pendingStarts = new Set<string>();

  function notifyTrackChanged(session: MusicSession): void {
    deps.onTrackChanged?.(session.guildId);
  }

  function notifyTrackStarted(session: MusicSession): void {
    if (session.current) deps.onTrackStarted?.(session.guildId, session.current);
  }

  function clearIdleTimer(session: MusicSession): void {
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
  }

  function scheduleIdleLeave(session: MusicSession): void {
    clearIdleTimer(session);
    const timer = setTimeout(() => {
      void leave(session.guildId);
    }, session.idleLeaveMs);
    timer.unref?.();
    session.idleTimer = timer;
  }

  async function playCurrent(session: MusicSession): Promise<void> {
    const backend = deps.getBackend();
    if (!backend || !session.current) return;
    session.paused = false;
    await backend.play(session.guildId, session.current);
  }

  /**
   * current を次へ進める。キューが尽きたら現在の再生を止め idle 退出タイマーを張る。
   * haltCurrent は skip のように「まだ鳴っている曲を止めて進む」場合に使う
   * (終端イベント経由では曲は既に終わっている)。
   */
  async function advance(session: MusicSession, haltCurrent: boolean): Promise<void> {
    const backend = deps.getBackend();
    const next = session.queue.shift();
    session.current = next;
    session.paused = false;
    if (!next) {
      if (haltCurrent && backend) {
        await backend.stop(session.guildId).catch(() => undefined);
      }
      scheduleIdleLeave(session);
      notifyTrackChanged(session);
      return;
    }
    clearIdleTimer(session);
    try {
      await playCurrent(session);
    } catch {
      // 再生に失敗した曲はスキップして次へ進む (fail-soft)。
      await advance(session, false);
      return;
    }
    notifyTrackStarted(session);
    notifyTrackChanged(session);
  }

  async function leave(guildId: string): Promise<boolean> {
    const session = sessions.get(guildId);
    if (!session) return false;
    sessions.delete(guildId);
    clearIdleTimer(session);
    session.queue.clear();
    session.current = null;
    const backend = deps.getBackend();
    if (backend) {
      await backend.destroy(guildId).catch(() => undefined);
    }
    notifyTrackChanged(session);
    return true;
  }

  async function loadTracks(
    backend: MusicBackend,
    rawQuery: string,
    requesterId: string,
  ): Promise<
    | { status: 'tracks'; tracks: QueuedTrack[]; playlistName: string | null }
    | { status: 'not_found' }
    | { status: 'load_failed'; message: string }
  > {
    const query = classifyMusicQuery(rawQuery);
    if (query.kind === 'unsupported') {
      // requestPlay 側で判定済みだが、型を絞るためここでも返す。
      return { status: 'load_failed', message: '未対応のクエリです' };
    }
    const outcome = await backend.load(query);
    if (outcome.status === 'error') return { status: 'load_failed', message: outcome.message };
    if (outcome.status === 'empty') return { status: 'not_found' };
    return {
      status: 'tracks',
      playlistName: outcome.playlistName,
      tracks: outcome.tracks.map((track) => ({ ...track, requesterId })),
    };
  }

  interface EnqueueInput {
    guildId: string;
    voiceChannelId: string;
    textChannelId: string;
    config: MusicSessionConfig;
  }

  /**
   * 解決済みトラック列をセッションへ投入する共通処理。
   * 既存セッションがあればキュー追加 (停止中なら再生再開)、無ければ
   * Recap 排他と二重起動を確認して新規セッションを開始する。
   */
  async function enqueueLoadedTracks(
    input: EnqueueInput,
    tracks: readonly QueuedTrack[],
    playlistName: string | null,
  ): Promise<PlayRequestResult> {
    const backend = deps.getBackend();
    if (!backend || !backend.isReady()) return { status: 'backend_unavailable' };
    const [first, ...rest] = tracks;
    if (!first) return { status: 'not_found' };

    const existing = sessions.get(input.guildId);
    if (existing) {
      if (!existing.current) {
        // idle 退出待ち・停止中の間に来たリクエストは再生を再開する。
        clearIdleTimer(existing);
        existing.current = first;
        const addedRest = existing.queue.enqueue(rest);
        try {
          await backend.connect({
            guildId: existing.guildId,
            voiceChannelId: existing.voiceChannelId,
            textChannelId: existing.textChannelId,
          });
          await playCurrent(existing);
        } catch {
          existing.current = null;
          scheduleIdleLeave(existing);
          return { status: 'load_failed', message: '再生の開始に失敗しました' };
        }
        notifyTrackStarted(existing);
        notifyTrackChanged(existing);
        return {
          status: 'playing',
          track: first,
          addedCount: 1 + addedRest,
          loadedCount: tracks.length,
          playlistName,
        };
      }

      const position = existing.queue.size + 1;
      const added = existing.queue.enqueue(tracks);
      if (added === 0) return { status: 'queue_full' };
      return {
        status: 'queued',
        track: first,
        position,
        addedCount: added,
        loadedCount: tracks.length,
        playlistName,
      };
    }

    if (pendingStarts.has(input.guildId)) return { status: 'busy' };
    if (deps.isRecapActive(input.guildId)) return { status: 'recap_active' };

    pendingStarts.add(input.guildId);
    try {
      const session: MusicSession = {
        guildId: input.guildId,
        voiceChannelId: input.voiceChannelId,
        textChannelId: input.textChannelId,
        current: first,
        queue: new MusicQueue(input.config.maxQueueSize),
        idleLeaveMs: input.config.idleLeaveMs,
        idleTimer: null,
        loopMode: 'off',
        paused: false,
        volume: DEFAULT_VOLUME,
      };
      const addedRest = session.queue.enqueue(rest);
      sessions.set(input.guildId, session);
      try {
        await backend.connect({
          guildId: input.guildId,
          voiceChannelId: input.voiceChannelId,
          textChannelId: input.textChannelId,
        });
        await playCurrent(session);
      } catch {
        sessions.delete(input.guildId);
        await backend.destroy(input.guildId).catch(() => undefined);
        return { status: 'load_failed', message: 'VCへの接続または再生の開始に失敗しました' };
      }
      notifyTrackStarted(session);
      notifyTrackChanged(session);
      return {
        status: 'playing',
        track: first,
        addedCount: 1 + addedRest,
        loadedCount: tracks.length,
        playlistName,
      };
    } finally {
      pendingStarts.delete(input.guildId);
    }
  }

  async function requestPlay(input: {
    guildId: string;
    voiceChannelId: string;
    textChannelId: string;
    requesterId: string;
    rawQuery: string;
    config: MusicSessionConfig;
  }): Promise<PlayRequestResult> {
    const classified = classifyMusicQuery(input.rawQuery);
    if (classified.kind === 'unsupported') {
      return { status: 'unsupported', reason: classified.reason };
    }

    const backend = deps.getBackend();
    if (!backend || !backend.isReady()) return { status: 'backend_unavailable' };

    // 新規セッションの場合だけ、読み込み前に二重起動と Recap 排他を先に弾く
    // (enqueueLoadedTracks 側でも再確認する)。
    if (!sessions.has(input.guildId)) {
      if (pendingStarts.has(input.guildId)) return { status: 'busy' };
      if (deps.isRecapActive(input.guildId)) return { status: 'recap_active' };
    }

    const loaded = await loadTracks(backend, input.rawQuery, input.requesterId);
    if (loaded.status !== 'tracks') return loaded;
    return enqueueLoadedTracks(input, loaded.tracks, loaded.playlistName);
  }

  async function requestTracks(input: {
    guildId: string;
    voiceChannelId: string;
    textChannelId: string;
    requesterId: string;
    tracks: readonly QueuedTrack[];
    config: MusicSessionConfig;
    playlistName?: string | null;
  }): Promise<PlayRequestResult> {
    if (input.tracks.length === 0) return { status: 'not_found' };
    return enqueueLoadedTracks(input, input.tracks, input.playlistName ?? null);
  }

  async function handleTerminal(event: MusicTerminalEvent): Promise<void> {
    const session = sessions.get(event.guildId);
    if (!session) return;
    if (event.kind === 'disconnected') {
      await leave(event.guildId);
      return;
    }
    if (!session.current) return;
    // 既に進んだ曲に対する遅延・重複通知は無視する。
    if (event.encoded && event.encoded !== session.current.encoded) return;

    const finished = session.current;
    // トラックループ: 自然終了のときだけ同じ曲を再生し直す (失敗時は通常進行)。
    if (session.loopMode === 'track' && event.kind === 'ended') {
      try {
        await playCurrent(session);
        notifyTrackChanged(session);
        return;
      } catch {
        // 再生し直しに失敗したら通常の進行へフォールバックする。
      }
    }
    // キューループ: 終わった曲をキューの末尾へ戻してから進む。
    if (session.loopMode === 'queue' && event.kind === 'ended') {
      session.queue.enqueue([finished]);
    }
    await advance(session, false);
  }

  async function handleVoiceEmpty(guildId: string, voiceChannelId: string): Promise<void> {
    const session = sessions.get(guildId);
    if (!session || session.voiceChannelId !== voiceChannelId) return;
    await leave(guildId);
  }

  async function skip(guildId: string): Promise<SkipResult> {
    const session = sessions.get(guildId);
    if (!session) return { status: 'no_session' };
    if (!session.current) return { status: 'not_playing' };
    const skipped = session.current;
    // skip はループ (track / queue) の対象にしない: 常に次の曲へ進む。
    await advance(session, true);
    return { status: 'skipped', skipped, next: session.current };
  }

  async function pause(guildId: string): Promise<PauseResult> {
    const session = sessions.get(guildId);
    if (!session) return { status: 'no_session' };
    if (!session.current) return { status: 'not_playing' };
    if (session.paused) return { status: 'already_paused' };
    const backend = deps.getBackend();
    if (!backend) return { status: 'not_playing' };
    await backend.pause(guildId).catch(() => undefined);
    session.paused = true;
    return { status: 'paused' };
  }

  async function resume(guildId: string): Promise<ResumeResult> {
    const session = sessions.get(guildId);
    if (!session) return { status: 'no_session' };
    if (session.paused && session.current) {
      const backend = deps.getBackend();
      if (!backend) return { status: 'not_playing' };
      await backend.resume(guildId).catch(() => undefined);
      session.paused = false;
      return { status: 'resumed' };
    }
    if (!session.current) {
      // stop 後など、キューが残っていれば次の曲から再開する。
      if (session.queue.size === 0) return { status: 'not_playing' };
      await advance(session, false);
      return session.current
        ? { status: 'started_next', track: session.current }
        : { status: 'not_playing' };
    }
    return { status: 'already_playing' };
  }

  async function stopPlayback(guildId: string): Promise<StopResult> {
    const session = sessions.get(guildId);
    if (!session) return { status: 'no_session' };
    if (!session.current) return { status: 'not_playing' };
    const backend = deps.getBackend();
    if (backend) {
      await backend.stop(guildId).catch(() => undefined);
    }
    session.current = null;
    session.paused = false;
    // キューは保持する。退出は idle タイマーに任せる (resume / play で再開できる)。
    scheduleIdleLeave(session);
    notifyTrackChanged(session);
    return { status: 'stopped', queuedCount: session.queue.size };
  }

  function setLoopMode(guildId: string, mode: LoopMode): LoopResult {
    const session = sessions.get(guildId);
    if (!session) return { status: 'no_session' };
    session.loopMode = mode;
    return { status: 'set', mode };
  }

  function shuffleQueue(guildId: string): ShuffleResult {
    const session = sessions.get(guildId);
    if (!session) return { status: 'no_session' };
    const count = session.queue.size;
    if (count < 2) return { status: 'too_few', count };
    session.queue.shuffle();
    return { status: 'shuffled', count };
  }

  async function setVolume(guildId: string, volume: number): Promise<VolumeResult> {
    if (!Number.isInteger(volume) || volume < 0 || volume > 100) return { status: 'invalid' };
    const session = sessions.get(guildId);
    if (!session) return { status: 'no_session' };
    if (!session.current) return { status: 'not_playing' };
    const backend = deps.getBackend();
    if (!backend) return { status: 'not_playing' };
    await backend.setVolume(guildId, volume).catch(() => undefined);
    session.volume = volume;
    return { status: 'set', volume };
  }

  async function seek(guildId: string, positionMs: number): Promise<SeekResult> {
    if (!Number.isFinite(positionMs) || positionMs < 0) return { status: 'invalid_position' };
    const session = sessions.get(guildId);
    if (!session) return { status: 'no_session' };
    if (!session.current) return { status: 'not_playing' };
    if (session.current.durationMs === null) return { status: 'live_stream' };
    if (positionMs >= session.current.durationMs) return { status: 'out_of_range' };
    const backend = deps.getBackend();
    if (!backend) return { status: 'not_playing' };
    await backend.seek(guildId, Math.floor(positionMs)).catch(() => undefined);
    return { status: 'seeked', positionMs: Math.floor(positionMs) };
  }

  function removeFromQueue(guildId: string, position: number): RemoveResult {
    const session = sessions.get(guildId);
    if (!session) return { status: 'no_session' };
    const removed = session.queue.removeAt(position - 1);
    if (!removed) return { status: 'out_of_range' };
    return { status: 'removed', track: removed };
  }

  function clearQueue(guildId: string): ClearResult {
    const session = sessions.get(guildId);
    if (!session) return { status: 'no_session' };
    const count = session.queue.size;
    session.queue.clear();
    return { status: 'cleared', count };
  }

  return {
    requestPlay,
    requestTracks,
    leave,
    handleTerminal,
    handleVoiceEmpty,
    skip,
    pause,
    resume,
    stopPlayback,
    setLoopMode,
    shuffleQueue,
    setVolume,
    seek,
    removeFromQueue,
    clearQueue,
    snapshot(guildId) {
      const session = sessions.get(guildId);
      if (!session) return null;
      const backend = deps.getBackend();
      return {
        voiceChannelId: session.voiceChannelId,
        textChannelId: session.textChannelId,
        current: session.current,
        upcoming: session.queue.list(),
        loopMode: session.loopMode,
        paused: session.paused,
        volume: session.volume,
        positionMs: session.current ? (backend?.getPositionMs(guildId) ?? null) : null,
      };
    },
    isActive(guildId) {
      return sessions.has(guildId) || pendingStarts.has(guildId);
    },
  };
}

let trackChangeHandler: ((guildId: string) => void) | null = null;

/** プラグイン側が「再生中の曲が変わった」通知の受け口を登録する (パネル更新用)。 */
export function setMusicTrackChangeHandler(handler: (guildId: string) => void): void {
  trackChangeHandler = handler;
}

let trackStartedHandler: ((guildId: string, track: QueuedTrack) => void) | null = null;

/** プラグイン側が「新しい曲の再生が開始された」通知の受け口を登録する (履歴記録用)。 */
export function setMusicTrackStartedHandler(
  handler: (guildId: string, track: QueuedTrack) => void,
): void {
  trackStartedHandler = handler;
}

/** Bot プロセス全体で使う既定マネージャー (Lavalink backend + Recap 排他)。 */
export const musicSessionManager: MusicSessionManager = createMusicSessionManager({
  getBackend: () => getMusicBackend(),
  isRecapActive: (guildId) => isVcRecapActive(guildId),
  onTrackChanged: (guildId) => trackChangeHandler?.(guildId),
  onTrackStarted: (guildId, track) => trackStartedHandler?.(guildId, track),
});

setMusicTerminalHandler((event) => {
  void musicSessionManager.handleTerminal(event);
});

export function isMusicActive(guildId: string): boolean {
  return musicSessionManager.isActive(guildId);
}
