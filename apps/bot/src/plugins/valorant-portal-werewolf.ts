import type { PrismaClient } from '@herta/db';
import type { Logger } from 'pino';
import { normalizeValorantConfig, type ValorantPortalDiscordPort } from './valorant.js';
import {
  resolveValorantTrollApiConfig,
  type ValorantTrollApiConfig,
} from './valorant-troll-gacha.js';
import {
  buildWerewolfPersonalView,
  buildWerewolfPublicView,
  type WerewolfPersonalView,
} from './valorant-werewolf-api.js';
import {
  abortValorantWerewolfGame,
  castValorantWerewolfVote,
  getValorantWerewolfOwnVote,
  getValorantWerewolfRevealed,
  getValorantWerewolfSecretForUser,
  getValorantWerewolfState,
  getValorantWerewolfVoteProgress,
  markValorantWerewolfSecretViewed,
  openValorantWerewolfVote,
  type WerewolfSecretForUser,
} from './valorant-werewolf-repository.js';
import {
  closeValorantWerewolfRoundAndSettle,
  retryValorantWerewolfPunishment,
  startValorantWerewolf,
} from './valorant-werewolf-service.js';
import { getValorantSession, type ValorantSessionSnapshot } from './valorant-session-repository.js';
import type {
  ValorantPortalMemberInfo,
  ValorantPortalWerewolfOperations,
  ValorantPortalWerewolfOutcome,
} from './valorant-portal-api.js';

/**
 * VALORANT ポータル API の人狼操作系の実体 (S6-W-H、Herta #1078)。
 *
 * ドメインは S4 のサービス / repository をそのまま使い、ここでは
 * Guild 設定の可否判定、本人用 view の組み立て、Discord Embed の
 * 状態連動 sync、投票期限の遅延締切 (lazy close) だけを行う。
 * 認可・状態再検査・行ロックによる直列化は Discord handler と同じ
 * repository / サービス側の担保をそのまま使う。
 *
 * 秘匿の不変条件:
 * - 部屋 view (get / list / mutation 応答) に秘密の縛りを含めない。
 *   view 組み立てでは秘密の種別だけを使い、縛り文そのものは
 *   DTO ビルダーへ渡さない。縛り文を返すのは secret 経路だけで、
 *   repository が「actor 本人が人狼」であることを検証したときのみ。
 * - 秘密の縛りと人狼 ID を pick session の `result` JSON へは
 *   一切書かない (S4 の不変条件。人狼の結果は game 行にのみある)。
 *
 * 可否の正本は Guild 設定 `trollWerewolfEnabled`。OFF の間は全ての
 * 人狼ルートが fail-closed (`werewolf_disabled`) に倒れ、一覧には
 * 部屋を出さない。新規の env / SSM フラグは作らない。
 */

export interface ValorantPortalWerewolfDeps {
  prisma: PrismaClient;
  guildId: string;
  discord: ValorantPortalDiscordPort;
  logger: Logger;
  /** roster 表示名の解決 (開始時の roster snapshot 用) */
  resolveDisplayNames: (userIds: readonly string[]) => Promise<ReadonlyMap<string, string>>;
  /** S1 Bot API の接続設定解決 (テスト差し替え用に任意) */
  resolveApiConfig?: () => ValorantTrollApiConfig | null;
  /** 秘密/罰ゲーム抽選の fetch 差し替え (テスト用) */
  fetcher?: typeof fetch;
}

const LIST_ROOMS_LIMIT = 20;

