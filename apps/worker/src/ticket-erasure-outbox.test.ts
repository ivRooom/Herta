import assert from 'node:assert/strict';
import test from 'node:test';

import type { Logger } from '@herta/logger';
import { VcRecapErasureCaseConflictError, type VcRecapErasureCaseRecord } from '@herta/db';

import {
  createTicketErasureExecutor,
  deriveTicketErasureOutcomeRequestId,
  parseTicketErasureDecisionPayload,
  startTicketErasurePollerRuntime,
  type TicketErasureExecutorDeps,
  type TicketErasureOutcomeRecord,
  type TicketErasureOutboxRow,
  type TicketErasureOutboxStore,
} from './ticket-erasure-outbox.js';

const USER_ID = '688313716055343104';
const TICKET_ID = 'TK-82EBA51C6B26';
const REQUEST_ID = '3f6b8f2e-9d4a-4c1e-8a2b-0123456789ab';

const logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
} as unknown as Logger;

function makeCase(overrides: Partial<VcRecapErasureCaseRecord> = {}) {
  const now = new Date('2026-11-29T00:00:00Z');
  return {
    id: 'case-1',
    requestId: REQUEST_ID,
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
  } as VcRecapErasureCaseRecord;
}

function decidedPayload(status: 'approved' | 'rejected') {
  return {
    eventId: '7c1e2a10-1111-4222-8333-444455556666',
    eventType: 'ticket.erasure.decided',
    occurredAt: '2026-11-29T00:05:00.000Z',
    ticketId: TICKET_ID,
    status,
    requesterDiscordUserId: USER_ID,
    actorDiscordUserId: '111111111111111111',
  };
}

function makeRow(
  payload: unknown,
  overrides: Partial<TicketErasureOutboxRow> = {},
): TicketErasureOutboxRow {
  return { id: 'outbox-1', ticketId: TICKET_ID, payload, attempts: 1, ...overrides };
}

interface Harness {
  events: string[];
  outcomes: TicketErasureOutcomeRecord[];
  acks: Array<{ kind: 'consumed' | 'failed'; id: string; error?: string; permanent?: boolean }>;
  state: { erasureCase: VcRecapErasureCaseRecord | null; fenceReleased: boolean };
  store: TicketErasureOutboxStore;
  deps: TicketErasureExecutorDeps;
}

function makeHarness(
  initialCase: VcRecapErasureCaseRecord | null,
  options: {
    deletionResult?: { deletedSessions: number; redactedSessions: number };
    deletionError?: Error;
    committedObjects?: number | null;
  } = {},
): Harness {
  const events: string[] = [];
  const outcomes: TicketErasureOutcomeRecord[] = [];
  const acks: Harness['acks'] = [];
  const state: Harness['state'] = {
    erasureCase: initialCase ? { ...initialCase } : null,
    fenceReleased: false,
  };
  const store: TicketErasureOutboxStore = {
    claim: async () => [],
    ackConsumed: async (id) => {
      events.push('ack:consumed');
      acks.push({ kind: 'consumed', id });
    },
    ackFailed: async (id, error, permanent) => {
      events.push(`ack:failed:${permanent ? 'permanent' : 'retry'}`);
      acks.push({ kind: 'failed', id, error, permanent });
    },
    recordOutcome: async (record) => {
      events.push(`outcome:${record.phase}`);
      outcomes.push(record);
      return { duplicate: false };
    },
    close: async () => {},
  };
  const deps: TicketErasureExecutorDeps = {
    resolveCase: async () => {
      events.push('resolve');
      return state.erasureCase;
    },
    linkCaseTicket: async (_caseId, ticketId) => {
      events.push('link');
      const current = state.erasureCase;
      assert.ok(current);
      if (current.ticketId !== null && current.ticketId !== ticketId) {
        throw new VcRecapErasureCaseConflictError('vc_recap_erasure_case_ticket_conflict');
      }
      current.ticketId = ticketId;
      return current;
    },
    decideCase: async (_caseId, decision) => {
      events.push(`decide:${decision}`);
      const current = state.erasureCase;
      assert.ok(current);
      current.status = decision;
      return current;
    },
    beginExecution: async () => {
      events.push('begin');
      const current = state.erasureCase;
      assert.ok(current);
      current.status = 'executing';
      return current;
    },
    executeDeletion: async () => {
      events.push('delete');
      if (options.deletionError) throw options.deletionError;
      return options.deletionResult ?? { deletedSessions: 3, redactedSessions: 1 };
    },
    countCommittedStorageObjects: async () => {
      events.push('count');
      return options.committedObjects === undefined ? 0 : options.committedObjects;
    },
    completeCase: async (_caseId, verifiedAt) => {
      events.push('completeCase');
      const current = state.erasureCase;
      assert.ok(current);
      current.status = 'completed';
      current.verifiedAt = verifiedAt ?? current.verifiedAt;
      return current;
    },
    failCase: async () => {
      events.push('failCase');
      if (state.erasureCase) state.erasureCase.status = 'failed';
    },
    releaseFence: async () => {
      events.push('releaseFence');
      state.fenceReleased = true;
    },
  };
  return { events, outcomes, acks, state, store, deps };
}

