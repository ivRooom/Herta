import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import {
  BIRTHDAY_CARD_BACKGROUND_MAX_BYTES,
  BIRTHDAY_CARD_BACKGROUND_MAX_PIXELS,
  inspectBirthdayCardBackgroundImage,
} from '@herta/shared';
import sharp from 'sharp';

const BACKGROUND_FETCH_TIMEOUT_MS = 5_000;
const BACKGROUND_FETCH_MAX_REDIRECTS = 3;

/**
 * テスト差し替え用の依存。既定では実 fetch と実 DNS 解決を使う。
 * 宛先検証は接続前に行うため、DNS 解決も差し替え可能にしている。
 * signal を渡すと、取得全体 (DNS 解決・接続・リダイレクト検証) が
 * その期限を共有する。渡さない場合は既定のタイムアウトを使う。
 */
export interface BirthdayCardBackgroundFetchDependencies {
  fetchFn?: typeof fetch;
  resolveHost?: (hostname: string, signal?: AbortSignal) => Promise<string[]>;
  signal?: AbortSignal;
}

async function defaultResolveHost(hostname: string): Promise<string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

/**
 * Downloads the Admin-uploaded card background the ivrm-web API
 * pointed at (settings.card.backgroundUrl, #986 S5c). Only https
 * URLs are accepted, and every destination — the initial URL and
 * each redirect hop — is validated before connecting: IP literals
 * and all DNS-resolved addresses must be public, so loopback,
 * private, link-local and other non-global destinations are
 * rejected (SSRF guard). Redirects are followed manually so a
 * hop is never requested before it has been validated. DNS
 * resolution waits share the fetch deadline, so a slow resolver
 * cannot hold the caller past it. The body
 * is read under the shared background byte cap, and the bytes
 * must pass both the header inspection and a real sharp decode
 * before they are trusted as a card background. Every failure
 * resolves to null so the caller falls back to the Studio-stored
 * background / preset chain instead of failing the delivery.
 * The URL is never logged: fetch errors can embed it, so callers
 * log only the fallback itself.
 */
export async function fetchBirthdayCardBackgroundImage(
  urlValue: string,
  dependencies: BirthdayCardBackgroundFetchDependencies = {},
): Promise<Buffer | null> {
  const fetchFn = dependencies.fetchFn ?? fetch;
  const resolveHost = dependencies.resolveHost ?? defaultResolveHost;

  let url: URL;
  try {
    url = new URL(urlValue);
  } catch {
    return null;
  }

  const signal = dependencies.signal ?? AbortSignal.timeout(BACKGROUND_FETCH_TIMEOUT_MS);
  let response: Response | null = null;
  let current = url;
  for (let hop = 0; hop <= BACKGROUND_FETCH_MAX_REDIRECTS; hop += 1) {
    if (current.protocol !== 'https:') return null;
    if (!(await isPublicDestination(current, resolveHost, signal))) return null;

    let candidate: Response;
    try {
      candidate = await fetchFn(current, {
        signal,
        cache: 'no-store',
        redirect: 'manual',
      });
    } catch {
      return null;
    }

    if (candidate.status >= 300 && candidate.status < 400) {
      const location = candidate.headers.get('location');
      if (!location || hop === BACKGROUND_FETCH_MAX_REDIRECTS) return null;
      try {
        current = new URL(location, current);
      } catch {
        return null;
      }
      continue;
    }

    response = candidate;
    break;
  }
  if (!response) return null;

  if (!response.ok || !response.body) return null;
  if (response.url) {
    try {
      if (new URL(response.url).protocol !== 'https:') return null;
    } catch {
      return null;
    }
  }
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > BIRTHDAY_CARD_BACKGROUND_MAX_BYTES) return null;

  const bytes = await readBoundedBody(response.body);
  if (!bytes) return null;
  if (!inspectBirthdayCardBackgroundImage(bytes)) return null;
  try {
    // Header inspection alone cannot prove the payload decodes;
    // force a full decode through sharp at a trivial output size
    // before trusting the bytes as a background.
    await sharp(bytes, { limitInputPixels: BIRTHDAY_CARD_BACKGROUND_MAX_PIXELS })
      .resize(1, 1)
      .toBuffer();
  } catch {
    return null;
  }
  return bytes;
}

