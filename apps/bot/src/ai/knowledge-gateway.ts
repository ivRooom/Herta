import { createHmac, randomUUID } from 'node:crypto';

/**
 * Knowledge gateway client for the @herta conversation path (ivrm-platform #321,
 * Herta #1298 slice S1).
 *
 * The Bot never holds Memory credentials. It sends a signed GatewayRequest JSON
 * to the platform gateway (ivrm-platform PR #340, `gateway.py`), which verifies
 * the HMAC signature, searches Memory within the scopes the asker may see —
 * the guild's Discord corpus filtered to `accessible_channel_ids`, plus the
 * development tiers resolved through Herta IAM (#339) — and returns a finished
 * answer. Any failure (gateway `status: "fallback"`, transport error, timeout,
 * malformed response, missing configuration) is reported to the caller as a
 * fallback outcome so the legacy generation path answers instead; this client
 * never throws for an operational failure.
 *
 * Wire contract (gateway.py is the source of truth):
 * - Signature: hex HMAC-SHA256 of the raw request body, keyed with the shared
 *   secret. The gateway checks the body's `timestamp` (unix seconds) against
 *   a 300-second tolerance, so the timestamp travels inside the signed body.
 * - Request fields: request_id / timestamp / guild_id / channel_id /
 *   asker_discord_id / text are required non-empty; accessible_channel_ids,
 *   has_code_block, has_attachment, thread_depth, in_admin_channel and
 *   dissatisfied_with_previous are optional and default to empty/false/0.
 * - Response fields: status ("ok" | "fallback"), answer, tier, model_id,
 *   rule, decided_by, escalated, fallback_reason and sources
 *   ([{ external_id, title }], internal provenance — shown to members only
 *   when they explicitly ask for sources, #321 decision).
 *
 * The HTTP binding of the gateway is not fixed yet (DESIGN U1): the endpoint
 * URL and the signature header name below are configuration, and the
 * transport is injectable so tests and a future binding change never touch
 * the signing or parsing logic.
 */

export interface KnowledgeGatewayRequestInput {
  guildId: string;
  channelId: string;
  askerDiscordId: string;
  text: string;
  accessibleChannelIds: readonly string[];
  hasCodeBlock?: boolean;
  hasAttachment?: boolean;
  threadDepth?: number;
  inAdminChannel?: boolean;
  dissatisfiedWithPrevious?: boolean;
}

export interface KnowledgeGatewaySource {
  externalId: string;
  title: string;
}

export type KnowledgeGatewayAttemptResult =
  | {
      kind: 'ok';
      requestId: string;
      answer: string;
      sources: KnowledgeGatewaySource[];
      tier: string | null;
      modelId: string | null;
      rule: string | null;
      decidedBy: string | null;
      escalated: boolean;
    }
  | {
      kind: 'fallback';
      requestId: string | null;
      /** Machine-readable category; never member-facing text. */
      reason:
        | 'not_configured'
        | 'gateway_fallback'
        | 'http_error'
        | 'timeout'
        | 'transport_error'
        | 'invalid_response';
      /** The gateway's own fallback_reason when it returned status "fallback". */
      gatewayReason?: string | null;
    };

export interface KnowledgeGatewayTransportRequest {
  url: string;
  body: string;
  signature: string;
  timeoutMs: number;
}

export interface KnowledgeGatewayTransportResponse {
  status: number;
  bodyText: string;
}

export type KnowledgeGatewayTransport = (
  request: KnowledgeGatewayTransportRequest,
) => Promise<KnowledgeGatewayTransportResponse>;

/** Provisional (DESIGN U1): header that carries the hex signature. */
export const KNOWLEDGE_GATEWAY_SIGNATURE_HEADER = 'x-herta-gateway-signature';

export const KNOWLEDGE_GATEWAY_URL_ENV = 'HERTA_KNOWLEDGE_GATEWAY_URL';
export const KNOWLEDGE_GATEWAY_SECRET_ENV = 'HERTA_KNOWLEDGE_GATEWAY_SECRET';
export const KNOWLEDGE_GATEWAY_TIMEOUT_ENV = 'HERTA_KNOWLEDGE_GATEWAY_TIMEOUT_MS';

/**
 * Provisional default (DESIGN U2): no retry, a timeout falls back to the
 * legacy path. The value is a placeholder until the latency measurements
 * (#334) land; it stays configurable through the environment.
 */
export const KNOWLEDGE_GATEWAY_DEFAULT_TIMEOUT_MS = 30_000;

export function signKnowledgeGatewayBody(secret: string, body: string): string {
  return createHmac('sha256', secret).update(body, 'utf8').digest('hex');
}

