# X Embed Plugin

X Embed Pluginは、Discord Guild内で投稿された X (旧Twitter) のステータスリンクを、ツイート本文のEmbedへ自動展開する公式Pluginです。元ネタは ComebackTwitterEmbed (Qiita) で、Herta #1165 の S1 (MVP) として実装しました。

## 有効化

1. Herta StudioへDiscord OAuthでログインします。
2. 対象Guildの`Plugin Manager`を開きます。
3. `X Embed`を有効化し、必要に応じて設定を変更します。

Botには Message Content Intent が必要です (Auto Response 等で有効化済みの場合は追加作業不要)。

## 動作

- `x.com` / `twitter.com` の `/<user>/status/<id>` URL を検知し、ツイートを取得して Embed で返信します。
  - 著者 (名前・@ID・アイコン)、本文、画像、❤️いいね / 🔁リポスト / 💬リプライ数 (閲覧数がある場合のみ 👁) を表示します。
  - 複数画像は同一URLの複数Embedで最大4枚まで表示します。動画/GIFはサムネイル画像で表示します (動画のインライン再生は S2 で対応予定)。
- 取得は認証不要の公開APIを二重化しています: 主系 FxTwitter API v2、失敗時は VxTwitter API へフォールバックします。両方失敗した場合は何もせず元リンクを残します (fail-soft)。X公式APIキーやSecretは不要です。
- 展開には「削除」ボタン (Danger) が付きます。押せるのは元投稿者本人か、メッセージ管理権限を持つメンバーだけです。
- `suppressOriginal` が有効な場合、展開に成功した元投稿の Discord 公式埋め込みを抑制します (Botにメッセージ管理権限が必要です。失敗しても展開は続行します)。

## 展開しない条件

- `<URL>` 形式 (Discordの埋め込み抑制記法) と `||URL||` (スポイラー) の内側のURL
- Bot・Webhook・システムメッセージ
- `fxtwitter.com` / `vxtwitter.com` / `fixupx.com` / `fixvx.com` 等の代替ドメインのリンク
- プロフィールURLなどステータス以外のURL
- 同一ツイートの重複 (1回だけ展開)。1メッセージあたりの展開数は `maxEmbedsPerMessage` まで

## Plugin設定

| 設定                  | 型       | 既定値 | 説明                                         |
| --------------------- | -------- | ------ | -------------------------------------------- |
| `enabled`             | boolean  | `true` | 自動展開の有効/無効                          |
| `suppressOriginal`    | boolean  | `true` | 展開成功時に元投稿の公式埋め込みを抑制します |
| `allowedChannelIds`   | string[] | `[]`   | 展開対象チャンネル。空配列は全チャンネルです |
| `blockedChannelIds`   | string[] | `[]`   | 展開除外チャンネル。対象指定より優先されます |
| `maxEmbedsPerMessage` | integer  | `2`    | 1メッセージあたりの最大展開数 (1〜3)         |

設定はJSON Schemaで検証されます。DBは使用しません (ステートレス)。

## 対象外 (後続スライス)

- S2: 動画/GIFのインライン再生 (fixupx リンク併記)、引用ツイートのネスト表示
- S3: 翻訳ボタン、画像の添付ファイル再投稿、NGワード、ユーザー/ロール単位のオプトアウト