test('decided envelope の検証: 正常系と異常系', () => {
  const parsed = parseTicketErasureDecisionPayload(decidedPayload('approved'));
  assert.ok(parsed);
  assert.equal(parsed.ticketId, TICKET_ID);
  assert.equal(parsed.status, 'approved');
  assert.equal(parsed.actorDiscordUserId, '111111111111111111');
  assert.equal(parseTicketErasureDecisionPayload(null), null);
  assert.equal(
    parseTicketErasureDecisionPayload({
      ...decidedPayload('approved'),
      eventType: 'ticket.updated',
    }),
    null,
  );
  assert.equal(
    parseTicketErasureDecisionPayload({ ...decidedPayload('approved'), status: 'resolved' }),
    null,
  );
  assert.equal(
    parseTicketErasureDecisionPayload({ ...decidedPayload('approved'), ticketId: 'XX-1' }),
    null,
  );
  assert.equal(
    parseTicketErasureDecisionPayload({
      ...decidedPayload('approved'),
      requesterDiscordUserId: 'abc',
    }),
    null,
  );
});

test('outcome 冪等キーは安定した UUID 形式', () => {
  const first = deriveTicketErasureOutcomeRequestId('ticket-erasure-outcome:x:completed');
  const second = deriveTicketErasureOutcomeRequestId('ticket-erasure-outcome:x:completed');
  assert.equal(first, second);
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(first, deriveTicketErasureOutcomeRequestId('ticket-erasure-outcome:x:executing'));
});

test('承認: ticketId 解決 → 実行開始記録 → 削除 → 検証 verified で完了記録 → consumed', async () => {
  const harness = makeHarness(makeCase());
  const executor = createTicketErasureExecutor({
    store: harness.store,
    deps: harness.deps,
    logger,
  });
  await executor.processRow(makeRow(decidedPayload('approved')));
  assert.deepEqual(harness.events, [
    'resolve',
    'link',
    'decide:approved',
    'outcome:executing',
    'begin',
    'delete',
    'count',
    'outcome:completed',
    'completeCase',
    'ack:consumed',
  ]);
  const completed = harness.outcomes.find((outcome) => outcome.phase === 'completed');
  assert.ok(completed);
  assert.equal(completed.erasureRequestId, REQUEST_ID);
  const detail = completed.detail as {
    deletedSessions: number;
    erasureVerification: { status: string; verifiedAt?: string };
  };
  assert.equal(detail.deletedSessions, 3);
  assert.equal(detail.erasureVerification.status, 'verified');
  assert.ok(detail.erasureVerification.verifiedAt);
  assert.ok(completed.publicBody?.includes('削除が完了しました'));
  assert.equal(harness.state.erasureCase?.status, 'completed');
  assert.ok(harness.state.erasureCase?.verifiedAt instanceof Date);
  // 冪等キーはフェーズごとに安定 (再処理で二重記録にならない)。
  const executing = harness.outcomes.find((outcome) => outcome.phase === 'executing');
  assert.ok(executing);
  assert.notEqual(executing.requestId, completed.requestId);
});

test('承認: 保存オブジェクトが残る場合は verified にせず pending で記録する', async () => {
  const harness = makeHarness(makeCase(), { committedObjects: 2 });
  const executor = createTicketErasureExecutor({
    store: harness.store,
    deps: harness.deps,
    logger,
  });
  await executor.processRow(makeRow(decidedPayload('approved')));
  const completed = harness.outcomes.find((outcome) => outcome.phase === 'completed');
  assert.ok(completed);
  const detail = completed.detail as {
    erasureVerification: { status: string; storageObjectsRemaining?: number; verifiedAt?: string };
  };
  assert.equal(detail.erasureVerification.status, 'pending');
  assert.equal(detail.erasureVerification.storageObjectsRemaining, 2);
  assert.equal(detail.erasureVerification.verifiedAt, undefined);
  assert.equal(harness.state.erasureCase?.verifiedAt, null);
  assert.equal(harness.acks[0]?.kind, 'consumed');
});