export interface KnowledgeGatewayRequestBody {
  request_id: string;
  timestamp: number;
  guild_id: string;
  channel_id: string;
  asker_discord_id: string;
  text: string;
  accessible_channel_ids: string[];
  has_code_block: boolean;
  has_attachment: boolean;
  thread_depth: number;
  in_admin_channel: boolean;
  dissatisfied_with_previous: boolean;
}

export function buildKnowledgeGatewayRequestBody(
  input: KnowledgeGatewayRequestInput,
  options: { requestId: string; timestampSeconds: number },
): KnowledgeGatewayRequestBody {
  return {
    request_id: options.requestId,
    timestamp: options.timestampSeconds,
    guild_id: input.guildId,
    channel_id: input.channelId,
    asker_discord_id: input.askerDiscordId,
    text: input.text,
    accessible_channel_ids: [...input.accessibleChannelIds],
    has_code_block: input.hasCodeBlock === true,
    has_attachment: input.hasAttachment === true,
    thread_depth:
      typeof input.threadDepth === 'number' && Number.isFinite(input.threadDepth)
        ? Math.max(0, Math.trunc(input.threadDepth))
        : 0,
    in_admin_channel: input.inAdminChannel === true,
    dissatisfied_with_previous: input.dissatisfiedWithPrevious === true,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function parseSources(value: unknown): KnowledgeGatewaySource[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const sources: KnowledgeGatewaySource[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const externalId = entry['external_id'];
    const title = entry['title'];
    if (typeof externalId !== 'string' || !externalId) return null;
    if (title !== undefined && title !== null && typeof title !== 'string') return null;
    sources.push({ externalId, title: typeof title === 'string' ? title : '' });
  }
  return sources;
}

/**
 * Parses a gateway response body. Returns null when the payload does not
 * satisfy the contract, so the caller can fall back instead of trusting a
 * malformed answer.
 */
export function parseKnowledgeGatewayResponse(
  bodyText: string,
): KnowledgeGatewayAttemptResult | null {
  let data: unknown;
  try {
    data = JSON.parse(bodyText);
  } catch {
    return null;
  }
  if (!isRecord(data)) return null;
  const requestId = nullableString(data['request_id']);
  const status = data['status'];
  if (status === 'fallback') {
    return {
      kind: 'fallback',
      requestId,
      reason: 'gateway_fallback',
      gatewayReason: nullableString(data['fallback_reason']),
    };
  }
  if (status !== 'ok') return null;
  const answer = data['answer'];
  if (typeof answer !== 'string' || !answer.trim()) return null;
  const sources = parseSources(data['sources']);
  if (!sources) return null;
  return {
    kind: 'ok',
    requestId: requestId ?? '',
    answer,
    sources,
    tier: nullableString(data['tier']),
    modelId: nullableString(data['model_id']),
    rule: nullableString(data['rule']),
    decidedBy: nullableString(data['decided_by']),
    escalated: data['escalated'] === true,
  };
}

async function fetchKnowledgeGatewayTransport(
  request: KnowledgeGatewayTransportRequest,
): Promise<KnowledgeGatewayTransportResponse> {
  const response = await fetch(request.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [KNOWLEDGE_GATEWAY_SIGNATURE_HEADER]: request.signature,
    },
    body: request.body,
    signal: AbortSignal.timeout(request.timeoutMs),
  });
  return { status: response.status, bodyText: await response.text() };
}

export interface KnowledgeGatewayClientOptions {
  endpointUrl: string;
  secret: string;
  timeoutMs?: number;
  transport?: KnowledgeGatewayTransport;
  now?: () => number;
  createRequestId?: () => string;
}

export class KnowledgeGatewayClient {
  private readonly endpointUrl: string;
  private readonly secret: string;
  private readonly timeoutMs: number;
  private readonly transport: KnowledgeGatewayTransport;
  private readonly now: () => number;
  private readonly createRequestId: () => string;

  constructor(options: KnowledgeGatewayClientOptions) {
    this.endpointUrl = options.endpointUrl;
    this.secret = options.secret;
    this.timeoutMs =
      typeof options.timeoutMs === 'number' &&
      Number.isFinite(options.timeoutMs) &&
      options.timeoutMs > 0
        ? Math.trunc(options.timeoutMs)
        : KNOWLEDGE_GATEWAY_DEFAULT_TIMEOUT_MS;
    this.transport = options.transport ?? fetchKnowledgeGatewayTransport;
    this.now = options.now ?? (() => Date.now());
    this.createRequestId = options.createRequestId ?? (() => randomUUID());
  }

