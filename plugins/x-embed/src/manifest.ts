import type { PluginManifest } from '@herta/shared';

export const xEmbedManifest: PluginManifest = {
  id: 'x-embed',
  name: 'X Embed',
  version: '1.8.0',
  description:
    'X (Twitter) のステータスリンクと YouTube / Spotify / TikTok / GitHub / Steam / ニコニコ動画 / Booth / Pixiv のリンクを投稿内容のEmbedへ自動展開します',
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
        title: 'リンクの自動展開を有効化',
        description:
          'X (Twitter) / YouTube / Spotify / TikTok / GitHub / Steam / ニコニコ動画 / Booth / Pixiv の全サービスのリンク展開をまとめて有効/無効化します。サービスごとの ON/OFF は「サービス別リンク展開」で設定します',
        default: true,
      },
      suppressOriginal: {
        type: 'boolean',
        title: '元投稿の公式埋め込みを抑制',
        description:
          '展開に成功した場合に、元メッセージのDiscord公式埋め込みを抑制します（Botにメッセージ管理権限が必要です）。「ネイティブ埋め込みを保持」対象のサービスだけの投稿では抑制しません',
        default: true,
      },
      preserveNativeEmbeds: {
        type: 'object',
        title: '元投稿のネイティブ埋め込みを保持 (動画プレイヤー用)',
        description:
          'Botの自前Embedには動画プレイヤーを付けられないため、対象サービスは元投稿のDiscord公式埋め込み (プレイヤー付き) を抑制せず残し、自前Embedと両方表示します。抑制はメッセージ単位のため、対象外サービスのリンクと混在する投稿では対象外側の展開成功時にまとめて抑制されます。TikTokはネイティブ埋め込みで再生できるか実機確認が取れるまで既定で保持しません。YouTube分は、YouTube展開 (サービス別リンク展開) を有効にした場合にのみ効きます (YouTube展開は既定で無効のため、通常は無効です)',
        additionalProperties: false,
        properties: {
          youtube: {
            type: 'boolean',
            title: 'YouTubeのネイティブ埋め込みを保持',
            default: true,
          },
          tiktok: {
            type: 'boolean',
            title: 'TikTokのネイティブ埋め込みを保持',
            default: false,
          },
        },
        required: ['youtube', 'tiktok'],
        default: { youtube: true, tiktok: false },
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
        description:
          '引用ツイートがある場合に「引用元ポストを見る」ボタンを表示します。引用元はボタンを押した人にだけ表示されます (全員への自動表示はしません)。無効にするとボタンも表示されません',
        default: true,
      },
      enableReminders: {
        type: 'boolean',
        title: '後で通知 (リマインダー) を有効化',
        description:
          'X 展開メッセージに「後で通知」ボタンを表示します。押したユーザーは通知時刻 (1時間後 / 今日21時 / 日時指定) を選べ、予定時刻に DM でリマインドを受けます',
        default: true,
      },
      providers: {
        type: 'object',
        title:
          'サービス別リンク展開 (YouTube / Spotify / TikTok / GitHub / Steam / ニコニコ動画 / Booth / Pixiv)',
        description:
          'サービスごとにリンク展開を有効/無効化します。YouTube / Spotify / TikTok は公式oEmbed、GitHub / Steam / ニコニコ動画 / Booth / Pixiv は各サービスの公開API等で展開します。YouTube は Discord のネイティブ埋め込みでタイトル・サムネイル・動画再生が揃うため既定で無効です (有効にすると従来どおり展開します)。X (Twitter) はサービス別設定の対象外で、「リンクの自動展開を有効化」が無効な場合は全サービスの展開が止まります',
        additionalProperties: false,
        properties: {
          youtube: {
            type: 'boolean',
            title: 'YouTubeリンクを展開',
            description:
              '既定では展開しません。Discord のネイティブ埋め込みでタイトル・サムネイル・動画再生が表示されるため、Herta は YouTube リンクに返信しません。有効にすると oEmbed で展開します',
            default: false,
          },
          spotify: {
            type: 'boolean',
            title: 'Spotifyリンクを展開',
            default: true,
          },
          tiktok: {
            type: 'boolean',
            title: 'TikTokリンクを展開',
            default: true,
          },
          github: {
            type: 'boolean',
            title: 'GitHubリンクを展開',
            default: true,
          },
          steam: {
            type: 'boolean',
            title: 'Steamリンクを展開',
            default: true,
          },
          nicovideo: {
            type: 'boolean',
            title: 'ニコニコ動画リンクを展開',
            default: true,
          },
          booth: {
            type: 'boolean',
            title: 'Boothリンクを展開',
            default: true,
          },
          pixiv: {
            type: 'boolean',
            title: 'Pixivリンクを展開',
            default: true,
          },
        },
        required: [
          'youtube',
          'spotify',
          'tiktok',
          'github',
          'steam',
          'nicovideo',
          'booth',
          'pixiv',
        ],
        default: {
          youtube: false,
          spotify: true,
          tiktok: true,
          github: true,
          steam: true,
          nicovideo: true,
          booth: true,
          pixiv: true,
        },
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
      'enableReminders',
      'providers',
      'preserveNativeEmbeds',
    ],
  },
  events: ['messageCreate', 'interactionCreate'],
  commands: [],
};
