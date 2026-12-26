import type { PluginManifest } from '@herta/shared';

export const onboardingManifest: PluginManifest = {
  id: 'onboarding',
  name: 'Onboarding',
  version: '1.2.0',
  description: '参加・退出メッセージ、ウェルカムカードと新規メンバーへのAuto Roleを提供します',
  author: { name: 'Herta' },
  category: 'utility',
  permissions: [
    {
      id: 'onboarding.manage',
      name: 'Onboarding 管理',
      description: 'Welcome/Goodbye Channel・メッセージ・Auto Roleを管理します',
    },
  ],
  dependencies: [],
  configSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      enabled: { type: 'boolean', title: 'Onboardingを有効化する', default: true },
      welcomeEnabled: { type: 'boolean', title: '参加メッセージを投稿する', default: true },
      welcomeChannelId: {
        type: ['string', 'null'],
        title: 'Welcome Channel',
        pattern: '^\\d+$',
        default: null,
        'x-herta-ui': {
          widget: 'discord-channel',
          placeholder: 'Welcome Channelを検索',
        },
      },
      welcomeMessage: {
        type: 'string',
        title: '参加メッセージ',
        description:
          '{user} / {username} / {server} / {memberCount} を利用できます。チャンネルへの誘導は <#チャンネルID> 形式で書けます',
        minLength: 1,
        maxLength: 1500,
        default: '👋 {user}、{server}へようこそ！現在のメンバー数は{memberCount}人です。',
      },
      goodbyeEnabled: { type: 'boolean', title: '退出メッセージを投稿する', default: true },
      goodbyeChannelId: {
        type: ['string', 'null'],
        title: 'Goodbye Channel',
        pattern: '^\\d+$',
        default: null,
        'x-herta-ui': {
          widget: 'discord-channel',
          placeholder: 'Goodbye Channelを検索',
        },
      },
      goodbyeMessage: {
        type: 'string',
        title: '退出メッセージ',
        description: '{user} / {username} / {server} / {memberCount} を利用できます',
        minLength: 1,
        maxLength: 1500,
        default:
          '👋 {username}さんが{server}から退出しました。現在のメンバー数は{memberCount}人です。',
      },
      autoRoleEnabled: {
        type: 'boolean',
        title: '新規メンバーへRoleを自動付与する',
        default: false,
      },
      autoRoleIds: {
        type: 'array',
        title: 'Auto Role',
        uniqueItems: true,
        maxItems: 10,
        default: [],
        items: { type: 'string', pattern: '^\\d+$' },
        'x-herta-ui': {
          widget: 'discord-role',
          multiple: true,
          editableOnly: true,
          placeholder: '自動付与するRoleを検索',
        },
      },
      mentionNewMember: {
        type: 'boolean',
        title: '参加メッセージで新規メンバーをメンションする',
        default: true,
      },
      welcomeCardEnabled: {
        type: 'boolean',
        title: '参加メッセージにウェルカムカード画像を添付する',
        description:
          '「<名前>がサーバーに参加しました／N人目のメンバー」のカード画像（1200×630）を参加メッセージへ添付します。生成に失敗した場合はテキストのみで投稿します。',
        default: false,
      },
      welcomeCardTagline: {
        type: 'string',
        title: 'ウェルカムカードのタグライン',
        description:
          'カードのタイトルの下に表示するサーバーの一言紹介です（60文字まで）。空にするとタグライン行は表示されません。',
        maxLength: 60,
        default: 'ゲーム好きがゆるく集まるコミュニティへようこそ！',
      },
      welcomeCardBackgroundPreset: {
        type: 'string',
        title: 'ウェルカムカードの背景プリセット',
        description:
          'カスタム背景画像URLが未設定の場合に使う組み込み背景です（sky=あおぞら／sunset=ゆうやけ／night=よる）。',
        enum: ['sky', 'sunset', 'night'],
        default: 'sky',
      },
      welcomeCardBackgroundUrl: {
        type: ['string', 'null'],
        title: 'ウェルカムカードの背景画像URL',
        description:
          'https の画像URLを指定するとプリセットより優先されます。取得・検証に失敗した場合はプリセットへ自動で切り替わります。',
        maxLength: 2048,
        default: null,
      },
    },
    required: [
      'enabled',
      'welcomeEnabled',
      'welcomeChannelId',
      'welcomeMessage',
      'goodbyeEnabled',
      'goodbyeChannelId',
      'goodbyeMessage',
      'autoRoleEnabled',
      'autoRoleIds',
      'mentionNewMember',
      'welcomeCardEnabled',
      'welcomeCardTagline',
      'welcomeCardBackgroundPreset',
      'welcomeCardBackgroundUrl',
    ],
  },
  events: ['guildMemberAdd', 'guildMemberRemove'],
  commands: [
    {
      name: 'welcome',
      description: 'Onboardingメッセージを確認・テストします',
      subcommands: [
        {
          name: 'preview',
          description: '現在のWelcome/Goodbyeメッセージを自分だけに表示します',
        },
        {
          name: 'test',
          description: '現在のチャンネルへWelcomeメッセージをテスト投稿します',
        },
      ],
    },
  ],
};