test('却下: ケース rejected + fence 解除 + 内部記録のみで consumed (削除は実行しない)', async () => {
  const harness = makeHarness(makeCase());
  const executor = createTicketErasureExecutor({
    store: harness.store,
    deps: harness.deps,
    logger,
  });
  await executor.processRow(makeRow(decidedPayload('rejected')));
  assert.deepEqual(harness.events, [
    'resolve',
    'link',
    'decide:rejected',
    'releaseFence',
    'outcome:rejected',
    'ack:consumed',
  ]);
  assert.equal(harness.state.fenceReleased, true);
  assert.equal(harness.state.erasureCase?.status, 'rejected');
  const rejected = harness.outcomes[0];
  assert.ok(rejected);
  assert.equal(rejected.publicBody, null);
  assert.ok(rejected.internalBody.includes('同意は復活させていません'));
});

test('ケースが無い decided 行は消費して終わる (privacy の通常チケット)', async () => {
  const harness = makeHarness(null);
  const executor = createTicketErasureExecutor({
    store: harness.store,
    deps: harness.deps,
    logger,
  });
  await executor.processRow(makeRow(decidedPayload('approved')));
  assert.deepEqual(harness.events, ['resolve', 'ack:consumed']);
  assert.equal(harness.outcomes.length, 0);
});

test('不正な payload は恒久 failed (再試行しない)', async () => {
  const harness = makeHarness(makeCase());
  const executor = createTicketErasureExecutor({
    store: harness.store,
    deps: harness.deps,
    logger,
  });
  await executor.processRow(makeRow({ eventType: 'something.else' }));
  assert.deepEqual(harness.acks, [
    { kind: 'failed', id: 'outbox-1', error: 'ticket_erasure_payload_invalid', permanent: true },
  ]);
  assert.equal(harness.events.includes('resolve'), false);
});

test('削除が失敗したらケースを failed に記録し、行は再試行可能に戻す', async () => {
  const harness = makeHarness(makeCase(), { deletionError: new Error('boom') });
  const executor = createTicketErasureExecutor({
    store: harness.store,
    deps: harness.deps,
    logger,
  });
  await executor.processRow(makeRow(decidedPayload('approved')));
  assert.equal(harness.state.erasureCase?.status, 'failed');
  const failedOutcome = harness.outcomes.find((outcome) => outcome.phase === 'failed');
  assert.ok(failedOutcome);
  assert.equal(failedOutcome.publicBody, null);
  assert.deepEqual(harness.acks, [
    { kind: 'failed', id: 'outbox-1', error: 'Error', permanent: false },
  ]);
});

test('ticketId 競合は恒久 failed にし、ケース状態は壊さない', async () => {
  const harness = makeHarness(makeCase({ ticketId: 'TK-FFFFFFFFFFFF' }));
  // resolve は ticketId 一致で拾えない前提だが、依頼者の open case として
  // 同じケースが返る経路を再現する (fake の resolve は常にケースを返す)。
  const executor = createTicketErasureExecutor({
    store: harness.store,
    deps: harness.deps,
    logger,
  });
  await executor.processRow(makeRow(decidedPayload('approved')));
  assert.deepEqual(harness.acks, [
    {
      kind: 'failed',
      id: 'outbox-1',
      error: 'VcRecapErasureCaseConflictError',
      permanent: true,
    },
  ]);
  assert.equal(harness.events.includes('failCase'), false);
  assert.equal(harness.state.erasureCase?.status, 'requested');
});

test('完了済みケースへの再 claim は結果記録を冪等に収束させて消費する (二重削除しない)', async () => {
  const verifiedAt = new Date('2026-11-29T00:30:00Z');
  const harness = makeHarness(makeCase({ status: 'completed', ticketId: TICKET_ID, verifiedAt }));
  const executor = createTicketErasureExecutor({
    store: harness.store,
    deps: harness.deps,
    logger,
  });
  await executor.processRow(makeRow(decidedPayload('approved')));
  assert.equal(harness.events.includes('delete'), false);
  assert.equal(harness.events.includes('decide:approved'), false);
  const completed = harness.outcomes.find((outcome) => outcome.phase === 'completed');
  assert.ok(completed);
  const detail = completed.detail as {
    converged?: boolean;
    erasureVerification: { status: string };
  };
  assert.equal(detail.converged, true);
  assert.equal(detail.erasureVerification.status, 'verified');
  assert.equal(harness.acks[0]?.kind, 'consumed');
});

test('poller runtime: claim した行を処理し、close で store を閉じる', async () => {
  const harness = makeHarness(makeCase());
  let closed = false;
  const store: TicketErasureOutboxStore = {
    ...harness.store,
    claim: async () => [makeRow(decidedPayload('rejected'))],
    close: async () => {
      closed = true;
    },
  };
  const runtime = startTicketErasurePollerRuntime({
    logger,
    store,
    deps: harness.deps,
    scanIntervalSeconds: 3600,
  });
  for (let attempt = 0; attempt < 50 && harness.acks.length === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(harness.acks[0]?.kind, 'consumed');
  assert.equal(harness.state.fenceReleased, true);
  await runtime.close();
  assert.equal(closed, true);
});
