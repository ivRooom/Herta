import type { AiGenerationResponse } from '@herta/plugin-catalog/ai-service';
import { describe, expect, it, vi } from 'vitest';
import { AiArtifactRuntime } from './artifact-runtime.js';
import {
  handleAiArtifactMessage,
  isAiArtifactMessageCandidate,
  resolveDiscordMentions,
  stripBotMention,
  verifyAiReplyToBot,
  type AiArtifactDiscordMessage,
  type AiMentionDisplayNameResolver,
  type DiscordSafeTextReplyOptions,
} from './artifact-message-handler.js';
import type { DiscordArtifactReplyOptions } from './discord-artifact-delivery.js';
import type { AiRuntimeGenerationService } from './runtime-service.js';

type ArtifactReply = (
  options: DiscordArtifactReplyOptions | DiscordSafeTextReplyOptions,
) => Promise<unknown>;

function replyMock() {
  return vi.fn<ArtifactReply>(async () => undefined);
}

function successService(source = 'print("hello")\n'): AiRuntimeGenerationService {
  return {
    generate: vi.fn(async (): Promise<AiGenerationResponse> => ({
      requestId: 'request-1',
      provider: 'openai',
      model: 'gpt-5.6-terra',
      text: JSON.stringify({
        artifacts: [{ filename: 'hello.py', mimeType: 'text/x-python', content: source }],
      }),
      usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
      estimatedCost: 0.0001,
    })),
  };
}

function message(
  content: string,
  reply = replyMock(),
  overrides: Partial<AiArtifactDiscordMessage> = {},
): AiArtifactDiscordMessage {
  return {
    guildId: 'guild-1',
    channelId: 'channel-1',
    content,
    webhookId: null,
    author: { id: 'user-1', bot: false },
    member: { id: 'user-1' },
    mentions: { users: { has: (id: string) => id === '123456789' } },
    reply,
    ...overrides,
  };
}

function options(runtime: AiArtifactRuntime | null) {
  return {
    runtime,
    botUserId: '123456789',
    getAiPluginConfig: vi.fn(async () => ({ enabled: true })),
  };
}

describe('artifact Discord mention handler', () => {
  it('validated artifactだけを短い本文 + attachmentとして返信する', async () => {
    const source = 'print("complete source")\n';
    const runtime = new AiArtifactRuntime({
      generationService: successService(source),
      artifactConfig: { maxBytes: 4096, maxFiles: 2 },
    });
    const reply = replyMock();

    const result = await handleAiArtifactMessage(
      message('<@123456789> Pythonコードを書いて', reply),
      options(runtime),
    );

    expect(result).toEqual({ status: 'handled', intent: 'code_artifact' });
    expect(reply).toHaveBeenCalledTimes(1);
    const payload = reply.mock.calls[0]?.[0];
    expect(payload?.content).toBe('作成しました。`hello.py` を添付します。');
    expect(payload?.content).not.toContain(source);
    expect('files' in (payload ?? {})).toBe(true);
    if (!payload || !('files' in payload)) throw new Error('expected files payload');
    expect(payload.files[0]?.attachment.toString('utf8')).toBe(source);
  });

  it('artifact生成失敗時は成功messageを返さない', async () => {
    const generationService: AiRuntimeGenerationService = {
      generate: vi.fn(async (): Promise<AiGenerationResponse> => ({
        requestId: 'request-1',
        provider: 'openai',
        model: 'gpt-5.6-terra',
        text: JSON.stringify({
          artifacts: [
            {
              filename: '../unsafe.py',
              mimeType: 'text/x-python',
              content: 'print(1)',
            },
          ],
        }),
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        estimatedCost: 0,
      })),
    };
    const runtime = new AiArtifactRuntime({
      generationService,
      artifactConfig: { maxBytes: 4096, maxFiles: 2 },
    });
    const reply = replyMock();

    const result = await handleAiArtifactMessage(
      message('<@123456789> Pythonコードを書いて', reply),
      options(runtime),
    );

    expect(result).toMatchObject({ status: 'failed' });
    expect(reply).toHaveBeenCalledTimes(1);
    const payload = reply.mock.calls[0]?.[0];
    expect(payload?.content).toBe('成果物を安全に生成できませんでした。');
    expect(payload?.content).not.toContain('作成しました');
    expect(payload && 'files' in payload).toBe(false);
  });

  it('code_executionは実行せず未実行messageだけを返す', async () => {
    const generationService = successService();
    const runtime = new AiArtifactRuntime({
      generationService,
      artifactConfig: { maxBytes: 4096, maxFiles: 2 },
    });
    const reply = replyMock();

    const result = await handleAiArtifactMessage(
      message('<@123456789> Pythonコードを実行して', reply),
      options(runtime),
    );

    expect(result).toEqual({ status: 'handled', intent: 'code_execution' });
    expect(generationService.generate).not.toHaveBeenCalled();
    expect(reply.mock.calls[0]?.[0]?.content).toContain('実行していません');
    expect(reply.mock.calls[0]?.[0]?.content).not.toContain('作成しました');
  });

  it('chat intentは既存会話surfaceを壊さず無視する', async () => {
    const generationService = successService();
    const runtime = new AiArtifactRuntime({
      generationService,
      artifactConfig: { maxBytes: 4096, maxFiles: 2 },
    });
    const reply = replyMock();

    const result = await handleAiArtifactMessage(
      message('<@123456789> おはよう', reply),
      options(runtime),
    );

    expect(result).toEqual({ status: 'ignored' });
    expect(generationService.generate).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });

  it('AI plugin opt-inが無効ならproviderを呼ばない', async () => {
    const generationService = successService();
    const runtime = new AiArtifactRuntime({
      generationService,
      artifactConfig: { maxBytes: 4096, maxFiles: 2 },
    });
    const reply = replyMock();

    const result = await handleAiArtifactMessage(
      message('<@123456789> Pythonコードを書いて', reply),
      {
        runtime,
        botUserId: '123456789',
        getAiPluginConfig: vi.fn(async () => ({ enabled: false })),
      },
    );

    expect(result).toEqual({ status: 'ignored' });
    expect(generationService.generate).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });
});

