/**
 * `/music play` の入力文字列を種別判定し、Lavalink へ渡す検索クエリへ解決する。
 *
 * S1 の対応範囲 (Issue #1168 / S0 #1167):
 * - YouTube URL (動画・プレイリスト)
 * - SoundCloud URL
 * - 曲名検索 (YouTube `ytsearch:` / `sc:` 接頭辞で SoundCloud `scsearch:`)
 * Spotify 等の URL は S3 で対応するため、ここでは unsupported として弾く。
 * 任意の http(s) URL は SSRF 面を広げないため対象外 (S0 確定)。
 */

export type MusicQuery =
  | { kind: 'url'; url: string; source: 'youtube' | 'soundcloud' }
  | { kind: 'search'; text: string; source: 'youtube' | 'soundcloud' }
  | { kind: 'unsupported'; reason: 'spotify' | 'other-url' | 'empty' };

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
]);

const SOUNDCLOUD_HOSTS = new Set(['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com']);

const SPOTIFY_HOSTS = new Set(['open.spotify.com', 'play.spotify.com']);

function parseUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

export function classifyMusicQuery(raw: string): MusicQuery {
  const input = raw.trim();
  if (!input) return { kind: 'unsupported', reason: 'empty' };

  // `sc:` 接頭辞は SoundCloud 検索の明示指定。それ以外は素のテキストとして扱う。
  const scPrefix = /^sc:(.+)$/is.exec(input);
  if (scPrefix && !parseUrl(input)) {
    const text = scPrefix[1]!.trim();
    return text
      ? { kind: 'search', text, source: 'soundcloud' }
      : { kind: 'unsupported', reason: 'empty' };
  }

  const url = parseUrl(input);
  if (url && !/\s/.test(input)) {
    const host = url.hostname.toLowerCase();
    if (YOUTUBE_HOSTS.has(host)) return { kind: 'url', url: url.toString(), source: 'youtube' };
    if (SOUNDCLOUD_HOSTS.has(host)) {
      return { kind: 'url', url: url.toString(), source: 'soundcloud' };
    }
    if (SPOTIFY_HOSTS.has(host)) return { kind: 'unsupported', reason: 'spotify' };
    return { kind: 'unsupported', reason: 'other-url' };
  }

  return { kind: 'search', text: input, source: 'youtube' };
}

/** Lavalink の loadtracks へ渡す identifier を組み立てる。 */
export function toLavalinkQuery(query: MusicQuery): string | null {
  switch (query.kind) {
    case 'url':
      return query.url;
    case 'search':
      return query.source === 'soundcloud' ? `scsearch:${query.text}` : `ytsearch:${query.text}`;
    case 'unsupported':
      return null;
  }
}
