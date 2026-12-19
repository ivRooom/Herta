import { describe, expect, it, vi } from 'vitest';
import type { LoadOutcome, MusicBackend } from './backend.js';
import type { QueuedTrack } from './music-queue.js';
import { createMusicSessionManager } from './session-manager.js';

vi.mock('../voice/vc-recap-session-manager.js', () => ({
  isVcRecapActive: () => false,
}));
vi.mock('./lavalink-backend.js', () => ({
  getMusicBackend: () => null,
}));

function loaded(encoded: string) {
  return {
    encoded,
    title: `title-${encoded}`,
    author: 'author',
    durationMs: 180_000,
    uri: `https://example.invalid/${encoded}`,
  };
}

class FakeBackend implements MusicBackend {
  ready = true;
  loadOutcome: LoadOutcome = { status: 'empty' };
  loadError: Error | null = null;
  played: QueuedTrack[] = [];
  connectCalls = 0;
  destroyCalls = 0;
  failPlayEncoded = new Set<string>();

  isReady(): boolean {
    return this.ready;
  }
  async load(): Promise<LoadOutcome> {
    if (this.loadError) throw this.loadError;
    return this.loadOutcome;
  }
  async connect(): Promise<void> {
    this.connectCalls += 1;
  }
  async play(_guildId: string, track: QueuedTrack): Promise<void> {
    if (this.failPlayEncoded.has(track.encoded)) throw new Error('play failed');
    this.played.push(track);
  }
  async destroy(): Promise<void> {
    this.destroyCalls += 1;
  }
  pauseCalls = 0;
  resumeCalls = 0;
  stopCalls = 0;
  volumes: number[] = [];
  seeks: number[] = [];
  positionMs: number | null = null;
  async pause(): Promise<void> {
    this.pauseCalls += 1;
  }
  async resume(): Promise<void> {
    this.resumeCalls += 1;
  }
  async stop(): Promise<void> {
    this.stopCalls += 1;
  }
  async setVolume(_guildId: string, volume: number): Promise<void> {
    this.volumes.push(volume);
  }
  async seek(_guildId: string, positionMs: number): Promise<void> {
    this.seeks.push(positionMs);
  }
  getPositionMs(): number | null {
    return this.positionMs;
  }
}

function setup(recapActive = false) {
  const backend = new FakeBackend();
  const manager = createMusicSessionManager({
    getBackend: () => backend,
    isRecapActive: () => recapActive,
  });
  return { backend, manager };
}

const baseInput = {
  guildId: 'guild-1',
  voiceChannelId: 'vc-1',
  textChannelId: 'tc-1',
  requesterId: 'user-1',
  rawQuery: 'some song',
  config: { maxQueueSize: 200, idleLeaveMs: 60_000 },
};

function tracksOutcome(...encodeds: string[]): LoadOutcome {
  return { status: 'tracks', tracks: encodeds.map(loaded), playlistName: null };
}

