import type { Client } from 'discord.js';
import { LavalinkManager } from 'lavalink-client';
import type { Logger } from '@herta/logger';
import {
  emitMusicTerminal,
  type LoadOutcome,
  type MusicBackend,
  type MusicTerminalEvent,
} from './backend.js';
import type { QueuedTrack } from './music-queue.js';
import { toLavalinkQuery, type MusicQuery } from './query.js';

/**
 * Lavalink v4 + lavalink-client による MusicBackend 実装。
 *
 * 疎通スパイク結果 (2026-12-18, Issue #1168):
 * - lavalink-client 2.11.2 の Manager は nodes / sendToShard / init({id, username}) /
 *   sendRawData(packet) という標準形で、discord.js 14 の guild.shard.send と
 *   client の raw パケット転送だけで voice adapter が完結することを型レベルで確認した。
 * - 実 Lavalink / 実 Discord を使う疎通はこの VM に Docker が無く行えないため、
 *   本番着地後の canary で確認する (PR に明記)。
 *
 * キューは lavalink-client 側では使わず (autoSkip: false)、Herta 側の
 * MusicQueue が正本。ここでは load / connect / play / destroy と
 * 終端イベントの正規化だけを行う。
 */

const TERMINAL_DEDUPE_WINDOW_MS = 2_500;

interface LavalinkBackendOptions {
  host: string;
  port: number;
  password: string;
}

class LavalinkBackend implements MusicBackend {
  private readonly lastTerminalAt = new Map<string, number>();

  constructor(
    private readonly manager: LavalinkManager,
    private readonly logger: Logger,
  ) {
    manager.on('trackEnd', (player, track, payload) => {
      // replaced / stopped は Herta 側の操作起因なので終端として扱わない。
      if (payload.reason !== 'finished' && payload.reason !== 'loadFailed') return;
      this.forwardTerminal({
        guildId: player.guildId,
        kind: payload.reason === 'finished' ? 'ended' : 'failed',
        encoded: track?.encoded ?? undefined,
      });
    });
    manager.on('trackError', (player, track) => {
      this.forwardTerminal({
        guildId: player.guildId,
        kind: 'failed',
        encoded: track?.encoded ?? undefined,
      });
    });
    manager.on('trackStuck', (player, track) => {
      this.forwardTerminal({
        guildId: player.guildId,
        kind: 'failed',
        encoded: track?.encoded ?? undefined,
      });
    });
    manager.on('queueEnd', (player, track) => {
      this.forwardTerminal({
        guildId: player.guildId,
        kind: 'ended',
        encoded: track?.encoded ?? undefined,
      });
    });
    manager.on('playerDisconnect', (player) => {
      this.forwardTerminal({ guildId: player.guildId, kind: 'disconnected' });
    });
    manager.on('playerSocketClosed', (player, payload) => {
      // 4014 は Discord 側から切断された恒久状態。それ以外は再接続を待つ。
      if (payload.code !== 4014) return;
      this.forwardTerminal({ guildId: player.guildId, kind: 'disconnected' });
    });
  }

  /** trackEnd と queueEnd 等の二重通知を抑える (同一トラックの終端は1回だけ)。 */
  private forwardTerminal(event: MusicTerminalEvent): void {
    const key =
      event.kind === 'disconnected'
        ? `${event.guildId}:disconnected`
        : `${event.guildId}:${event.encoded ?? ''}`;
    const now = Date.now();
    const last = this.lastTerminalAt.get(key);
    if (last !== undefined && now - last < TERMINAL_DEDUPE_WINDOW_MS) return;
    this.lastTerminalAt.set(key, now);
    emitMusicTerminal(event);
  }

  isReady(): boolean {
    for (const node of this.manager.nodeManager.nodes.values()) {
      if (node.connected) return true;
    }
    return false;
  }

  async load(query: MusicQuery): Promise<LoadOutcome> {
    const identifier = toLavalinkQuery(query);
    if (!identifier) return { status: 'error', message: '解決できないクエリです' };
    const node = this.manager.nodeManager.leastUsedNodes()[0];
    if (!node) return { status: 'error', message: '利用可能な音楽基盤がありません' };
    try {
      // identifier 側で ytsearch:/scsearch: を付けているため source は渡さない
      // (渡すとライブラリ側で接頭辞が二重に付くおそれがある)。
      const result = await node.search({ query: identifier }, undefined);
      if (result.exception) {
        return { status: 'error', message: result.exception.message ?? '読み込みに失敗しました' };
      }
      const tracks = result.tracks.filter((track) => track.encoded);
      if (tracks.length === 0) return { status: 'empty' };
      return {
        status: 'tracks',
        tracks: tracks.map((track) => ({
          encoded: track.encoded!,
          title: track.info.title,
          author: track.info.author,
          durationMs: track.info.isStream ? null : (track.info.duration ?? null),
          uri: track.info.uri ?? null,
        })),
        playlistName: result.playlist?.name ?? null,
      };
    } catch (error) {
      this.logger.warn({ err: error }, 'Lavalink でのトラック解決に失敗しました');
      return { status: 'error', message: '音楽基盤への接続に失敗しました' };
    }
  }