/**
 * 接続先が公開アドレスだけかどうか。IP リテラルはそのもの、ホスト名は
 * DNS 解決した全アドレスを検査し、1つでも非公開が混ざれば拒否する
 * (ラウンドロビンやリバインディングで内部宛先が混入する経路を塞ぐ)。
 * 解決に失敗した場合も fail-closed で拒否する。DNS 解決の待ち時間も
 * 取得全体の共有 deadline で打ち切る (解決が長引いて signal が
 * abort しても、ここで待たずに拒否して呼び出し側のフォールバック
 * へ進めるようにする)。
 */
async function isPublicDestination(
  url: URL,
  resolveHost: (hostname: string, signal?: AbortSignal) => Promise<string[]>,
  signal: AbortSignal,
): Promise<boolean> {
  let hostname = url.hostname;
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    hostname = hostname.slice(1, -1);
  }
  const normalized = hostname.toLowerCase().replace(/\.$/, '');
  if (normalized === 'localhost' || normalized.endsWith('.localhost')) return false;

  if (isIP(hostname)) return isPublicIpAddress(hostname);

  const addresses = await resolveHostWithinDeadline(resolveHost, hostname, signal);
  if (!addresses || addresses.length === 0) return false;
  return addresses.every((address) => isPublicIpAddress(address));
}

/**
 * DNS 解決を共有 deadline で打ち切る。解決自体は基盤側で続くことが
 * あるが、呼び出し側の待ちは deadline で終わらせ、期限切れ・解決
 * 失敗はいずれも null (fail-closed) に倒す。
 */
async function resolveHostWithinDeadline(
  resolveHost: (hostname: string, signal?: AbortSignal) => Promise<string[]>,
  hostname: string,
  signal: AbortSignal,
): Promise<string[] | null> {
  if (signal.aborted) return null;
  let onAbort: (() => void) | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      reject(new Error('background fetch deadline exceeded during DNS resolution'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([resolveHost(hostname, signal), deadline]);
  } catch {
    return null;
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/** グローバルに到達可能なアドレスだけを true とする (特殊用途レンジは全て拒否) */
export function isPublicIpAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPublicIpv4Address(address);
  if (family === 6) {
    const groups = parseIpv6Groups(address);
    return groups !== null && isPublicIpv6Groups(groups);
  }
  return false;
}

function isPublicIpv4Address(address: string): boolean {
  const octets = address.split('.').map((part) => Number(part));
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet))) return false;
  return isPublicIpv4Octets(octets as [number, number, number, number]);
}

function isPublicIpv4Octets([a, b, c]: [number, number, number, number]): boolean {
  if (a === 0) return false; // 0.0.0.0/8: "this host on this network"
  if (a === 10) return false; // 10.0.0.0/8: private
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64.0.0/10: CGNAT shared
  if (a === 127) return false; // 127.0.0.0/8: loopback
  if (a === 169 && b === 254) return false; // 169.254.0.0/16: link-local
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16.0.0/12: private
  if (a === 192 && b === 0 && c === 0) return false; // 192.0.0.0/24: IETF special registry
  if (a === 192 && b === 0 && c === 2) return false; // 192.0.2.0/24: TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return false; // 192.88.99.0/24: 6to4 relay (deprecated)
  if (a === 192 && b === 168) return false; // 192.168.0.0/16: private
  if (a === 198 && (b === 18 || b === 19)) return false; // 198.18.0.0/15: benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // 198.51.100.0/24: TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // 203.0.113.0/24: TEST-NET-3
  if (a >= 224) return false; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved (incl. broadcast)
  return true;
}