describe('createMusicSessionManager.requestPlay', () => {
  it('新規再生: 先頭を再生し、残りをキューへ入れる', async () => {
    const { backend, manager } = setup();
    backend.loadOutcome = tracksOutcome('a', 'b');
    const result = await manager.requestPlay(baseInput);
    expect(result.status).toBe('playing');
    if (result.status === 'playing') {
      expect(result.track.encoded).toBe('a');
      expect(result.addedCount).toBe(2);
    }
    expect(backend.connectCalls).toBe(1);
    expect(backend.played.map((t) => t.encoded)).toEqual(['a']);
    const snapshot = manager.snapshot('guild-1');
    expect(snapshot?.current?.encoded).toBe('a');
    expect(snapshot?.upcoming.map((t) => t.encoded)).toEqual(['b']);
    expect(manager.isActive('guild-1')).toBe(true);
  });

  it('再生中の追加はキューへ入り、位置が返る', async () => {
    const { backend, manager } = setup();
    backend.loadOutcome = tracksOutcome('a', 'b');
    await manager.requestPlay(baseInput);
    backend.loadOutcome = tracksOutcome('c');
    const result = await manager.requestPlay(baseInput);
    expect(result.status).toBe('queued');
    if (result.status === 'queued') expect(result.position).toBe(2);
    expect(manager.snapshot('guild-1')?.upcoming.map((t) => t.encoded)).toEqual(['b', 'c']);
  });

  it('Recap 記録中は recap_active で開始しない', async () => {
    const { backend, manager } = setup(true);
    backend.loadOutcome = tracksOutcome('a');
    const result = await manager.requestPlay(baseInput);
    expect(result.status).toBe('recap_active');
    expect(backend.connectCalls).toBe(0);
    expect(manager.isActive('guild-1')).toBe(false);
  });

  it('backend が未準備なら backend_unavailable', async () => {
    const { backend, manager } = setup();
    backend.ready = false;
    const result = await manager.requestPlay(baseInput);
    expect(result.status).toBe('backend_unavailable');
  });

  it('Spotify URL は unsupported', async () => {
    const { manager } = setup();
    const result = await manager.requestPlay({
      ...baseInput,
      rawQuery: 'https://open.spotify.com/track/xyz',
    });
    expect(result).toEqual({ status: 'unsupported', reason: 'spotify' });
  });

  it('見つからなければ not_found でセッションを作らない', async () => {
    const { backend, manager } = setup();
    backend.loadOutcome = { status: 'empty' };
    const result = await manager.requestPlay(baseInput);
    expect(result.status).toBe('not_found');
    expect(manager.isActive('guild-1')).toBe(false);
  });

  it('load エラーは load_failed', async () => {
    const { backend, manager } = setup();
    backend.loadOutcome = { status: 'error', message: 'boom' };
    const result = await manager.requestPlay(baseInput);
    expect(result).toEqual({ status: 'load_failed', message: 'boom' });
  });

  it('キュー上限では queue_full / プレイリストは上限までで切り捨てる', async () => {
    const { backend, manager } = setup();
    backend.loadOutcome = tracksOutcome('a', 'b', 'c');
    const first = await manager.requestPlay({
      ...baseInput,
      config: { maxQueueSize: 1, idleLeaveMs: 60_000 },
    });
    expect(first.status).toBe('playing');
    if (first.status === 'playing') {
      expect(first.addedCount).toBe(2);
      expect(first.loadedCount).toBe(3);
    }
    backend.loadOutcome = tracksOutcome('d');
    const second = await manager.requestPlay({
      ...baseInput,
      config: { maxQueueSize: 1, idleLeaveMs: 60_000 },
    });
    expect(second.status).toBe('queue_full');
  });
});

