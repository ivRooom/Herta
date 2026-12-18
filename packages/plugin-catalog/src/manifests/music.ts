import type { PluginManifest } from '@herta/shared';

export const musicManifest: PluginManifest = {
  id: 'music',
  name: 'Music',
  version: '1.0.0',
  description:
    'ボイスチャンネルで音楽を再生します。`/music play`で曲名検索またはYouTube / SoundCloudのURLから再生でき、キューへの追加や一覧表示ができます。再生にはLavalink基盤が必要です',
  author: { name: 'Herta' },
  category: 'fun',
  permissions: [
    {
      id: 'music.play',
      name: '音楽再生リクエスト',
      description: '曲の再生・キューへの追加を行います',
    },
    {
      id: 'music.control',
      name: '音楽再生の制御',
      description: '再生の停止・退出などの制御を行います',
    },
  ],
  dependencies: [],
  configSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      enabled: {
        type: 'boolean',
        title: '音楽再生を有効化する',
        default: false,
        'x-herta-ui': {
          section: '基本設定',
          help: '有効化すると`/music`コマンドでボイスチャンネルへ音楽を再生できます。再生基盤(Lavalink)が未稼働の場合は有効化しても再生できません。VC Recap記録中は音楽を再生できません(Guild単位の排他)。',
        },
      },
      allowedChannelIds: {
        type: 'array',
        title: '利用可能チャンネル',
        uniqueItems: true,
        maxItems: 50,
        default: [],
        items: { type: 'string', pattern: '^\\d+$' },
        'x-herta-ui': {
          section: '基本設定',
          widget: 'discord-channel',
          channelKind: 'text',
          multiple: true,
          placeholder: '空の場合は全チャンネルで利用できます',
        },
      },
      djRoleIds: {
        type: 'array',
        title: 'DJロール',
        uniqueItems: true,
        maxItems: 50,
        default: [],
        items: { type: 'string', pattern: '^\\d+$' },
        'x-herta-ui': {
          section: '基本設定',
          widget: 'discord-role',
          multiple: true,
          placeholder: '空の場合は全員が操作できます',
          help: 'S1では参照のみで、制御コマンドの制限はS2で適用します。',
        },
      },
      maxQueueSize: {
        type: 'integer',
        title: 'キューの最大件数',
        minimum: 1,
        maximum: 1000,
        default: 200,
        'x-herta-ui': {
          section: '基本設定',
          help: '再生待ちキューに保持できる最大件数です。',
        },
      },
    },
    required: ['enabled', 'allowedChannelIds', 'djRoleIds', 'maxQueueSize'],
  },
  events: [],
  commands: [
    {
      name: 'music',
      description: 'ボイスチャンネルで音楽を再生します',
      subcommands: [
        {
          name: 'play',
          description: '曲名検索またはYouTube / SoundCloudのURLで再生・キュー追加します',
          options: [
            {
              name: 'query',
              description: '曲名、またはYouTube / SoundCloudのURL(sc:を付けるとSoundCloud検索)',
              type: 'string',
              required: true,
            },
          ],
        },
        {
          name: 'queue',
          description: '再生中の曲とキューの一覧を表示します',
        },
        {
          name: 'leave',
          description: '再生を止めてボイスチャンネルから退出します',
        },
      ],
    },
  ],
};