function isPublicIpv6Groups(groups: number[]): boolean {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (groups.every((group) => group === 0)) return false; // :: unspecified
  if (
    g0 === 0 &&
    g1 === 0 &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0 &&
    g6 === 0 &&
    g7 === 1
  ) {
    return false; // ::1 loopback
  }
  // IPv4-mapped (::ffff:0:0/96) と NAT64 well-known (64:ff9b::/96) は
  // 埋め込まれた IPv4 側の規則で判定する
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isPublicIpv4Octets([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]);
  }
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isPublicIpv4Octets([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]);
  }
  // IPv4-translated (::ffff:0:0:0/96) も埋め込み IPv4 の規則で判定する
  // (IPv4-mapped とは 0xffff の位置が異なるため、上の分岐では拾えない)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return isPublicIpv4Octets([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]);
  }
  // IPv4-compatible (::/96, 16進表記) も埋め込み IPv4 の規則で判定する
  // (:: と ::1 は上のチェックで既に拒否済み)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isPublicIpv4Octets([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]);
  }
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001) return false; // 64:ff9b:1::/48 local-use NAT64
  if (g0 === 0x2002) {
    // 2002::/16 6to4: g1・g2 に埋め込まれた IPv4 を IPv4 側の規則で判定する
    return isPublicIpv4Octets([g1 >> 8, g1 & 0xff, g2 >> 8, g2 & 0xff]);
  }
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return false; // 100::/64 discard-only
  if (g0 === 0x2001 && g1 === 0x0002 && g2 === 0) return false; // 2001:2::/48 benchmarking
  if (g0 === 0x3fff && (g1 & 0xf000) === 0) return false; // 3fff::/20 documentation
  if (g0 === 0x2001 && g1 === 0x0db8) return false; // 2001:db8::/32 documentation
  if (g0 === 0x2001 && g1 === 0) return false; // 2001::/32 Teredo (IPv4 を埋め込む)
  if ((g0 & 0xfe00) === 0xfc00) return false; // fc00::/7 unique local
  if ((g0 & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
  if ((g0 & 0xffc0) === 0xfec0) return false; // fec0::/10 site-local (deprecated)
  if ((g0 & 0xff00) === 0xff00) return false; // ff00::/8 multicast
  return true;
}

/** IPv6 アドレスを8グループの数値列へ展開する。末尾の埋め込み IPv4 表記にも対応 */
function parseIpv6Groups(address: string): number[] | null {
  let rest = address;
  let embedded: [number, number] | null = null;
  if (rest.includes('.')) {
    const lastColon = rest.lastIndexOf(':');
    if (lastColon < 0) return null;
    const ipv4Part = rest.slice(lastColon + 1);
    if (isIP(ipv4Part) !== 4) return null;
    const octets = ipv4Part.split('.').map((part) => Number(part)) as [
      number,
      number,
      number,
      number,
    ];
    embedded = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]];
    rest = rest.slice(0, lastColon);
  }

  const halves = rest.split('::');
  if (halves.length > 2) return null;
  const parsePart = (part: string): number[] | null => {
    if (part === '') return [];
    const groups: number[] = [];
    for (const piece of part.split(':')) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(piece)) return null;
      groups.push(Number.parseInt(piece, 16));
    }
    return groups;
  };

  const head = parsePart(halves[0] ?? '');
  if (head === null) return null;
  const tail = halves.length === 2 ? parsePart(halves[1] ?? '') : [];
  if (tail === null) return null;

  const embeddedCount = embedded ? 2 : 0;
  const explicitCount = head.length + tail.length + embeddedCount;
  if (halves.length === 2) {
    if (explicitCount >= 8) return null;
    return [...head, ...new Array<number>(8 - explicitCount).fill(0), ...tail, ...(embedded ?? [])];
  }
  if (explicitCount !== 8) return null;
  return [...head, ...tail, ...(embedded ?? [])];
}

async function readBoundedBody(body: ReadableStream<Uint8Array>): Promise<Buffer | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > BIRTHDAY_CARD_BACKGROUND_MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(
    chunks.map((chunk) => Buffer.from(chunk)),
    total,
  );
}
