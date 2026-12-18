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
