import { describe, expect, it, vi } from 'vitest';

vi.mock('../music/session-manager.js', () => ({
  DEFAULT_IDLE_LEAVE_MS: 60_000,
  musicSessionManager: {
    requestPlay: vi.fn(),
    leave: vi.fn(async () => false),
    snapshot: vi.fn(() => null),
    isActive: () => false,
    handleTerminal: vi.fn(async () => undefined),
    handleVoiceEmpty: vi.fn(async () => undefined),
  },
  isMusicActive: () => false,
}));

const { formatTrackLine, musicPlugin, normalizeMusicConfig } = await import('./music.js');

describe('normalizeMusicConfig', () => {
  it('既定値は enabled=false / maxQueueSize=200', () => {
    expect(normalizeMusicConfig(undefined)).toEqual({
      enabled: false,
      allowedChannelIds: [],
      djRoleIds: [],
      maxQueueSize: 200,
    });
    expect(normalizeMusicConfig({})).toEqual({
      enabled: false,
      allowedChannelIds: [],
      djRoleIds: [],
      maxQueueSize: 200,
    });
  });

  it('ID 配列は雪片形式のみ・重複除去・上限で正規化する', () => {
    const config = normalizeMusicConfig({
      enabled: true,
      allowedChannelIds: ['123', 'abc', '123', '456'],
      djRoleIds: ['789'],
      maxQueueSize: 50,
    });
    expect(config.enabled).toBe(true);
    expect(config.allowedChannelIds).toEqual(['123', '456']);
    expect(config.djRoleIds).toEqual(['789']);
    expect(config.maxQueueSize).toBe(50);
  });

  it('maxQueueSize は 1〜1000 に丸める', () => {
    expect(normalizeMusicConfig({ maxQueueSize: 0 }).maxQueueSize).toBe(1);
    expect(normalizeMusicConfig({ maxQueueSize: 5000 }).maxQueueSize).toBe(1000);
    expect(normalizeMusicConfig({ maxQueueSize: 'x' }).maxQueueSize).toBe(200);
  });
});

describe('formatTrackLine', () => {
  it('長さとリクエスト者を表示する', () => {
    const line = formatTrackLine({
      encoded: 'x',
      title: 'Song',
      author: 'Artist',
      durationMs: 125_000,
      uri: 'https://youtu.be/x',
      requesterId: '42',
    });
    expect(line).toBe('[Song](https://youtu.be/x) — Artist (2:05) ・ <@42>');
  });

  it('durationMs が null の場合はライブ表示', () => {
    const line = formatTrackLine({
      encoded: 'x',
      title: 'Song',
      author: 'Artist',
      durationMs: null,
      uri: null,
      requesterId: '42',
    });
    expect(line).toBe('Song — Artist (ライブ) ・ <@42>');
  });
});

describe('musicPlugin', () => {
  it('manifest と /music コマンド定義を持つ', () => {
    expect(musicPlugin.manifest.id).toBe('music');
    const commands = musicPlugin.provideCommands?.({} as never) ?? [];
    expect(commands).toHaveLength(1);
    expect(commands[0]?.definition.name).toBe('music');
    const subcommands = commands[0]?.definition.subcommands?.map((s) => s.name) ?? [];
    expect(subcommands).toEqual(['play', 'queue', 'leave']);
  });
});
