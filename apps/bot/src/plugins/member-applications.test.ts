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