describe('artifact message candidate', () => {
  it('bot mentionのあるuser messageだけ初回runtime bootstrap候補にする', () => {
    expect(isAiArtifactMessageCandidate(message('通常メッセージ'), '123456789')).toBe(false);
    expect(isAiArtifactMessageCandidate(message('<@123456789>   '), '123456789')).toBe(false);
    expect(
      isAiArtifactMessageCandidate(message('<@123456789> Pythonコードを書いて'), '123456789'),
    ).toBe(true);
  });

  it('Herta自身へのdirect replyは参照先をserver-side検証した後だけ候補にする', async () => {
    const directReply = message('遊びたい', replyMock(), {
      reference: { messageId: 'herta-message-1' },
      fetchReference: vi.fn(async () => ({
        guildId: 'guild-1',
        channelId: 'channel-1',
        author: { id: '123456789' },
      })),
    });

    expect(isAiArtifactMessageCandidate(directReply, '123456789')).toBe(false);
    await expect(verifyAiReplyToBot(directReply, '123456789')).resolves.toBe(true);
    expect(isAiArtifactMessageCandidate(directReply, '123456789')).toBe(true);
  });

  it('別channelのHerta replyは候補にせずcontext境界を越えさせない', async () => {
    const crossChannelReply = message('それを詳しく', replyMock(), {
      channelId: 'channel-1',
      reference: { messageId: 'herta-message-other-channel' },
      fetchReference: vi.fn(async () => ({
        guildId: 'guild-1',
        channelId: 'channel-2',
        author: { id: '123456789' },
        content: '別channelのHerta本文',
      })),
    });

    await expect(verifyAiReplyToBot(crossChannelReply, '123456789')).resolves.toBe(false);
    expect(isAiArtifactMessageCandidate(crossChannelReply, '123456789')).toBe(false);
  });

  it('他ユーザーへのreplyや参照取得失敗は候補にしない', async () => {
    const otherUserReply = message('遊びたい', replyMock(), {
      reference: { messageId: 'other-message-1' },
      fetchReference: vi.fn(async () => ({
        guildId: 'guild-1',
        channelId: 'channel-1',
        author: { id: 'user-2' },
      })),
    });
    const missingReply = message('遊びたい', replyMock(), {
      reference: { messageId: 'deleted-message' },
      fetchReference: vi.fn(async () => {
        throw new Error('not found');
      }),
    });

    await expect(verifyAiReplyToBot(otherUserReply, '123456789')).resolves.toBe(false);
    await expect(verifyAiReplyToBot(missingReply, '123456789')).resolves.toBe(false);
    expect(isAiArtifactMessageCandidate(otherUserReply, '123456789')).toBe(false);
    expect(isAiArtifactMessageCandidate(missingReply, '123456789')).toBe(false);
  });

  it('通常のmentionなしmessageはdirect replyでなければ候補にしない', () => {
    expect(isAiArtifactMessageCandidate(message('遊びたい'), '123456789')).toBe(false);
  });
});

