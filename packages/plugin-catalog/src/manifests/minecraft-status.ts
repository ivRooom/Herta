import type { PluginManifest } from '@herta/shared';

export const minecraftStatusManifest: PluginManifest = {
  id: 'minecraft-status',
  name: 'Minecraft Status',
  version: '1.7.0',
  description: 'Minecraftサーバーの稼働状態・プレイヤー・リソースを確認できます',
  author: { name: 'Herta' },
  category: 'utility',
  permissions: [
    {
      id: 'minecraft-status.view',
      name: 'Minecraft Status 閲覧',
      description: 'Minecraftサーバーの稼働状態を確認します',
    },
    {
      id: 'minecraft-status.control',
      name: 'Minecraft サーバー操作',
      description:
        'Minecraftサーバーの起動・停止・再起動・セーブ・再生成を行います（運営ロール限定）',
    },
    {
      id: 'minecraft-status.whitelist',
      name: 'Minecraft ホワイトリスト審査',
      description: 'Minecraftアカウント連携申請の承認・却下・再同期を行います（専用ロール必須）',
    },
  ],
  dependencies: [],
  configSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      enabled: {
        type: 'boolean',
        title: 'Minecraft Statusを有効化する',
        default: true,
        'x-herta-ui': { section: '基本設定' },
      },
      ephemeralResponses: {
        type: 'boolean',
        title: '状態コマンドを自分だけに表示する',
        default: false,
        'x-herta-ui': {
          section: '表示設定',
          help: 'ONにすると /mc の結果を実行者だけに表示します。',
        },
      },
      showResources: {
        type: 'boolean',
        title: 'リソース使用量を表示する',
        default: true,
        'x-herta-ui': { section: '表示設定' },
      },
      showPerformanceGraph: {
        type: 'boolean',
        title: 'パフォーマンスグラフを表示する',
        default: true,
        'x-herta-ui': {
          section: '表示設定',
          help: 'ONにすると /mc status のカードに直近30分の CPU・メモリ推移グラフを表示します。',
        },
      },
      showServers: {
        type: 'boolean',
        title: '各サーバーの状態を表示する',
        default: true,
        'x-herta-ui': {
          section: '表示設定',
          help: 'main / proxy / resource など構成サーバーごとの状態を表示します。',
        },
      },
      showBackup: {
        type: 'boolean',
        title: '最新バックアップを表示する',
        default: true,
        'x-herta-ui': { section: '表示設定' },
      },
      staleAfterMinutes: {
        type: 'integer',
        title: '古いデータとみなす分数',
        minimum: 1,
        maximum: 60,
        default: 3,
        'x-herta-ui': {
          section: '表示設定',
          help: '状態データの最終更新からこの分数を超えたら、古い可能性を表示します。',
        },
      },
      announceReports: {
        type: 'boolean',
        title: '日次レポートをDiscordに通知する',
        default: false,
        'x-herta-ui': {
          section: '通知設定',
          help: 'ONにすると、毎朝生成される Minecraft 日次レポートのリンクを指定チャンネルへ投稿します。',
        },
      },
      reportChannelId: {
        type: 'string',
        title: 'レポート通知先チャンネルID',
        default: '',
        'x-herta-ui': {
          section: '通知設定',
          help: '日次レポートのリンクを投稿するテキストチャンネルのIDを指定します。',
        },
      },
      announceEvents: {
        type: 'boolean',
        title: 'サーバーの起動/停止をDiscordに通知する',
        default: false,
        'x-herta-ui': {
          section: '通知設定',
          help: 'ONにすると、Minecraft サーバーの起動・停止・異常終了を指定チャンネルへ投稿します（接続による自動起動・自動停止も対象）。',
        },
      },
      eventChannelId: {
        type: 'string',
        title: '起動/停止の通知先チャンネルID',
        default: '',
        'x-herta-ui': {
          section: '通知設定',
          help: '起動/停止イベントを投稿するテキストチャンネルのIDを指定します。レポート通知先と分けることも、同じチャンネルにすることもできます。',
        },
      },
      operatorRoleIds: {
        type: 'array',
        title: 'サーバー操作を追加で許可するロールID',
        items: { type: 'string' },
        default: [],
        'x-herta-ui': {
          section: '起動コマンド',
          help: '必須ロール（コードで指定）に加えて /mc main・/mc resource の操作を許可するロールIDを指定します。',
        },
      },
      whitelistApproverRoleIds: {
        type: 'array',
        title: 'ホワイトリスト承認を許可するロールID（専用ロール）',
        items: { type: 'string' },
        default: [],
        'x-herta-ui': {
          section: 'ホワイトリスト承認',
          help: '/mc whitelist の承認・却下・再同期を実行できる専用ロールのIDを指定します。未設定の場合は誰も実行できません。',
        },
      },
      whitelistOpsChannelId: {
        type: 'string',
        title: 'ホワイトリスト審査通知の通知先チャンネルID',
        default: '',
        'x-herta-ui': {
          section: 'ホワイトリスト承認',
          help: 'ホワイトリスト連携申請が届いたら即時通知し、審査待ちが続く場合は3時間ごとにリマインドを投稿するテキストチャンネルのIDを指定します。未設定の場合は通知しません。',
        },
      },
    },
    required: [
      'enabled',
      'ephemeralResponses',
      'showResources',
      'showPerformanceGraph',
      'announceReports',
      'reportChannelId',
      'announceEvents',
      'eventChannelId',
      'whitelistOpsChannelId',
      'showServers',
      'showBackup',
      'staleAfterMinutes',
    ],
  },
  events: [],
  commands: [
    {
      name: 'mc',
      description: 'Minecraftサーバーの状態を確認します',
      subcommands: [
        { name: 'status', description: '現在の稼働状態・プレイヤー・リソースを表示します' },
        {
          name: 'main',
          description: 'メインワールドを操作します（運営ロール限定）',
          options: [
            {
              name: 'action',
              description: '実行する操作',
              type: 'string',
              required: true,
              choices: [
                { name: 'start（起動）', value: 'start' },
                { name: 'stop（セーブして停止）', value: 'stop' },
                { name: 'restart（セーブして再起動）', value: 'restart' },
                { name: 'save（セーブ）', value: 'save' },
              ],
            },
            {
              name: 'force',
              description: 'プレイヤー接続中でも強制実行します（stop / restart のみ）',
              type: 'boolean',
              required: false,
            },
          ],
        },
        {
          name: 'link',
          description: 'Minecraftアカウント連携の申請・確認をします',
          options: [
            {
              name: 'action',
              description: '実行する操作',
              type: 'string',
              required: true,
              choices: [
                { name: 'apply（申請する）', value: 'apply' },
                { name: 'status（状態を見る）', value: 'status' },
                { name: 'cancel（申請を取り消す）', value: 'cancel' },
              ],
            },
            {
              name: 'username',
              description: 'Minecraftユーザー名（applyのとき必須）',
              type: 'string',
              required: false,
            },
          ],
        },
        {
          name: 'whitelist',
          description: '連携申請の審査をします（専用ロール必須）',
          options: [
            {
              name: 'action',
              description: '実行する操作',
              type: 'string',
              required: true,
              choices: [
                { name: 'list（申請一覧）', value: 'list' },
                { name: 'approve（承認）', value: 'approve' },
                { name: 'reject（却下）', value: 'reject' },
                { name: 'retry（再同期）', value: 'retry' },
              ],
            },
            {
              name: 'request',
              description: '申請ID（approve / reject のとき必須）',
              type: 'string',
              required: false,
            },
            {
              name: 'note',
              description: '審査メモ（reject のとき必須）',
              type: 'string',
              required: false,
            },
            {
              name: 'job',
              description: '同期ジョブID（retry のとき必須）',
              type: 'string',
              required: false,
            },
          ],
        },
        {
          name: 'resource',
          description: '資源サーバーを操作します（運営ロール限定）',
          options: [
            {
              name: 'action',
              description: '実行する操作',
              type: 'string',
              required: true,
              choices: [
                { name: 'start（起動）', value: 'start' },
                { name: 'stop（セーブして停止）', value: 'stop' },
                { name: 'restart（セーブして再起動）', value: 'restart' },
                { name: 'save（セーブ）', value: 'save' },
                { name: 'regenerate（ワールド再生成）', value: 'regenerate' },
              ],
            },
            {
              name: 'force',
              description: 'プレイヤー接続中でも強制実行します（stop / restart のみ）',
              type: 'boolean',
              required: false,
            },
          ],
        },
      ],
    },
  ],
};
