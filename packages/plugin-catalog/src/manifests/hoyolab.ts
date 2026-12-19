import type { PluginManifest } from '@herta/shared';

export const hoyolabManifest: PluginManifest = {
  id: 'hoyolab',
  name: 'HoYoLAB連携',
  version: '1.1.0',
  description:
    'HoYoLABのデイリーチェックインをDiscordから今すぐ実行し、連携の登録状態も確認できます（対象は連携済みの自分のアカウントのみ）',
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
        title: 'HoYoLAB連携を有効化する',
        default: false,
        'x-herta-ui': { section: '基本設定' },
      },
    },
    required: ['enabled'],
  },
  events: [],
  commands: [
    {
      name: 'hoyolab-checkin',
      description: 'HoYoLABのデイリーチェックインを今すぐ実行する（連携済みタイトル分）',
    },
    {
      name: 'hoyolab-link',
      description: 'HoYoLAB連携の登録状態を確認し、ポータルの連携ページを開く',
    },
  ],
};