describe('createMusicSessionManager の状態遷移', () => {
  it('曲の終了で次へ進み、尽きたら idle タイマーで退出する', async () => {
    const { backend, manager } = setup();
    backend.loadOutcome = tracksOutcome('a', 'b');
    await manager.requestPlay({ ...baseInput, config: { maxQueueSize: 10, idleLeaveMs: 30 } });

    await manager.handleTerminal({ guildId: 'guild-1', kind: 'ended', encoded: 'a' });
    expect(backend.played.map((t) => t.encoded)).toEqual(['a', 'b']);
    expect(manager.snapshot('guild-1')?.current?.encoded).toBe('b');

    // 既に進んだ曲への重複通知は無視する
    await manager.handleTerminal({ guildId: 'guild-1', kind: 'ended', encoded: 'a' });
    expect(backend.played.map((t) => t.encoded)).toEqual(['a', 'b']);

    await manager.handleTerminal({ guildId: 'guild-1', kind: 'ended', encoded: 'b' });
    expect(manager.snapshot('guild-1')?.current).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(manager.isActive('guild-1')).toBe(false);
    expect(backend.destroyCalls).toBeGreaterThanOrEqual(1);
  });

  it('再生に失敗した曲はスキップして次へ進む', async () => {
    const { backend, manager } = setup();
    backend.loadOutcome = tracksOutcome('a', 'b', 'c');
    backend.failPlayEncoded.add('b');
    await manager.requestPlay(baseInput);
    await manager.handleTerminal({ guildId: 'guild-1', kind: 'ended', encoded: 'a' });
    expect(backend.played.map((t) => t.encoded)).toEqual(['a', 'c']);
    expect(manager.snapshot('guild-1')?.current?.encoded).toBe('c');
  });

  it('disconnected でセッションを破棄する', async () => {
    const { backend, manager } = setup();
    backend.loadOutcome = tracksOutcome('a');
    await manager.requestPlay(baseInput);
    await manager.handleTerminal({ guildId: 'guild-1', kind: 'disconnected' });
    expect(manager.isActive('guild-1')).toBe(false);
    expect(backend.destroyCalls).toBe(1);
  });

  it('leave で退出し、snapshot が消える', async () => {
    const { backend, manager } = setup();
    backend.loadOutcome = tracksOutcome('a');
    await manager.requestPlay(baseInput);
    expect(await manager.leave('guild-1')).toBe(true);
    expect(manager.snapshot('guild-1')).toBeNull();
    expect(await manager.leave('guild-1')).toBe(false);
  });

  it('VC が無人になったら退出する (対象チャンネルのみ)', async () => {
    const { backend, manager } = setup();
    backend.loadOutcome = tracksOutcome('a');
    await manager.requestPlay(baseInput);
    await manager.handleVoiceEmpty('guild-1', 'other-vc');
    expect(manager.isActive('guild-1')).toBe(true);
    await manager.handleVoiceEmpty('guild-1', 'vc-1');
    expect(manager.isActive('guild-1')).toBe(false);
  });
});

