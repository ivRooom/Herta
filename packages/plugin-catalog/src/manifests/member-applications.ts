import type { PluginManifest } from '@herta/shared';

export const memberApplicationsManifest: PluginManifest = {
  id: 'member-applications',
  name: 'Member Applications',
  version: '1.2.0',
  description:
    'メンバーポータルの申請（Minecraft連携、デイリー問題、今日は何の日、プロフィールなど）をDiscordのパネルとモーダルから提出できるようにします',
  author: { name: 'Herta' },
  category: 'utility',
  permissions: [
    {
      id: 'member-applications.manage',
      name: 'Member Applications 管理',
      description: '申請パネルの設置を行います',
    },
  ],
  dependencies: [],
  configSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      enabled: {
        type: 'boolean',
        title: 'Member Applicationsを有効化する',
        default: true,
        'x-herta-ui': { section: '基本設定' },
      },
      panelChannelId: {
        type: ['string', 'null'],
        title: '申請パネルを置くチャンネル',
        default: null,
        'x-herta-ui': {
          section: '受付',
          widget: 'discord-channel',
          channelTypes: ['GuildText', 'GuildAnnouncement'],
          placeholder: '申請パネルを表示するチャンネルを選択',
          help: 'チケットパネルと同じサポート系チャンネルへの並置を想定しています。/application panel の実行チャンネルを既定にすることもできます。',
        },
      },
      staffRoleIds: {
        type: 'array',
        title: 'パネル設置を許可するStaff Role',
        uniqueItems: true,
        maxItems: 10,
        default: [],
        items: { type: 'string', pattern: '^\\d+$' },
        'x-herta-ui': {
          section: 'Staff設定',
          widget: 'discord-role',
          multiple: true,
          placeholder: 'パネル設置を行うRoleを選択',
          help: 'パネル設置に使います。空の場合はManage Server権限を持つメンバーだけが設置できます。',
        },
      },
      minecraftLinkEnabled: {
        type: 'boolean',
        title: '申請種別「Minecraft連携申請」を有効化する',
        default: true,
        'x-herta-ui': { section: '申請種別' },
      },
      dailyQuizEnabled: {
        type: 'boolean',
        title: '申請種別「デイリー問題を投稿」を有効化する',
        default: true,
        'x-herta-ui': { section: '申請種別' },
      },
      todayHistoryEnabled: {
        type: 'boolean',
        title: '申請種別「今日は何の日を投稿」を有効化する',
        default: false,
        'x-herta-ui': { section: '申請種別' },
      },
      profileEnabled: {
        type: 'boolean',
        title: '申請種別「プロフィール申請」を有効化する',
        default: false,
        'x-herta-ui': { section: '申請種別' },
      },
    },
    required: [
      'enabled',
      'panelChannelId',
      'staffRoleIds',
      'minecraftLinkEnabled',
      'dailyQuizEnabled',
      'todayHistoryEnabled',
      'profileEnabled',
    ],
  },
  events: ['interactionCreate'],
  commands: [
    {
      name: 'application',
      description: 'ポータル申請パネルを設置・管理します',
      subcommands: [
        {
          name: 'panel',
          description: '申請案内パネルを設置します（Staff向け）',
        },
      ],
    },
  ],
};