  async connect(input: {
    guildId: string;
    voiceChannelId: string;
    textChannelId: string;
  }): Promise<void> {
    const player = this.manager.createPlayer({
      guildId: input.guildId,
      voiceChannelId: input.voiceChannelId,
      textChannelId: input.textChannelId,
      selfDeaf: true,
      selfMute: false,
    });
    if (!player.connected) {
      await player.connect();
    }
  }

  async play(guildId: string, track: QueuedTrack): Promise<void> {
    const player = this.manager.getPlayer(guildId);
    if (!player) throw new Error('Lavalink プレイヤーが存在しません');
    // lavalink-client の play は encoded 指定が正規の経路 (情報は encoded から復元される)。
    await player.play({
      track: { encoded: track.encoded, requester: track.requesterId },
    });
  }

  async destroy(guildId: string): Promise<void> {
    await this.manager.destroyPlayer(guildId, 'music session ended');
  }

  async pause(guildId: string): Promise<void> {
    const player = this.manager.getPlayer(guildId);
    if (!player) throw new Error('Lavalink プレイヤーが存在しません');
    await player.pause();
  }

  async resume(guildId: string): Promise<void> {
    const player = this.manager.getPlayer(guildId);
    if (!player) throw new Error('Lavalink プレイヤーが存在しません');
    await player.resume();
  }

  async stop(guildId: string): Promise<void> {
    const player = this.manager.getPlayer(guildId);
    if (!player) return;
    // Herta 側でキューを管理するため、Lavalink 側キューの破棄は行わない。
    // stopPlaying 由来の trackEnd (reason: stopped) は終端イベントとして扱わない
    // (コンストラクタの trackEnd ハンドラで除外済み)。
    await player.stopPlaying(false);
  }

  async setVolume(guildId: string, volume: number): Promise<void> {
    const player = this.manager.getPlayer(guildId);
    if (!player) throw new Error('Lavalink プレイヤーが存在しません');
    await player.setVolume(volume);
  }

  async seek(guildId: string, positionMs: number): Promise<void> {
    const player = this.manager.getPlayer(guildId);
    if (!player) throw new Error('Lavalink プレイヤーが存在しません');
    await player.seek(positionMs);
  }

  getPositionMs(guildId: string): number | null {
    const player = this.manager.getPlayer(guildId);
    if (!player) return null;
    return player.position ?? null;
  }
}

let backend: LavalinkBackend | null = null;
let managerRef: LavalinkManager | null = null;

export function resolveLavalinkBackendOptions(
  env: NodeJS.ProcessEnv = process.env,
): LavalinkBackendOptions | null {
  const host = env['LAVALINK_HOST']?.trim();
  const password = env['LAVALINK_PASSWORD']?.trim();
  if (!host || !password) return null;
  const port = Number.parseInt(env['LAVALINK_PORT'] ?? '2333', 10);
  return { host, port: Number.isFinite(port) ? port : 2333, password };
}

/**
 * Bot の ClientReady 後に1回だけ呼ぶ。env が無ければ音楽基盤なしで起動する
 * (プラグイン側は backend_unavailable として fail-soft する)。
 */
export async function initLavalinkBackend(client: Client, logger: Logger): Promise<boolean> {
  if (managerRef) return true;
  const options = resolveLavalinkBackendOptions();
  if (!options) {
    logger.info('LAVALINK_HOST / LAVALINK_PASSWORD が未設定のため音楽再生基盤を無効化します');
    return false;
  }
  if (!client.user) return false;

  const manager = new LavalinkManager({
    nodes: [
      {
        id: 'herta-main',
        host: options.host,
        port: options.port,
        authorization: options.password,
        secure: false,
      },
    ],
    sendToShard: (guildId, payload) => {
      const guild = client.guilds.cache.get(guildId);
      guild?.shard.send(payload);
    },
    client: { id: client.user.id, username: client.user.username },
    autoSkip: false,
  });
  manager.nodeManager.on('error', (node, error) => {
    logger.warn({ err: error, nodeId: node.id }, 'Lavalink ノードでエラーが発生しました');
  });
  manager.nodeManager.on('disconnect', (node, reason) => {
    logger.warn({ nodeId: node.id, reason }, 'Lavalink ノードが切断されました');
  });

  backend = new LavalinkBackend(manager, logger);
  managerRef = manager;
  await manager.init({ id: client.user.id, username: client.user.username });
  logger.info({ host: options.host, port: options.port }, 'Lavalink 音楽再生基盤を初期化しました');
  return true;
}

/** discord.js の raw パケットを Lavalink へ転送する (bot.ts から呼ぶ)。 */
export function forwardRawVoicePacket(packet: unknown): void {
  if (!managerRef) return;
  void managerRef
    .sendRawData(packet as Parameters<LavalinkManager['sendRawData']>[0])
    .catch(() => undefined);
}

export function getMusicBackend(): MusicBackend | null {
  return backend;
}
