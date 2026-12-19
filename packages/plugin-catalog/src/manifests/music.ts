import type { PluginManifest } from '@herta/shared';

export const musicManifest: PluginManifest = {
  id: 'music',
  name: 'Music',
  version: '1.2.0',
  description:
    'ボイスチャンネルで音楽を再生します。`/music play`で曲名検索またはYouTube / SoundCloudのURLから再生でき、キューへの追加や一覧表示、スキップ・一時停止・ループ・音量などの制御もできます。現在のキューを名前付きプレイリストとして保存・呼び出しでき、最近再生した曲の履歴も表示できます。再生にはLavalink基盤が必要です',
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
          help: '設定すると、スキップ・停止・音量などの制御はDJロールを持つメンバーか、対象の曲をリクエストした本人だけが行えます。未設定の場合は、再生中のボイスチャンネルに参加している全員が操作できます。',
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
        {
          name: 'skip',
          description: '再生中の曲をスキップして次の曲へ進みます',
        },
        {
          name: 'pause',
          description: '再生を一時停止します',
        },
        {
          name: 'resume',
          description: '一時停止した再生を再開します (停止後はキューの次の曲から再開します)',
        },
        {
          name: 'stop',
          description: '再生を停止します (キューは保持されます)',
        },
        {
          name: 'nowplaying',
          description: '再生中の曲と操作パネルを表示します',
        },
        {
          name: 'loop',
          description: 'ループ再生の方法を設定します',
          options: [
            {
              name: 'mode',
              description: 'オフ / 現在の曲 / キュー全体',
              type: 'string',
              required: true,
              choices: [
                { name: 'オフ', value: 'off' },
                { name: '現在の曲', value: 'track' },
                { name: 'キュー全体', value: 'queue' },
              ],
            },
          ],
        },
        {
          name: 'shuffle',
          description: 'キューの順番をシャッフルします',
        },
        {
          name: 'volume',
          description: '音量を変更します',
          options: [
            {
              name: 'volume',
              description: '音量 (0〜100)',
              type: 'integer',
              required: true,
              minValue: 0,
              maxValue: 100,
            },
          ],
        },
        {
          name: 'seek',
          description: '指定した位置へ移動します',
          options: [
            {
              name: 'position',
              description: '移動先の位置 (mm:ss 形式、例: 1:30)',
              type: 'string',
              required: true,
            },
          ],
        },
        {
          name: 'remove',
          description: 'キューの指定した順番の曲を削除します',
          options: [
            {
              name: 'position',
              description: '削除する曲の順番 (キューの先頭が1)',
              type: 'integer',
              required: true,
              minValue: 1,
            },
          ],
        },
        {
          name: 'clear',
          description: 'キューを空にします (再生中の曲はそのまま再生されます)',
        },
        {
          name: 'playlist',
          description:
            'プレイリストを保存・呼び出しします (保存/削除は自分のプレイリストだけが対象です)',
          options: [
            {
              name: 'action',
              description: '操作の種類',
              type: 'string',
              required: true,
              choices: [
                { name: '保存 (現在のキューを名前付きで保存)', value: 'save' },
                { name: '呼び出し (キューへ追加)', value: 'load' },
                { name: '一覧 (自分のプレイリスト)', value: 'list' },
                { name: '表示 (中身を見る)', value: 'show' },
                { name: '削除', value: 'delete' },
              ],
            },
            {
              name: 'name',
              description: 'プレイリスト名 (一覧以外で必要、100文字まで)',
              type: 'string',
              required: false,
            },
          ],
        },
        {
          name: 'recent',
          description: '最近再生した曲の履歴を表示します (直近20件)',
        },
      ],
    },
  ],
};