describe('stripBotMention', () => {
  it('Discord mentionだけ除去しuser inputを保持する', () => {
    expect(stripBotMention('<@123456789> Pythonコードを書いて', '123456789')).toBe(
      'Pythonコードを書いて',
    );
    expect(stripBotMention('<@!123456789>   README作って', '123456789')).toBe('README作って');
    expect(stripBotMention('遊びたい', '123456789')).toBe('遊びたい');
  });

  it('内部の改行とindentationを壊さない', () => {
    const input = '<@123456789> 変換して\nif ok:\n    print("yes")\n';
    expect(stripBotMention(input, '123456789')).toBe('変換して\nif ok:\n    print("yes")');
  });
});

describe('resolveDiscordMentions', () => {
  const resolver: AiMentionDisplayNameResolver = {
    resolveMentionDisplayName: vi.fn(async (kind, id) => {
      if (kind === 'user' && id === '222222222') return 'いゔる。';
      if (kind === 'role' && id === '333333333') return '運営';
      if (kind === 'channel' && id === '444444444') return '雑談';
      return null;
    }),
  };

  it('他ユーザーのmentionを表示名へ解決する（<@id> / <@!id>）', async () => {
    await expect(resolveDiscordMentions('<@222222222> について教えて', resolver)).resolves.toBe(
      '@いゔる。 について教えて',
    );
    await expect(resolveDiscordMentions('<@!222222222> について教えて', resolver)).resolves.toBe(
      '@いゔる。 について教えて',
    );
  });

  it('同一IDは1回だけ解決する', async () => {
    const counting = {
      resolveMentionDisplayName: vi.fn(async () => 'いゔる。'),
    };
    await expect(resolveDiscordMentions('<@222222222> と <@222222222>', counting)).resolves.toBe(
      '@いゔる。 と @いゔる。',
    );
    expect(counting.resolveMentionDisplayName).toHaveBeenCalledTimes(1);
  });

  it('解決できないIDはフォールバック表示へ倒し生IDを残さない', async () => {
    await expect(resolveDiscordMentions('<@999999999> について教えて', resolver)).resolves.toBe(
      '@不明なユーザー について教えて',
    );
    await expect(resolveDiscordMentions('<@&999999999> の人へ聞いて', resolver)).resolves.toBe(
      '@不明なロール の人へ聞いて',
    );
    await expect(resolveDiscordMentions('<#999999999> を見て', resolver)).resolves.toBe(
      '#不明なチャンネル を見て',
    );
  });

  it('resolverが無い場合も全mentionをフォールバック表示へ倒す', async () => {
    await expect(resolveDiscordMentions('<@222222222> と <#444444444>', null)).resolves.toBe(
      '@不明なユーザー と #不明なチャンネル',
    );
    await expect(resolveDiscordMentions('<@222222222> について教えて')).resolves.toBe(
      '@不明なユーザー について教えて',
    );
  });

  it('ロール・チャンネルmentionも表示名へ解決する', async () => {
    await expect(
      resolveDiscordMentions('<@&333333333> の <@222222222> が <#444444444> で話してた', resolver),
    ).resolves.toBe('@運営 の @いゔる。 が #雑談 で話してた');
  });

  it('表示名の改行は潰して1トークンに保つ', async () => {
    const hostile = {
      resolveMentionDisplayName: vi.fn(async () => '悪意\nのある\n名前'),
    };
    await expect(resolveDiscordMentions('<@222222222> について教えて', hostile)).resolves.toBe(
      '@悪意 のある 名前 について教えて',
    );
  });

  it('mentionが無ければ本文を変えず、数値でないトークンは触らない', async () => {
    await expect(resolveDiscordMentions('遊びたい', resolver)).resolves.toBe('遊びたい');
    await expect(resolveDiscordMentions('<@abc> について教えて', resolver)).resolves.toBe(
      '<@abc> について教えて',
    );
    await expect(resolveDiscordMentions('', resolver)).resolves.toBe('');
  });
});