describe('createMusicSessionManager の制御系 (S2)', () => {
  async function playing(queueEncodeds: string[] = ['b', 'c']) {
    const ctx = setup();
    ctx.backend.loadOutcome = tracksOutcome('a', ...queueEncodeds);
    await ctx.manager.requestPlay(baseInput);
    return ctx;
  }

  it('skip は次の曲へ進み、キューが尽きたら再生を止める', async () => {
    const { backend, manager } = await playing(['b']);
    const first = await manager.skip('guild-1');
    expect(first.status).toBe('skipped');
    if (first.status === 'skipped') {
      expect(first.skipped.encoded).toBe('a');
      expect(first.next?.encoded).toBe('b');
    }
    expect(backend.played.map((t) => t.encoded)).toEqual(['a', 'b']);
    const second = await manager.skip('guild-1');
    expect(second.status).toBe('skipped');
    if (second.status === 'skipped') expect(second.next).toBeNull();
    expect(backend.stopCalls).toBe(1);
    expect(manager.snapshot('guild-1')?.current).toBeNull();
  });

  it('skip はセッションが無ければ no_session、再生中でなければ not_playing', async () => {
    const { manager } = setup();
    expect(await manager.skip('guild-1')).toEqual({ status: 'no_session' });
    const { manager: manager2 } = await playing([]);
    await manager2.stopPlayback('guild-1');
    expect(await manager2.skip('guild-1')).toEqual({ status: 'not_playing' });
  });

  it('pause / resume の状態遷移', async () => {
    const { backend, manager } = await playing([]);
    expect(await manager.pause('guild-1')).toEqual({ status: 'paused' });
    expect(backend.pauseCalls).toBe(1);
    expect(manager.snapshot('guild-1')?.paused).toBe(true);
    expect(await manager.pause('guild-1')).toEqual({ status: 'already_paused' });
    expect(await manager.resume('guild-1')).toEqual({ status: 'resumed' });
    expect(backend.resumeCalls).toBe(1);
    expect(manager.snapshot('guild-1')?.paused).toBe(false);
    expect(await manager.resume('guild-1')).toEqual({ status: 'already_playing' });
  });

  it('stop はキューを保持し、resume で次の曲から再開できる', async () => {
    const { backend, manager } = await playing(['b']);
    const stopped = await manager.stopPlayback('guild-1');
    expect(stopped).toEqual({ status: 'stopped', queuedCount: 1 });
    expect(backend.stopCalls).toBe(1);
    const snapshot = manager.snapshot('guild-1');
    expect(snapshot?.current).toBeNull();
    expect(snapshot?.upcoming.map((t) => t.encoded)).toEqual(['b']);
    const resumed = await manager.resume('guild-1');
    expect(resumed.status).toBe('started_next');
    if (resumed.status === 'started_next') expect(resumed.track.encoded).toBe('b');
    expect(backend.played.map((t) => t.encoded)).toEqual(['a', 'b']);
  });

  it('ループ track: 自然終了で同じ曲を再生し直し、skip では進む', async () => {
    const { backend, manager } = await playing(['b']);
    expect(manager.setLoopMode('guild-1', 'track')).toEqual({ status: 'set', mode: 'track' });
    await manager.handleTerminal({ guildId: 'guild-1', kind: 'ended', encoded: 'a' });
    expect(backend.played.map((t) => t.encoded)).toEqual(['a', 'a']);
    expect(manager.snapshot('guild-1')?.current?.encoded).toBe('a');
    const skipped = await manager.skip('guild-1');
    expect(skipped.status).toBe('skipped');
    expect(manager.snapshot('guild-1')?.current?.encoded).toBe('b');
  });

  it('ループ queue: 終わった曲がキューの末尾へ戻る', async () => {
    const { manager } = await playing(['b']);
    manager.setLoopMode('guild-1', 'queue');
    await manager.handleTerminal({ guildId: 'guild-1', kind: 'ended', encoded: 'a' });
    const snapshot = manager.snapshot('guild-1');
    expect(snapshot?.current?.encoded).toBe('b');
    expect(snapshot?.upcoming.map((t) => t.encoded)).toEqual(['a']);
  });

  it('ループ off (既定): 終了で通常どおり進む', async () => {
    const { manager } = await playing(['b']);
    expect(manager.snapshot('guild-1')?.loopMode).toBe('off');
    await manager.handleTerminal({ guildId: 'guild-1', kind: 'ended', encoded: 'a' });
    const snapshot = manager.snapshot('guild-1');
    expect(snapshot?.current?.encoded).toBe('b');
    expect(snapshot?.upcoming).toEqual([]);
  });

  it('setLoopMode はセッションが無ければ no_session', () => {
    const { manager } = setup();
    expect(manager.setLoopMode('guild-1', 'track')).toEqual({ status: 'no_session' });
  });

  it('shuffle は2件以上で並び替え、1件以下は too_few', async () => {
    const { manager } = await playing(['b', 'c', 'd']);
    const result = manager.shuffleQueue('guild-1');
    expect(result.status).toBe('shuffled');
    expect(manager.snapshot('guild-1')?.upcoming).toHaveLength(3);
    const { manager: manager2 } = await playing([]);
    expect(manager2.shuffleQueue('guild-1')).toEqual({ status: 'too_few', count: 0 });
    const { manager: manager3 } = setup();
    expect(manager3.shuffleQueue('guild-1')).toEqual({ status: 'no_session' });
  });

  it('volume は 0〜100 の整数のみ受け付け、backend へ反映する', async () => {
    const { backend, manager } = await playing([]);
    expect(await manager.setVolume('guild-1', 50)).toEqual({ status: 'set', volume: 50 });
    expect(backend.volumes).toEqual([50]);
    expect(manager.snapshot('guild-1')?.volume).toBe(50);
    expect(await manager.setVolume('guild-1', 101)).toEqual({ status: 'invalid' });
    expect(await manager.setVolume('guild-1', -1)).toEqual({ status: 'invalid' });
    expect(await manager.setVolume('guild-1', 50.5)).toEqual({ status: 'invalid' });
    expect(backend.volumes).toEqual([50]);
  });

  it('seek は範囲・ライブ・未再生を検証する', async () => {
    const { backend, manager } = await playing([]);
    expect(await manager.seek('guild-1', 90_000)).toEqual({
      status: 'seeked',
      positionMs: 90_000,
    });
    expect(backend.seeks).toEqual([90_000]);
    expect(await manager.seek('guild-1', 180_000)).toEqual({ status: 'out_of_range' });
    expect(await manager.seek('guild-1', -1)).toEqual({ status: 'invalid_position' });
    expect(backend.seeks).toEqual([90_000]);
  });

  it('seek はライブ (durationMs=null) では live_stream', async () => {
    const { backend, manager } = setup();
    backend.loadOutcome = {
      status: 'tracks',
      tracks: [{ ...loaded('live'), durationMs: null }],
      playlistName: null,
    };
    await manager.requestPlay(baseInput);
    expect(await manager.seek('guild-1', 1000)).toEqual({ status: 'live_stream' });
  });

  it('remove は1始まりで削除し、範囲外は out_of_range', async () => {
    const { manager } = await playing(['b', 'c']);
    const removed = manager.removeFromQueue('guild-1', 2);
    expect(removed.status).toBe('removed');
    if (removed.status === 'removed') expect(removed.track.encoded).toBe('c');
    expect(manager.snapshot('guild-1')?.upcoming.map((t) => t.encoded)).toEqual(['b']);
    expect(manager.removeFromQueue('guild-1', 5)).toEqual({ status: 'out_of_range' });
    expect(manager.removeFromQueue('guild-1', 0)).toEqual({ status: 'out_of_range' });
  });

  it('clear はキューだけを空にし、再生中の曲は維持する', async () => {
    const { manager } = await playing(['b', 'c']);
    expect(manager.clearQueue('guild-1')).toEqual({ status: 'cleared', count: 2 });
    const snapshot = manager.snapshot('guild-1');
    expect(snapshot?.current?.encoded).toBe('a');
    expect(snapshot?.upcoming).toEqual([]);
    expect(manager.clearQueue('guild-1')).toEqual({ status: 'cleared', count: 0 });
  });

  it('snapshot に loopMode / paused / volume / positionMs が含まれる', async () => {
    const { backend, manager } = await playing([]);
    backend.positionMs = 42_000;
    const snapshot = manager.snapshot('guild-1');
    expect(snapshot?.loopMode).toBe('off');
    expect(snapshot?.paused).toBe(false);
    expect(snapshot?.volume).toBe(100);
    expect(snapshot?.positionMs).toBe(42_000);
    expect(snapshot?.textChannelId).toBe('tc-1');
  });
});

