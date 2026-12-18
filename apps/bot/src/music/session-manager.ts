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
 */

export interface MusicSessionConfig {
  maxQueueSize: number;
  /** キューが尽きてから退出するまでの猶予 (ms) */
  idleLeaveMs: number;
}

export const DEFAULT_IDLE_LEAVE_MS = 60_000;

interface MusicSession {
  guildId: string;
  voiceChannelId: string;
  textChannelId: string;
  current: QueuedTrack | null;
  queue: MusicQueue;
  idleLeaveMs: number;
  idleTimer: NodeJS.Timeout | null;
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
  current: QueuedTrack | null;
  upcoming: QueuedTrack[];
}

export interface MusicSessionDeps {
  getBackend: () => MusicBackend | null;
  isRecapActive: (guildId: string) => boolean;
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
  leave(guildId: string): Promise<boolean>;
  snapshot(guildId: string): MusicQueueSnapshot | null;
  isActive(guildId: string): boolean;
  handleTerminal(event: MusicTerminalEvent): Promise<void>;
  handleVoiceEmpty(guildId: string, voiceChannelId: string): Promise<void>;
}

export function createMusicSessionManager(deps: MusicSessionDeps): MusicSessionManager {
  const sessions = new Map<string, MusicSession>();
  const pendingStarts = new Set<string>();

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
    await backend.play(session.guildId, session.current);
  }

  /** current を次へ進める。キューが尽きたら idle 退出タイマーを張る。 */
  async function advance(session: MusicSession): Promise<void> {
    const next = session.queue.shift();
    session.current = next;
    if (!next) {
      scheduleIdleLeave(session);
      return;
    }
    clearIdleTimer(session);
    try {
      await playCurrent(session);
    } catch {
      // 再生に失敗した曲はスキップして次へ進む (fail-soft)。
      await advance(session);
    }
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

    const existing = sessions.get(input.guildId);
    if (existing) {
      const loaded = await loadTracks(backend, input.rawQuery, input.requesterId);
      if (loaded.status !== 'tracks') return loaded;
      const [first, ...rest] = loaded.tracks;
      if (!first) return { status: 'not_found' };

      if (!existing.current) {
        // idle 退出待ちの間に来たリクエストは再生を再開する。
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
        return {
          status: 'playing',
          track: first,
          addedCount: 1 + addedRest,
          loadedCount: loaded.tracks.length,
          playlistName: loaded.playlistName,
        };
      }

      const position = existing.queue.size + 1;
      const added = existing.queue.enqueue(loaded.tracks);
      if (added === 0) return { status: 'queue_full' };
      return {
        status: 'queued',
        track: first,
        position,
        addedCount: added,
        loadedCount: loaded.tracks.length,
        playlistName: loaded.playlistName,
      };
    }

    if (pendingStarts.has(input.guildId)) return { status: 'busy' };
    if (deps.isRecapActive(input.guildId)) return { status: 'recap_active' };

    pendingStarts.add(input.guildId);
    try {
      const loaded = await loadTracks(backend, input.rawQuery, input.requesterId);
      if (loaded.status !== 'tracks') return loaded;
      const [first, ...rest] = loaded.tracks;
      if (!first) return { status: 'not_found' };

      const session: MusicSession = {
        guildId: input.guildId,
        voiceChannelId: input.voiceChannelId,
        textChannelId: input.textChannelId,
        current: first,
        queue: new MusicQueue(input.config.maxQueueSize),
        idleLeaveMs: input.config.idleLeaveMs,
        idleTimer: null,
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
      return {
        status: 'playing',
        track: first,
        addedCount: 1 + addedRest,
        loadedCount: loaded.tracks.length,
        playlistName: loaded.playlistName,
      };
    } finally {
      pendingStarts.delete(input.guildId);
    }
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
    await advance(session);
  }

  async function handleVoiceEmpty(guildId: string, voiceChannelId: string): Promise<void> {
    const session = sessions.get(guildId);
    if (!session || session.voiceChannelId !== voiceChannelId) return;
    await leave(guildId);
  }

  return {
    requestPlay,
    leave,
    handleTerminal,
    handleVoiceEmpty,
    snapshot(guildId) {
      const session = sessions.get(guildId);
      if (!session) return null;
      return {
        voiceChannelId: session.voiceChannelId,
        current: session.current,
        upcoming: session.queue.list(),
      };
    },
    isActive(guildId) {
      return sessions.has(guildId) || pendingStarts.has(guildId);
    },
  };
}

/** Bot プロセス全体で使う既定マネージャー (Lavalink backend + Recap 排他)。 */
export const musicSessionManager: MusicSessionManager = createMusicSessionManager({
  getBackend: () => getMusicBackend(),
  isRecapActive: (guildId) => isVcRecapActive(guildId),
});

setMusicTerminalHandler((event) => {
  void musicSessionManager.handleTerminal(event);
});

export function isMusicActive(guildId: string): boolean {
  return musicSessionManager.isActive(guildId);
}
