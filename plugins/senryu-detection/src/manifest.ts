import type { PluginManifest } from '@herta/shared';

export const senryuDetectionManifest: PluginManifest = {
  id: 'senryu-detection',
  name: '川柳・俳句・短歌検出',
  version: '1.0.0',
  description:
    'メッセージ全体が五七五 (17音) にぴったり一致したときに、区切り表示付きで返信して知らせます。短歌 (31音) の検出は後続スライスで有効化します',
  author: { name: 'Herta' },
  category: 'fun',
  permissions: [],
  dependencies: [],
  configSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      enabled: {
        type: 'boolean',
        title: '川柳・俳句検出を有効化',
        description:
          'メッセージ全体が五七五 (17音) に一致したときに検出返信を送ります。偶然の一致に割り込む機能のため、既定では無効です',
        default: false,
      },
      allowedChannelIds: {
        type: 'array',
        title: '検出対象チャンネルID',
        description: '空配列の場合はすべてのチャンネルで検出します',
        uniqueItems: true,
        default: [],
        items: { type: 'string', pattern: '^\\d+$' },
      },
      blockedChannelIds: {
        type: 'array',
        title: '検出除外チャンネルID',
        description: '指定したチャンネルでは検出しません（対象チャンネル指定より優先されます）',
        uniqueItems: true,
        default: [],
        items: { type: 'string', pattern: '^\\d+$' },
      },
      detectTanka: {
        type: 'boolean',
        title: '短歌 (31音) も検出対象にする',
        description:
          '五七五七七 (31音) の短歌形も検出対象にします。この設定の実効化は後続スライスで行います',
        default: true,
      },
      cooldownSeconds: {
        type: 'integer',
        title: '同一ユーザーへの検出間隔 (秒)',
        description:
          '同じユーザーのメッセージが続けて一致しても、この秒数の間は次の検出返信を送りません。0 の場合は間隔を空けません',
        minimum: 0,
        maximum: 600,
        default: 60,
      },
    },
    required: [
      'enabled',
      'allowedChannelIds',
      'blockedChannelIds',
      'detectTanka',
      'cooldownSeconds',
    ],
  },
  events: ['messageCreate', 'interactionCreate'],
  commands: [],
};