describe('createMusicSessionManager.requestTracks (S3a プレイリスト呼び出し)', () => {
  const storedInput = {
    guildId: 'guild-1',
    voiceChannelId: 'vc-1',
    textChannelId: 'tc-1',
    requesterId: 'user-2',
    config: { maxQueueSize: 200, idleLeaveMs: 60_000 },
  };

  function stored(...encodeds: string[]): QueuedTrack[] {
    return encodeds.map((encoded) => ({ ...loaded(encoded), requesterId: 'user-2' }));
  }

  it('新規セッションでは先頭を再生し、残りをキューへ入れる (検索を経由しない)', async () => {
    const { backend, manager } = setup();
    const result = await manager.requestTracks({
      ...storedInput,
      tracks: stored('x', 'y'),
      playlistName: 'お気に入り',
    });
    expect(result.status).toBe('playing');
    if (result.status === 'playing') {
      expect(result.track.encoded).toBe('x');
      expect(result.addedCount).toBe(2);
      expect(result.playlistName).toBe('お気に入り');
    }
    expect(backend.played.map((t) => t.encoded)).toEqual(['x']);
    expect(manager.snapshot('guild-1')?.upcoming.map((t) => t.encoded)).toEqual(['y']);
  });

  it('再生中はキューへ追加される', async () => {
    const { backend, manager } = setup();
    backend.loadOutcome = tracksOutcome('a');
    await manager.requestPlay(baseInput);
    const result = await manager.requestTracks({ ...storedInput, tracks: stored('x') });
    expect(result.status).toBe('queued');
    expect(manager.snapshot('guild-1')?.upcoming.map((t) => t.encoded)).toEqual(['x']);
  });

  it('空のトラック列は not_found', async () => {
    const { manager } = setup();
    const result = await manager.requestTracks({ ...storedInput, tracks: [] });
    expect(result.status).toBe('not_found');
    expect(manager.isActive('guild-1')).toBe(false);
  });

  it('Recap 記録中は recap_active で開始しない', async () => {
    const { backend, manager } = setup(true);
    const result = await manager.requestTracks({ ...storedInput, tracks: stored('x') });
    expect(result.status).toBe('recap_active');
    expect(backend.connectCalls).toBe(0);
  });

  it('backend が未準備なら backend_unavailable', async () => {
    const { backend, manager } = setup();
    backend.ready = false;
    const result = await manager.requestTracks({ ...storedInput, tracks: stored('x') });
    expect(result.status).toBe('backend_unavailable');
  });
});

