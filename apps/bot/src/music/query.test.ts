import { describe, expect, it } from 'vitest';
import { classifyMusicQuery, toLavalinkQuery } from './query.js';

describe('classifyMusicQuery', () => {
  it('YouTube の動画URLを判定する', () => {
    expect(classifyMusicQuery('https://www.youtube.com/watch?v=abc123')).toEqual({
      kind: 'url',
      url: 'https://www.youtube.com/watch?v=abc123',
      source: 'youtube',
    });
    expect(classifyMusicQuery('https://youtu.be/abc123')?.kind).toBe('url');
  });

  it('YouTube プレイリストURLも URL として判定する', () => {
    const result = classifyMusicQuery('https://www.youtube.com/playlist?list=PLxxxx');
    expect(result.kind).toBe('url');
  });

  it('SoundCloud のURLを判定する', () => {
    expect(classifyMusicQuery('https://soundcloud.com/artist/track')).toEqual({
      kind: 'url',
      url: 'https://soundcloud.com/artist/track',
      source: 'soundcloud',
    });
  });

  it('Spotify のURLは S1 では unsupported (spotify)', () => {
    expect(classifyMusicQuery('https://open.spotify.com/track/xyz')).toEqual({
      kind: 'unsupported',
      reason: 'spotify',
    });
  });

  it('対応外ホストのURLは unsupported (other-url)', () => {
    expect(classifyMusicQuery('https://example.com/song.mp3')).toEqual({
      kind: 'unsupported',
      reason: 'other-url',
    });
  });

  it('素のテキストは YouTube 検索にする', () => {
    expect(classifyMusicQuery('米津玄師 Lemon')).toEqual({
      kind: 'search',
      text: '米津玄師 Lemon',
      source: 'youtube',
    });
  });

  it('sc: 接頭辞は SoundCloud 検索にする', () => {
    expect(classifyMusicQuery('sc:lofi beats')).toEqual({
      kind: 'search',
      text: 'lofi beats',
      source: 'soundcloud',
    });
  });

  it('空文字は unsupported (empty)', () => {
    expect(classifyMusicQuery('   ')).toEqual({ kind: 'unsupported', reason: 'empty' });
  });
});

describe('toLavalinkQuery', () => {
  it('検索は ytsearch: / scsearch: へ解決する', () => {
    expect(toLavalinkQuery({ kind: 'search', text: 'abc', source: 'youtube' })).toBe(
      'ytsearch:abc',
    );
    expect(toLavalinkQuery({ kind: 'search', text: 'abc', source: 'soundcloud' })).toBe(
      'scsearch:abc',
    );
  });

  it('URL はそのまま返す', () => {
    expect(toLavalinkQuery({ kind: 'url', url: 'https://youtu.be/x', source: 'youtube' })).toBe(
      'https://youtu.be/x',
    );
  });

  it('unsupported は null', () => {
    expect(toLavalinkQuery({ kind: 'unsupported', reason: 'spotify' })).toBeNull();
  });
});