export function createValorantPortalWerewolfOperations(
  deps: ValorantPortalWerewolfDeps,
): ValorantPortalWerewolfOperations {
  const { prisma, guildId } = deps;
  const resolveApiConfig =
    deps.resolveApiConfig ?? (() => resolveValorantTrollApiConfig(process.env));
  const serviceOptions = { logger: deps.logger, fetcher: deps.fetcher };

  async function loadConfig() {
    const plugin = await prisma.guildPlugin.findUnique({
      where: { guildId_pluginId: { guildId, pluginId: 'valorant' } },
    });
    return { plugin, config: normalizeValorantConfig(plugin?.config) };
  }

  async function isEnabled(): Promise<boolean> {
    const { plugin, config } = await loadConfig();
    return Boolean(plugin?.enabled && config.enabled && config.werewolfEnabled);
  }

  /** 人狼部屋でなければ null (存在を伏せるため対象外と不存在を区別しない) */
  async function loadWerewolfSession(sessionId: string): Promise<ValorantSessionSnapshot | null> {
    const session = await getValorantSession(prisma, guildId, sessionId);
    if (!session || session.mode !== 'WEREWOLF') return null;
    return session;
  }

  async function syncWerewolf(session: ValorantSessionSnapshot): Promise<void> {
    await deps.discord.syncWerewolf(session).catch(() => false);
  }

  /**
   * 本人用 view を組み立てる。秘密の縛り文はここへ一切入れない
   * (人狼本人かどうかを示す真偽値だけが view に残る)。
   */
  async function buildView(
    sessionId: string,
    actor: ValorantPortalMemberInfo,
  ): Promise<WerewolfPersonalView | null> {
    const state = await getValorantWerewolfState(prisma, guildId, sessionId);
    if (!state) return null;
    const { session, game } = state;
    let votedCount = 0;
    if (game && (game.phase === 'VOTING' || game.phase === 'RUNOFF')) {
      const progress = await getValorantWerewolfVoteProgress(prisma, guildId, sessionId);
      votedCount = progress?.votedCount ?? 0;
    }
    const revealed =
      game && game.phase === 'RESOLVED'
        ? await getValorantWerewolfRevealed(prisma, guildId, sessionId)
        : null;
    let displayNames: ReadonlyMap<string, string> | undefined;
    if (!game && session.participants.length > 0) {
      displayNames = await deps
        .resolveDisplayNames(session.participants.map((entry) => entry.userId))
        .catch(() => new Map<string, string>());
    }
    const publicView = buildWerewolfPublicView(session, game, {
      votedCount,
      revealed,
      displayNames,
    });
    const secret = await getValorantWerewolfSecretForUser(prisma, guildId, sessionId, actor.userId);
    // 縛り文を view ビルダーへ渡さないための伏せ替え: 人狼本人である
    // ことだけを伝える種別に落とす (secretTroll は null のままになる)
    const redacted: WerewolfSecretForUser =
      secret.kind === 'werewolf' ? { kind: 'werewolf_not_ready' } : secret;
    const ownVoteTargetUserId = game
      ? await getValorantWerewolfOwnVote(prisma, sessionId, game.currentRound, actor.userId)
      : null;
    return buildWerewolfPersonalView(publicView, {
      viewerUserId: actor.userId,
      secret: redacted,
      ownVoteTargetUserId,
    });
  }

  async function viewOutcome(
    sessionId: string,
    actor: ValorantPortalMemberInfo,
    extra: Partial<Extract<ValorantPortalWerewolfOutcome, { status: 'ok' }>> = {},
  ): Promise<ValorantPortalWerewolfOutcome> {
    const view = await buildView(sessionId, actor);
    if (!view) return { status: 'missing' };
    return { status: 'ok', view, ...extra };
  }

  /**
   * 投票期限を過ぎていたら遅延締切する (Discord handler の
   * lazyCloseWerewolfIfExpired と同じ意味論: scheduler は入れず、
   * 読み取り・投票の入口を契機に締める)。締め切ったら true。
   */
  async function lazyCloseIfExpired(session: ValorantSessionSnapshot): Promise<boolean> {
    const progress = await getValorantWerewolfVoteProgress(prisma, guildId, session.id);
    const game = progress?.game;
    if (!game || (game.phase !== 'VOTING' && game.phase !== 'RUNOFF')) return false;
    if (!game.voteEndsAt || game.voteEndsAt.getTime() > Date.now()) return false;
    const settled = await closeValorantWerewolfRoundAndSettle(
      prisma,
      {
        guildId,
        sessionId: session.id,
        userId: session.creatorId,
        isAdmin: true,
        reason: 'expired',
        apiConfig: resolveApiConfig(),
      },
      serviceOptions,
    );
    if (settled.status !== 'ok') return false;
    await syncWerewolf(settled.session);
    return true;
  }

  /** 全メソッド共通の入口: 有効化ゲート + 人狼部屋の読み込み */
  async function gate(
    sessionId: string,
  ): Promise<
    | { ok: true; session: ValorantSessionSnapshot }
    | { ok: false; outcome: ValorantPortalWerewolfOutcome }
  > {
    if (!(await isEnabled())) return { ok: false, outcome: { status: 'werewolf_disabled' } };
    const session = await loadWerewolfSession(sessionId);
    if (!session) return { ok: false, outcome: { status: 'missing' } };
    return { ok: true, session };
  }

  return {
    isEnabled,

    async listRooms(actor) {
      if (!(await isEnabled())) return [];
      const rows = await prisma.valorantPickSession.findMany({
        where: {
          guildId,
          mode: 'WEREWOLF',
          OR: [
            { status: 'OPEN' },
            { creatorId: actor.userId },
            { participants: { some: { userId: actor.userId } } },
          ],
        },
        orderBy: [{ updatedAt: 'desc' }],
        take: LIST_ROOMS_LIMIT,
        include: { participants: { orderBy: [{ joinedAt: 'asc' }, { userId: 'asc' }] } },
      });
      const views: WerewolfPersonalView[] = [];
      for (const row of rows) {
        const view = await buildView(row.id, actor);
        if (view) views.push(view);
      }
      return views;
    },

    async getRoom(actor, sessionId) {
      const gated = await gate(sessionId);
      if (!gated.ok) return gated.outcome;
      await lazyCloseIfExpired(gated.session);
      return viewOutcome(sessionId, actor);
    },

    async getSecret(actor, sessionId) {
      if (!(await isEnabled())) return { status: 'werewolf_disabled' };
      const session = await loadWerewolfSession(sessionId);
      if (!session) return { status: 'missing' };
      const secret = await getValorantWerewolfSecretForUser(
        prisma,
        guildId,
        sessionId,
        actor.userId,
      );
      if (secret.kind === 'missing') return { status: 'missing' };
      if (secret.kind === 'werewolf') {
        // 閲覧記録は Discord の ephemeral 表示と同じく fail-soft
        await markValorantWerewolfSecretViewed(prisma, guildId, sessionId).catch(() => undefined);
      }
      return { status: 'ok', secret };
    },

    async start(actor, sessionId) {
      const gated = await gate(sessionId);
      if (!gated.ok) return gated.outcome;
      const { config } = await loadConfig();
      const displayNames = await deps
        .resolveDisplayNames(gated.session.participants.map((entry) => entry.userId))
        .catch(() => new Map<string, string>());
      const result = await startValorantWerewolf(
        prisma,
        {
          guildId,
          sessionId,
          userId: actor.userId,
          isAdmin: actor.isAdmin,
          displayNames,
          apiConfig: resolveApiConfig(),
          rarityFilter: config.trollGacha.rarityFilter,
        },
        serviceOptions,
      );
      if (result.status === 'ok') {
        await syncWerewolf(result.session);
        return viewOutcome(sessionId, actor);
      }
      if (result.status === 'assignment_failed') {
        // fail-closed: game は ASSIGNING のまま残り、同じ人狼・同じ
        // 冪等キーで開始リトライできる。view で状態を返す
        await syncWerewolf(result.session);
        return viewOutcome(sessionId, actor, {
          assignmentFailed: true,
          assignmentCode: result.code,
        });
      }
      if (result.status === 'not_werewolf') return { status: 'missing' };
      return { status: result.status };
    },

    async openVote(actor, sessionId) {
      const gated = await gate(sessionId);
      if (!gated.ok) return gated.outcome;
      const opened = await openValorantWerewolfVote(prisma, {
        guildId,
        id: sessionId,
        userId: actor.userId,
        isAdmin: actor.isAdmin,
      });
      if (opened.status !== 'ok') return { status: opened.status };
      await syncWerewolf(opened.session);
      return viewOutcome(sessionId, actor);
    },

    async castVote(actor, sessionId, targetUserId) {
      const gated = await gate(sessionId);
      if (!gated.ok) return gated.outcome;
      if (await lazyCloseIfExpired(gated.session)) {
        // 期限切れで締め切った場合、この投票は反映されない (Discord と同じ)
        return viewOutcome(sessionId, actor, { expired: true });
      }
      const state = await getValorantWerewolfState(prisma, guildId, sessionId);
      const game = state?.game;
      if (!game || (game.phase !== 'VOTING' && game.phase !== 'RUNOFF')) {
        return { status: 'not_voting' };
      }
      const cast = await castValorantWerewolfVote(prisma, {
        guildId,
        id: sessionId,
        voterUserId: actor.userId,
        targetUserId,
        round: game.currentRound,
      });
      if (cast.status !== 'ok') return { status: cast.status };
      if (cast.allVoted) {
        const settled = await closeValorantWerewolfRoundAndSettle(
          prisma,
          {
            guildId,
            sessionId,
            userId: actor.userId,
            isAdmin: actor.isAdmin,
            reason: 'all_voted',
            apiConfig: resolveApiConfig(),
          },
          serviceOptions,
        );
        if (settled.status === 'ok') {
          await syncWerewolf(settled.session);
          return viewOutcome(sessionId, actor);
        }
        // 締切側が失敗しても投票自体は記録済み。最新状態を返す
      }
      await syncWerewolf(gated.session);
      return viewOutcome(sessionId, actor);
    },

    async closeRoom(actor, sessionId) {
      const gated = await gate(sessionId);
      if (!gated.ok) return gated.outcome;
      const settled = await closeValorantWerewolfRoundAndSettle(
        prisma,
        {
          guildId,
          sessionId,
          userId: actor.userId,
          isAdmin: actor.isAdmin,
          reason: 'manual',
          apiConfig: resolveApiConfig(),
        },
        serviceOptions,
      );
      if (settled.status !== 'ok') return { status: settled.status };
      await syncWerewolf(settled.session);
      return viewOutcome(sessionId, actor);
    },

    async abortRoom(actor, sessionId) {
      const gated = await gate(sessionId);
      if (!gated.ok) return gated.outcome;
      const aborted = await abortValorantWerewolfGame(prisma, {
        guildId,
        id: sessionId,
        userId: actor.userId,
        isAdmin: actor.isAdmin,
      });
      if (aborted.status !== 'ok') {
        return { status: aborted.status === 'not_werewolf' ? 'missing' : aborted.status };
      }
      if (aborted.changed) await syncWerewolf(aborted.session);
      return viewOutcome(sessionId, actor);
    },

    async retryPunishment(actor, sessionId) {
      const gated = await gate(sessionId);
      if (!gated.ok) return gated.outcome;
      const retried = await retryValorantWerewolfPunishment(
        prisma,
        {
          guildId,
          sessionId,
          userId: actor.userId,
          isAdmin: actor.isAdmin,
          apiConfig: resolveApiConfig(),
        },
        serviceOptions,
      );
      if (retried.status !== 'ok') return { status: retried.status };
      await syncWerewolf(retried.session);
      return viewOutcome(sessionId, actor);
    },
  };
}