describe('createMusicSessionManager の再生開始通知 (S3a 履歴記録)', () => {
  function setupWithStarted() {
    const backend = new FakeBackend();
    const started: Array<{ guildId: string; encoded: string }> = [];
    const manager = createMusicSessionManager({
      getBackend: () => backend,
      isRecapActive: () => false,
      onTrackStarted: (guildId, track) => started.push({ guildId, encoded: track.encoded }),
    });
    return { backend, manager, started };
  }

  it('初回再生と次の曲への進行で通知される', async () => {
    const { backend, manager, started } = setupWithStarted();
    backend.loadOutcome = tracksOutcome('a', 'b');
    await manager.requestPlay(baseInput);
    expect(started).toEqual([{ guildId: 'guild-1', encoded: 'a' }]);
    await manager.handleTerminal({ guildId: 'guild-1', kind: 'ended', encoded: 'a' });
    expect(started).toEqual([
      { guildId: 'guild-1', encoded: 'a' },
      { guildId: 'guild-1', encoded: 'b' },
    ]);
  });

  it('トラックループの再生し直しでは通知されない', async () => {
    const { backend, manager, started } = setupWithStarted();
    backend.loadOutcome = tracksOutcome('a');
    await manager.requestPlay(baseInput);
    manager.setLoopMode('guild-1', 'track');
    await manager.handleTerminal({ guildId: 'guild-1', kind: 'ended', encoded: 'a' });
    expect(backend.played.map((t) => t.encoded)).toEqual(['a', 'a']);
    expect(started).toEqual([{ guildId: 'guild-1', encoded: 'a' }]);
  });

  it('skip での進行と requestTracks での開始でも通知される', async () => {
    const { backend, manager, started } = setupWithStarted();
    backend.loadOutcome = tracksOutcome('a', 'b');
    await manager.requestPlay(baseInput);
    await manager.skip('guild-1');
    expect(started.map((entry) => entry.encoded)).toEqual(['a', 'b']);
    await manager.leave('guild-1');
    started.length = 0;
    await manager.requestTracks({
      guildId: 'guild-1',
      voiceChannelId: 'vc-1',
      textChannelId: 'tc-1',
      requesterId: 'user-2',
      tracks: [{ ...loaded('z'), requesterId: 'user-2' }],
      config: { maxQueueSize: 200, idleLeaveMs: 60_000 },
    });
    expect(started).toEqual([{ guildId: 'guild-1', encoded: 'z' }]);
  });
});
