import { describe, expect, it, vi } from 'vitest';

vi.mock('../music/session-manager.js', () => ({
  DEFAULT_IDLE_LEAVE_MS: 60_000,
  musicSessionManager: {
    requestPlay: vi.fn(),
    requestTracks: vi.fn(async () => ({ status: 'not_found' })),
    leave: vi.fn(async () => false),
    snapshot: vi.fn(() => null),
    isActive: () => false,
    handleTerminal: vi.fn(async () => undefined),
    handleVoiceEmpty: vi.fn(async () => undefined),
    skip: vi.fn(async () => ({ status: 'no_session' })),
    pause: vi.fn(async () => ({ status: 'no_session' })),
    resume: vi.fn(async () => ({ status: 'no_session' })),
    stopPlayback: vi.fn(async () => ({ status: 'no_session' })),
    setLoopMode: vi.fn(() => ({ status: 'no_session' })),
    shuffleQueue: vi.fn(() => ({ status: 'no_session' })),
    setVolume: vi.fn(async () => ({ status: 'no_session' })),
    seek: vi.fn(async () => ({ status: 'no_session' })),
    removeFromQueue: vi.fn(() => ({ status: 'no_session' })),
    clearQueue: vi.fn(() => ({ status: 'no_session' })),
  },
  isMusicActive: () => false,
  setMusicTrackChangeHandler: vi.fn(),
  setMusicTrackStartedHandler: vi.fn(),
}));

const {
  buildMusicControlRows,
  buildNowPlayingEmbed,
  checkMusicControl,
  formatTrackLine,
  musicPlugin,
  normalizeMusicConfig,
  parseSeekPosition,
} = await import('./music.js');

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
    expect(subcommands).toEqual([
      'play',
      'queue',
      'leave',
      'skip',
      'pause',
      'resume',
      'stop',
      'nowplaying',
      'loop',
      'shuffle',
      'volume',
      'seek',
      'remove',
      'clear',
      'playlist',
      'recent',
    ]);
  });

  it('ボタン用の interactionCreate イベントを持つ', () => {
    const events = musicPlugin.provideEvents?.({} as never) ?? [];
    expect(events.map((e) => e.event)).toEqual(['voiceStateUpdate', 'interactionCreate']);
  });
});

describe('parseSeekPosition', () => {
  it('mm:ss 形式をパースする', () => {
    expect(parseSeekPosition('1:30')).toBe(90_000);
    expect(parseSeekPosition('0:05')).toBe(5_000);
    expect(parseSeekPosition('12:00')).toBe(720_000);
  });

  it('秒数のみも受け付ける', () => {
    expect(parseSeekPosition('90')).toBe(90_000);
  });

  it('解釈できない形式は null', () => {
    expect(parseSeekPosition('abc')).toBeNull();
    expect(parseSeekPosition('1:99')).toBeNull();
    expect(parseSeekPosition('')).toBeNull();
    expect(parseSeekPosition('-30')).toBeNull();
  });
});

describe('checkMusicControl', () => {
  const base = {
    userId: 'user-1',
    memberRoleIds: [] as string[],
    memberVoiceChannelId: 'vc-1',
    sessionVoiceChannelId: 'vc-1',
    requesterIds: ['user-9'],
  };

  it('DJ 未設定なら同じVCの参加者は全員操作できる', () => {
    expect(checkMusicControl({ ...base, djRoleIds: [] })).toEqual({ allowed: true });
  });

  it('VC 未参加・別VCは操作できない', () => {
    expect(checkMusicControl({ ...base, djRoleIds: [], memberVoiceChannelId: null })).toEqual({
      allowed: false,
      reason: 'not_in_voice_channel',
    });
    expect(checkMusicControl({ ...base, djRoleIds: [], memberVoiceChannelId: 'vc-2' })).toEqual({
      allowed: false,
      reason: 'not_same_voice_channel',
    });
  });

  it('DJ 設定時: リクエスト者本人は常時可', () => {
    expect(
      checkMusicControl({ ...base, djRoleIds: ['role-dj'], requesterIds: ['user-1'] }),
    ).toEqual({ allowed: true });
  });

  it('DJ 設定時: DJロール保持者は可、無関係なメンバーは不可', () => {
    expect(
      checkMusicControl({ ...base, djRoleIds: ['role-dj'], memberRoleIds: ['role-dj'] }),
    ).toEqual({ allowed: true });
    expect(checkMusicControl({ ...base, djRoleIds: ['role-dj'] })).toEqual({
      allowed: false,
      reason: 'forbidden',
    });
  });
});

describe('nowplaying パネル', () => {
  const snapshot = {
    voiceChannelId: 'vc-1',
    textChannelId: 'tc-1',
    current: {
      encoded: 'x',
      title: 'Song',
      author: 'Artist',
      durationMs: 180_000,
      uri: 'https://youtu.be/x',
      requesterId: '42',
    },
    upcoming: [],
    loopMode: 'off' as const,
    paused: false,
    volume: 80,
    positionMs: 60_000,
  };

  it('Embed に進捗と状態が含まれる', () => {
    const embed = buildNowPlayingEmbed(snapshot).toJSON();
    expect(embed.title).toBe('🎵 再生中');
    expect(embed.description).toContain('Song');
    expect(embed.description).toContain('1:00 / 3:00');
    expect(embed.description).toContain('音量: 80');
  });

  it('ボタン行に toggle / skip / stop / loop / 音量ボタンがある', () => {
    const rows = buildMusicControlRows(snapshot);
    const customIds = rows.flatMap((row) =>
      row.components.map((b) => (b.data as { custom_id?: string }).custom_id),
    );
    expect(customIds).toEqual([
      'music:toggle',
      'music:skip',
      'music:stop',
      'music:loop',
      'music:vol-down',
      'music:vol-up',
    ]);
  });

  it('一時停止中は toggle が再開表示になる', () => {
    const rows = buildMusicControlRows({ ...snapshot, paused: true });
    expect((rows[0]?.components[0]?.data as { label?: string } | undefined)?.label).toBe('再開');
  });
});
