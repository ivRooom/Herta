import { describe, expect, it } from 'vitest';
import { memberApplicationsManifest } from '@herta/plugin-catalog';
import {
  buildMemberApplicationsPanelMessage,
  buildMinecraftLinkModal,
  memberApplicationsPlugin,
} from './member-applications.js';
import { normalizeMemberApplicationsConfig } from './member-applications-core.js';

describe('memberApplicationsPlugin', () => {
  it('manifest の id が member-applications で catalog と一致する', () => {
    expect(memberApplicationsPlugin.manifest.id).toBe('member-applications');
    expect(memberApplicationsPlugin.manifest).toBe(memberApplicationsManifest);
  });

  it('コマンド定義は manifest の application/panel を返す', () => {
    const commands = memberApplicationsPlugin.provideCommands?.({} as never) ?? [];
    expect(commands).toHaveLength(1);
    expect(commands[0]!.definition.name).toBe('application');
    expect(commands[0]!.definition.subcommands?.map((sub) => sub.name)).toEqual(['panel']);
  });
});

describe('buildMemberApplicationsPanelMessage', () => {
  it('種別ボタンとポータル登録リンクボタンを含む', () => {
    const message = buildMemberApplicationsPanelMessage(normalizeMemberApplicationsConfig({}));
    const rows = (message.components ?? []) as Array<{
      components: Array<Record<string, unknown>>;
    }>;
    const buttons = rows.flatMap((row) => row.components);
    const kindButton = buttons.find(
      (button) => button['custom_id'] === 'herta:member-applications:v1:apply:minecraft-link',
    );
    expect(kindButton).toMatchObject({ type: 2, style: 1, label: 'Minecraft連携申請' });
    const linkButton = buttons.find((button) => button['style'] === 5);
    expect(linkButton).toMatchObject({ url: 'https://member.ivrm.jp' });
    expect(linkButton?.['custom_id']).toBeUndefined();
  });

  it('種別が無効なら種別ボタンは出ないが登録リンクは残る', () => {
    const message = buildMemberApplicationsPanelMessage(
      normalizeMemberApplicationsConfig({ minecraftLinkEnabled: false }),
    );
    const rows = (message.components ?? []) as Array<{
      components: Array<Record<string, unknown>>;
    }>;
    const buttons = rows.flatMap((row) => row.components);
    expect(buttons.some((button) => 'custom_id' in button)).toBe(false);
    expect(buttons.some((button) => button['style'] === 5)).toBe(true);
  });
});

describe('/application panel コマンド', () => {
  const PANEL_CHANNEL_ID = '123456789012345678';

  function createPanelHarness(
    channelGuildId: string | null,
    options: { textBased?: boolean } = {},
  ) {
    const sent: unknown[] = [];
    const replies: Array<Record<string, unknown>> = [];
    const defers: Array<Record<string, unknown>> = [];
    const edits: Array<Record<string, unknown>> = [];
    const channel = {
      id: PANEL_CHANNEL_ID,
      guildId: channelGuildId,
      isTextBased: () => options.textBased ?? true,
      send: async (message: unknown) => {
        sent.push(message);
        return { id: 'panel-message-1' };
      },
    };
    const context = {
      config: { panelChannelId: PANEL_CHANNEL_ID },
      client: { channels: { fetch: async () => channel } },
      logger: { warn: () => undefined, info: () => undefined, error: () => undefined },
    };
    const interaction = {
      guildId: 'guild-1',
      channelId: '999999999999999999',
      user: { id: 'user-1', username: 'tester' },
      memberPermissions: { has: () => true },
      member: { roles: { cache: { has: () => false } } },
      options: { getSubcommand: () => 'panel' },
      reply: async (message: Record<string, unknown>) => {
        replies.push(message);
      },
      deferReply: async (message: Record<string, unknown>) => {
        defers.push(message);
      },
      editReply: async (message: Record<string, unknown>) => {
        edits.push(message);
      },
      showModal: async () => undefined,
    };
    return { sent, replies, defers, edits, context, interaction };
  }

  async function executePanel(harness: ReturnType<typeof createPanelHarness>): Promise<void> {
    const commands = memberApplicationsPlugin.provideCommands?.(harness.context as never) ?? [];
    await commands[0]!.execute(harness.interaction as never);
  }

  it('ギルドが一致すれば defer 後にパネルを送信し、editReply で完了を返す', async () => {
    const harness = createPanelHarness('guild-1');
    await executePanel(harness);
    expect(harness.sent).toHaveLength(1);
    expect(harness.defers).toEqual([{ flags: 64 }]);
    expect(harness.replies).toHaveLength(0);
    expect(harness.edits).toEqual([
      { content: '申請パネルを設置しました。', allowedMentions: { parse: [] } },
    ]);
  });

  it('ギルドが不一致ならパネルを送信せず、editReply でエラーを返す', async () => {
    const harness = createPanelHarness('other-guild');
    await executePanel(harness);
    expect(harness.sent).toHaveLength(0);
    expect(harness.defers).toEqual([{ flags: 64 }]);
    expect(harness.replies).toHaveLength(0);
    expect(harness.edits).toHaveLength(1);
    expect(String(harness.edits[0]?.['content'])).toContain(
      'このサーバーのチャンネルではありません',
    );
  });

  it('テキストチャンネルでなければ送信せず、editReply でエラーを返す', async () => {
    const harness = createPanelHarness('guild-1', { textBased: false });
    await executePanel(harness);
    expect(harness.sent).toHaveLength(0);
    expect(harness.edits).toHaveLength(1);
    expect(String(harness.edits[0]?.['content'])).toContain('利用できません');
  });
});

describe('buildMinecraftLinkModal', () => {
  it('customId が modal:minecraft-link で、ユーザー名1欄 (3〜16文字) のモーダルになる', () => {
    const json = buildMinecraftLinkModal().toJSON();
    expect(json.custom_id).toBe('herta:member-applications:v1:modal:minecraft-link');
    expect(json.title).toBe('Minecraft連携申請');
    const components = (json.components ?? []) as unknown as Array<{
      components?: Array<Record<string, unknown>>;
    }>;
    expect(components).toHaveLength(1);
    const input = components[0]?.components?.[0] ?? {};
    expect(input['custom_id']).toBe('minecraftUsername');
    expect(input['min_length']).toBe(3);
    expect(input['max_length']).toBe(16);
    expect(input['required']).toBe(true);
  });
});