  /**
   * Asks the gateway once (no retry, DESIGN U2). Operational failures are
   * returned as `{ kind: 'fallback' }`, never thrown; only a caller bug
   * (missing required request fields) throws, mirroring the gateway's own
   * validation so a malformed request cannot silently degrade every answer.
   */
  async ask(input: KnowledgeGatewayRequestInput): Promise<KnowledgeGatewayAttemptResult> {
    const requestId = this.createRequestId();
    const bodyObject = buildKnowledgeGatewayRequestBody(input, {
      requestId,
      timestampSeconds: Math.floor(this.now() / 1000),
    });
    for (const field of ['guild_id', 'channel_id', 'asker_discord_id', 'text'] as const) {
      if (!bodyObject[field]) {
        throw new Error(`Knowledge gateway request field ${field} must be a non-empty string`);
      }
    }
    const body = JSON.stringify(bodyObject);
    const signature = signKnowledgeGatewayBody(this.secret, body);

    let response: KnowledgeGatewayTransportResponse;
    try {
      response = await this.transport({
        url: this.endpointUrl,
        body,
        signature,
        timeoutMs: this.timeoutMs,
      });
    } catch (error) {
      return {
        kind: 'fallback',
        requestId,
        reason:
          error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
            ? 'timeout'
            : 'transport_error',
      };
    }
    if (response.status < 200 || response.status >= 300) {
      return { kind: 'fallback', requestId, reason: 'http_error' };
    }
    const parsed = parseKnowledgeGatewayResponse(response.bodyText);
    if (!parsed) return { kind: 'fallback', requestId, reason: 'invalid_response' };
    return parsed.kind === 'ok' && !parsed.requestId ? { ...parsed, requestId } : parsed;
  }
}

/**
 * Builds a client from the process environment (Runtime Secret Store values
 * are injected as environment variables, the same convention as the other
 * HERTA_* secrets). Returns null when the endpoint or secret is not
 * configured, which the caller treats as "gateway unavailable → legacy
 * path". Secret values are never logged or stored in Guild config.
 */
export function resolveKnowledgeGatewayClient(
  env: NodeJS.ProcessEnv,
  overrides: Partial<KnowledgeGatewayClientOptions> = {},
): KnowledgeGatewayClient | null {
  const endpointUrl = env[KNOWLEDGE_GATEWAY_URL_ENV]?.trim();
  const secret = env[KNOWLEDGE_GATEWAY_SECRET_ENV]?.trim();
  if (!endpointUrl || !secret) return null;
  const timeoutRaw = env[KNOWLEDGE_GATEWAY_TIMEOUT_ENV]?.trim();
  const timeoutParsed = timeoutRaw ? Number.parseInt(timeoutRaw, 10) : Number.NaN;
  return new KnowledgeGatewayClient({
    endpointUrl,
    secret,
    timeoutMs: Number.isFinite(timeoutParsed) && timeoutParsed > 0 ? timeoutParsed : undefined,
    ...overrides,
  });
}

/**
 * Internal store for the sources of gateway answers (DESIGN U3, provisional:
 * process memory with a TTL). Keyed by the Bot message id of the posted
 * answer so a later "出典は？" turn can present exactly the sources behind
 * that answer. Sources are never attached to the answer message itself.
 */
export class KnowledgeGatewaySourceStore {
  private readonly entries = new Map<
    string,
    { sources: KnowledgeGatewaySource[]; storedAt: number }
  >();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: { ttlMs?: number; now?: () => number } = {}) {
    this.ttlMs = options.ttlMs ?? 24 * 60 * 60 * 1000;
    this.now = options.now ?? (() => Date.now());
  }

  set(messageId: string, sources: readonly KnowledgeGatewaySource[]): void {
    if (!messageId || sources.length === 0) return;
    this.entries.set(messageId, { sources: [...sources], storedAt: this.now() });
  }

  get(messageId: string): KnowledgeGatewaySource[] | null {
    const entry = this.entries.get(messageId);
    if (!entry) return null;
    if (this.now() - entry.storedAt > this.ttlMs) {
      this.entries.delete(messageId);
      return null;
    }
    return [...entry.sources];
  }
}

/**
 * Formats stored sources for the one case they may be shown: a member
 * explicitly asking for them. Discord corpus ids
 * (`discord/{guild}/{channel}/{date}`) are rendered through the channel
 * name resolver and never shown raw; ids that cannot be attributed fall
 * back to their title.
 */
export function formatKnowledgeGatewaySources(
  sources: readonly KnowledgeGatewaySource[],
  resolveChannelName: (channelId: string) => string | null,
): string {
  const lines = sources.map((source) => {
    const discordMatch = /^discord\/[^/]+\/(\d+)\/(.+)$/.exec(source.externalId);
    if (discordMatch) {
      const channelName = resolveChannelName(discordMatch[1]!);
      const date = discordMatch[2]!;
      return channelName ? `#${channelName}（${date}）` : `${date} の会話`;
    }
    return source.title || source.externalId;
  });
  return ['出典:', ...lines.map((line) => `- ${line}`)].join('\n');
}
