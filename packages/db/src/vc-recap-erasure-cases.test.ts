import assert from 'node:assert/strict';
import type { PrismaClient } from '@prisma/client';
import test from 'node:test';
import {
  beginVcRecapErasureExecution,
  completeVcRecapErasureCase,
  createVcRecapErasureCase,
  decideVcRecapErasureCase,
  failVcRecapErasureCase,
  findOpenVcRecapErasureCase,
  isVcRecapErasureTicketLinkEnabled,
  linkVcRecapErasureCaseTicket,
  releaseVcRecapErasureFence,
  resolveVcRecapErasureCaseForDecision,
  VcRecapErasureCaseConflictError,
  type VcRecapErasureCaseRecord,
} from './vc-recap-erasure-cases.js';

const USER_ID = '688313716055343104';

type CaseRow = VcRecapErasureCaseRecord;

function makeRow(overrides: Partial<CaseRow> = {}): CaseRow {
  const now = new Date('2026-11-28T00:00:00Z');
  return {
    id: 'case-row-1',
    requestId: 'request-1',
    userId: USER_ID,
    guildId: null,
    ticketId: null,
    scope: 'all',
    recordingIds: [],
    reason: null,
    status: 'requested',
    requestedAt: now,
    decidedAt: null,
    decidedBy: null,
    executedAt: null,
    verifiedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

interface CaseWhere {
  userId?: string;
  id?: string;
  ticketId?: string | null;
  status?: { in: string[] };
}

interface FenceRow {
  userId: string;
  storageDeletionVerifiedAt: Date | null;
}

/** where (userId / id / ticketId / status in) を実際に評価するインメモリ fake。 */
function makeFakePrisma(initialRows: CaseRow[] = [], initialFences: FenceRow[] = []) {
  const rows = [...initialRows];
  const fences = [...initialFences];
  const createCalls: Array<Record<string, unknown>> = [];
  const matchesWhere = (row: CaseRow, where: CaseWhere) => {
    if (where.userId !== undefined && row.userId !== where.userId) return false;
    if (where.id !== undefined && row.id !== where.id) return false;
    if (where.ticketId !== undefined && row.ticketId !== where.ticketId) return false;
    if (where.status && !where.status.in.includes(row.status)) return false;
    return true;
  };
  const delegate = {
    findFirst: async (args: { where: CaseWhere }) =>
      rows
        .filter((row) => matchesWhere(row, args.where))
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0] ?? null,
    findUnique: async (args: { where: { id: string } }) =>
      rows.find((row) => row.id === args.where.id) ?? null,
    create: async ({ data }: { data: Record<string, unknown> }) => {
      createCalls.push(data);
      const row = makeRow({
        id: `case-row-${rows.length + 1}`,
        requestId: data['requestId'] as string,
        userId: data['userId'] as string,
        guildId: (data['guildId'] as string | null) ?? null,
        scope: data['scope'] as string,
        recordingIds: data['recordingIds'] as string[],
        reason: (data['reason'] as string | null) ?? null,
        status: data['status'] as string,
      });
      rows.push(row);
      return row;
    },
    update: async (args: { where: { id: string }; data: Partial<CaseRow> }) => {
      const row = rows.find((candidate) => candidate.id === args.where.id);
      if (!row) throw new Error('record_not_found');
      Object.assign(row, args.data);
      return row;
    },
    updateMany: async (args: { where: CaseWhere; data: Partial<CaseRow> }) => {
      const targets = rows.filter((row) => matchesWhere(row, args.where));
      for (const row of targets) Object.assign(row, args.data);
      return { count: targets.length };
    },
  };
  const fenceDelegate = {
    updateMany: async (args: {
      where: { userId: string };
      data: { storageDeletionVerifiedAt: Date };
    }) => {
      const targets = fences.filter((fence) => fence.userId === args.where.userId);
      for (const fence of targets) {
        fence.storageDeletionVerifiedAt = args.data.storageDeletionVerifiedAt;
      }
      return { count: targets.length };
    },
    deleteMany: async (args: { where: { userId: string } }) => {
      const before = fences.length;
      for (let index = fences.length - 1; index >= 0; index -= 1) {
        if (fences[index]!.userId === args.where.userId) fences.splice(index, 1);
      }
      return { count: before - fences.length };
    },
  };
  const client = {
    $transaction: async (run: (tx: unknown) => Promise<unknown>) =>
      run({
        $queryRawUnsafe: async () => [],
        vcRecapErasureCase: delegate,
        vcRecapErasureRequest: fenceDelegate,
      }),
    vcRecapErasureCase: delegate,
    vcRecapErasureRequest: fenceDelegate,
  } as unknown as PrismaClient;
  return { client, rows, fences, createCalls };
}

test('チケット連携フラグは env が厳密に true のときだけ有効', () => {
  assert.equal(isVcRecapErasureTicketLinkEnabled({}), false);
  assert.equal(
    isVcRecapErasureTicketLinkEnabled({ VC_RECAP_ERASURE_TICKET_LINK_ENABLED: 'true' }),
    true,
  );
  assert.equal(
    isVcRecapErasureTicketLinkEnabled({ VC_RECAP_ERASURE_TICKET_LINK_ENABLED: 'false' }),
    false,
  );
  assert.equal(
    isVcRecapErasureTicketLinkEnabled({ VC_RECAP_ERASURE_TICKET_LINK_ENABLED: '1' }),
    false,
  );
});

test('未完了ケースが無ければ新規ケースを requested で登録する', async () => {
  const { client, createCalls } = makeFakePrisma();
  const result = await createVcRecapErasureCase(client, {
    userId: USER_ID,
    guildId: 'guild-1',
    reason: '退会のため',
    requestId: 'request-new',
  });
  assert.equal(result.created, true);
  assert.equal(result.erasureCase.requestId, 'request-new');
  assert.equal(result.erasureCase.status, 'requested');
  assert.equal(result.erasureCase.scope, 'all');
  assert.equal(result.erasureCase.guildId, 'guild-1');
  // 理由は Herta 側のケースにのみ保持される (Web へ送る経路はこの層に無い)。
  assert.equal(result.erasureCase.reason, '退会のため');
  assert.equal(createCalls.length, 1);
});

test('requestId を省略すると UUID が採番される', async () => {
  const { client } = makeFakePrisma();
  const result = await createVcRecapErasureCase(client, { userId: USER_ID });
  assert.equal(result.created, true);
  assert.match(
    result.erasureCase.requestId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );
  assert.equal(result.erasureCase.guildId, null);
  assert.equal(result.erasureCase.reason, null);
});

test('未完了ケースがある間は新規ケースを作らず既存を返す (重複抑止・冪等)', async () => {
  const existing = makeRow({ requestId: 'request-open', status: 'requested' });
  const { client, createCalls } = makeFakePrisma([existing]);
  const first = await createVcRecapErasureCase(client, {
    userId: USER_ID,
    requestId: 'request-dup',
  });
  assert.equal(first.created, false);
  assert.equal(first.erasureCase.requestId, 'request-open');
  const second = await createVcRecapErasureCase(client, { userId: USER_ID });
  assert.equal(second.created, false);
  assert.equal(second.erasureCase.requestId, 'request-open');
  assert.equal(createCalls.length, 0);
});

test('審査中相当の各状態 (on_hold / approved / executing / failed) も未完了として重複を抑止する', async () => {
  for (const status of ['on_hold', 'approved', 'executing', 'failed']) {
    const { client, createCalls } = makeFakePrisma([makeRow({ status })]);
    const result = await createVcRecapErasureCase(client, { userId: USER_ID });
    assert.equal(result.created, false, `status=${status}`);
    assert.equal(createCalls.length, 0, `status=${status}`);
  }
});

test('却下・完了したケースは新しい申請を妨げない', async () => {
  for (const status of ['rejected', 'completed']) {
    const { client, createCalls } = makeFakePrisma([makeRow({ status })]);
    const result = await createVcRecapErasureCase(client, {
      userId: USER_ID,
      requestId: 'request-next',
    });
    assert.equal(result.created, true, `status=${status}`);
    assert.equal(result.erasureCase.requestId, 'request-next');
    assert.equal(createCalls.length, 1, `status=${status}`);
  }
});

const TICKET_ID = 'TK-82EBA51C6B26';

test('T3: decided の解決は ticketId 紐付け済みケースを最優先する', async () => {
  const linked = makeRow({ id: 'case-linked', ticketId: TICKET_ID, status: 'completed' });
  const open = makeRow({ id: 'case-open', requestId: 'request-open', status: 'requested' });
  const { client } = makeFakePrisma([open, linked]);
  const resolved = await resolveVcRecapErasureCaseForDecision(client, {
    ticketId: TICKET_ID,
    requesterDiscordUserId: USER_ID,
  });
  assert.equal(resolved?.id, 'case-linked');
});

test('T3: ticketId 未紐付けなら依頼者の未完了ケースへ解決し、無ければ null', async () => {
  const open = makeRow({ id: 'case-open', status: 'on_hold' });
  const { client } = makeFakePrisma([open]);
  const resolved = await resolveVcRecapErasureCaseForDecision(client, {
    ticketId: TICKET_ID,
    requesterDiscordUserId: USER_ID,
  });
  assert.equal(resolved?.id, 'case-open');
  const empty = makeFakePrisma([makeRow({ status: 'completed' })]);
  assert.equal(
    await resolveVcRecapErasureCaseForDecision(empty.client, {
      ticketId: TICKET_ID,
      requesterDiscordUserId: USER_ID,
    }),
    null,
  );
});

test('T3: ticketId の埋め込みは冪等で、別の ticketId は競合にする', async () => {
  const { client } = makeFakePrisma([makeRow({ id: 'case-1', ticketId: null })]);
  const linked = await linkVcRecapErasureCaseTicket(client, 'case-1', TICKET_ID);
  assert.equal(linked.ticketId, TICKET_ID);
  const again = await linkVcRecapErasureCaseTicket(client, 'case-1', TICKET_ID);
  assert.equal(again.ticketId, TICKET_ID);
  await assert.rejects(
    linkVcRecapErasureCaseTicket(client, 'case-1', 'TK-FFFFFFFFFFFF'),
    VcRecapErasureCaseConflictError,
  );
});

test('T3: 決定の反映は冪等で、両立しない決定は競合にする', async () => {
  const { client, rows } = makeFakePrisma([makeRow({ id: 'case-1', status: 'requested' })]);
  const approved = await decideVcRecapErasureCase(client, 'case-1', {
    decision: 'approved',
    decidedBy: '111111111111111111',
  });
  assert.equal(approved.status, 'approved');
  assert.ok(approved.decidedAt instanceof Date);
  assert.equal(approved.decidedBy, '111111111111111111');
  const reapproved = await decideVcRecapErasureCase(client, 'case-1', {
    decision: 'approved',
    decidedBy: '222222222222222222',
  });
  assert.equal(reapproved.status, 'approved');
  assert.equal(reapproved.decidedBy, '111111111111111111');
  await assert.rejects(
    decideVcRecapErasureCase(client, 'case-1', { decision: 'rejected' }),
    VcRecapErasureCaseConflictError,
  );
  assert.equal(rows[0]!.status, 'approved');

  const rejectedFake = makeFakePrisma([makeRow({ id: 'case-2', status: 'on_hold' })]);
  const rejected = await decideVcRecapErasureCase(rejectedFake.client, 'case-2', {
    decision: 'rejected',
  });
  assert.equal(rejected.status, 'rejected');

  const completedFake = makeFakePrisma([makeRow({ id: 'case-3', status: 'completed' })]);
  await assert.rejects(
    decideVcRecapErasureCase(completedFake.client, 'case-3', { decision: 'approved' }),
    VcRecapErasureCaseConflictError,
  );
});

test('T3: 実行開始は approved / failed からだけ入り、再開は冪等', async () => {
  const { client } = makeFakePrisma([makeRow({ id: 'case-1', status: 'approved' })]);
  assert.equal((await beginVcRecapErasureExecution(client, 'case-1')).status, 'executing');
  assert.equal((await beginVcRecapErasureExecution(client, 'case-1')).status, 'executing');

  const failedFake = makeFakePrisma([makeRow({ id: 'case-2', status: 'failed' })]);
  assert.equal(
    (await beginVcRecapErasureExecution(failedFake.client, 'case-2')).status,
    'executing',
  );

  const requestedFake = makeFakePrisma([makeRow({ id: 'case-3', status: 'requested' })]);
  await assert.rejects(
    beginVcRecapErasureExecution(requestedFake.client, 'case-3'),
    VcRecapErasureCaseConflictError,
  );
});

test('T3: 完了記録は verifiedAt を fence へミラーし、未検証では立てない', async () => {
  const verifiedAt = new Date('2026-11-29T01:00:00Z');
  const withFence = makeFakePrisma(
    [makeRow({ id: 'case-1', status: 'executing' })],
    [{ userId: USER_ID, storageDeletionVerifiedAt: null }],
  );
  const completed = await completeVcRecapErasureCase(withFence.client, 'case-1', {
    verifiedAt,
  });
  assert.equal(completed.status, 'completed');
  assert.ok(completed.executedAt instanceof Date);
  assert.equal(completed.verifiedAt, verifiedAt);
  assert.equal(withFence.fences[0]!.storageDeletionVerifiedAt, verifiedAt);
  const again = await completeVcRecapErasureCase(withFence.client, 'case-1', {
    verifiedAt: null,
  });
  assert.equal(again.status, 'completed');
  assert.equal(again.verifiedAt, verifiedAt);

  const pending = makeFakePrisma(
    [makeRow({ id: 'case-2', status: 'executing' })],
    [{ userId: USER_ID, storageDeletionVerifiedAt: null }],
  );
  const pendingCompleted = await completeVcRecapErasureCase(pending.client, 'case-2', {
    verifiedAt: null,
  });
  assert.equal(pendingCompleted.status, 'completed');
  assert.equal(pendingCompleted.verifiedAt, null);
  assert.equal(pending.fences[0]!.storageDeletionVerifiedAt, null);
});

test('T3: 失敗記録は failed に倒し、終端状態は守る', async () => {
  const { client } = makeFakePrisma([makeRow({ id: 'case-1', status: 'executing' })]);
  assert.equal((await failVcRecapErasureCase(client, 'case-1')).status, 'failed');
  const completedFake = makeFakePrisma([makeRow({ id: 'case-2', status: 'completed' })]);
  assert.equal((await failVcRecapErasureCase(completedFake.client, 'case-2')).status, 'completed');
});

test('T3: fence 解除は erasure 行を除去し、無ければ冪等に成功する', async () => {
  const { client, fences } = makeFakePrisma(
    [],
    [
      { userId: USER_ID, storageDeletionVerifiedAt: null },
      { userId: '999999999999999999', storageDeletionVerifiedAt: null },
    ],
  );
  await releaseVcRecapErasureFence(client, USER_ID);
  assert.equal(fences.length, 1);
  assert.equal(fences[0]!.userId, '999999999999999999');
  await releaseVcRecapErasureFence(client, USER_ID);
  assert.equal(fences.length, 1);
});

test('findOpenVcRecapErasureCase は未完了ケースだけを返す', async () => {
  const open = makeRow({ requestId: 'request-open', status: 'on_hold' });
  const { client } = makeFakePrisma([
    makeRow({ requestId: 'request-done', status: 'completed' }),
    open,
  ]);
  assert.equal((await findOpenVcRecapErasureCase(client, USER_ID))?.requestId, 'request-open');
  const closedOnly = makeFakePrisma([makeRow({ status: 'rejected' })]);
  assert.equal(await findOpenVcRecapErasureCase(closedOnly.client, USER_ID), null);
  assert.equal(await findOpenVcRecapErasureCase(closedOnly.client, '999999999999999999'), null);
});
