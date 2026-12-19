import type { PluginManifest } from '@herta/shared';

export const xEmbedManifest: PluginManifest = {
  id: 'x-embed',
  name: 'X Embed',
  version: '1.1.0',
  description: 'X (Twitter) のステータスリンクを投稿内容のEmbedへ自動展開します',
  author: { name: 'Herta' },
  category: 'utility',
  permissions: [],
  dependencies: [],
  configSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      enabled: {
        type: 'boolean',
        title: 'Xリンクの自動展開を有効化',
        default: true,
      },
      suppressOriginal: {
        type: 'boolean',
        title: '元投稿の公式埋め込みを抑制',
        description:
          '展開に成功した場合に、元メッセージのDiscord公式埋め込みを抑制します（Botにメッセージ管理権限が必要です）',
        default: true,
      },
      allowedChannelIds: {
        type: 'array',
        title: '展開対象チャンネルID',
        description: '空配列の場合はすべてのチャンネルで展開します',
        uniqueItems: true,
        default: [],
        items: { type: 'string', pattern: '^\\d+$' },
      },
      blockedChannelIds: {
        type: 'array',
        title: '展開除外チャンネルID',
        description: '指定したチャンネルでは展開しません（対象チャンネル指定より優先されます）',
        uniqueItems: true,
        default: [],
        items: { type: 'string', pattern: '^\\d+$' },
      },
      maxEmbedsPerMessage: {
        type: 'integer',
        title: '1メッセージあたりの最大展開数',
        minimum: 1,
        maximum: 3,
        default: 2,
      },
      linkVideoWithFixupx: {
        type: 'boolean',
        title: '動画/GIFにfixupxリンクを併記',
        description:
          '動画やGIFを含むツイートの展開に fixupx リンクを併記し、Discord上でインライン再生できるようにします',
        default: true,
      },
      showQuotedTweet: {
        type: 'boolean',
        title: '引用ツイートを表示',
        description: '引用ツイートがある場合に、展開Embedへ引用内容をネスト表示します',
        default: true,
      },
    },
    required: [
      'enabled',
      'suppressOriginal',
      'allowedChannelIds',
      'blockedChannelIds',
      'maxEmbedsPerMessage',
      'linkVideoWithFixupx',
      'showQuotedTweet',
    ],
  },
  events: ['messageCreate', 'interactionCreate'],
  commands: [],
};
