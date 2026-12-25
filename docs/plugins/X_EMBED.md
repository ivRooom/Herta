# X Embed Plugin

X Embed Pluginは、Discord Guild内で投稿されたリンクを投稿内容のEmbedへ自動展開する公式Pluginです。元ネタは ComebackTwitterEmbed (Qiita) で、Herta #1165 の S1 (MVP) として X (旧Twitter) のステータスリンク展開を実装し、#1185 の S2 で X 展開の強化、#1186 の S3 でプロバイダ構造化と YouTube / Spotify / TikTok の展開、#1187 の S4 で GitHub / Steam / ニコニコ動画の展開、#1207 の S5a で Booth の展開、#1205 の S7 で「後で通知」リマインダー、S5b で Pixiv の展開を追加しました。ポータル「あとで見る」連携 (ivrm-web Epic #3228 の S3) で、展開メッセージからポータルへリンクを保存する「あとで見るに保存」ボタンを追加しました。#1257 で、YouTube の動画を Discord 上でその場再生できるよう、ネイティブ埋め込みを保持する「両方出す」方式を追加しました。その後の実機確認で、YouTube は Discord のネイティブ埋め込みだけでタイトル・サムネイル・動画再生が揃うため Herta の返信自体が不要と判断し、YouTube を既定では展開対象から外しました (`providers.youtube` を Guild 設定で有効にすれば従来どおり展開します)。

## 有効化

1. Herta StudioへDiscord OAuthでログインします。
2. 対象Guildの`Plugin Manager`を開きます。
3. `X Embed`を有効化し、必要に応じて設定を変更します。

Botには Message Content Intent が必要です (Auto Response 等で有効化済みの場合は追加作業不要)。

## 動作

- `x.com` / `twitter.com` の `/<user>/status/<id>` URL を検知し、ツイートを取得して Embed で返信します。
  - 著者 (名前・@ID・アイコン)、本文、画像、❤️いいね / 🔁リポスト / 💬リプライ数 (閲覧数がある場合のみ 👁) を表示します。
  - 複数画像は同一URLの複数Embedで最大4枚まで表示します。動画/GIFはサムネイル画像で表示します。
  - メディアがある場合は Embed に `Media count` / `Media type` フィールドを表示します。
  - 引用ツイートがある場合は「引用元ポストを見る」ボタンが付きます。引用元は全員へ自動表示せず、ボタンを押した人にだけ ephemeral で表示します (`showQuotedTweet` でボタンごと無効化できます)。
  - 動画/GIFがある場合は、展開メッセージに fixupx リンクを併記し、Discord上でインライン再生できるようにします (`linkVideoWithFixupx` で無効化できます)。
- 取得は認証不要の公開APIを二重化しています: 主系 FxTwitter API v2、失敗時は VxTwitter API へフォールバックします。両方失敗した場合は何もせず元リンクを残します (fail-soft)。X公式APIキーやSecretは不要です。
- YouTube / Spotify / TikTok のリンクは各サービスの公式 oEmbed (認証不要) で展開します。サービスごとに `providers` 設定で ON/OFF できます (YouTube のみ既定 OFF です)。
  - YouTube: **既定では展開しません**。Discord のネイティブ埋め込みでタイトル・サムネイル・動画再生が表示されるため、Herta は YouTube リンクに返信せず、ネイティブ埋め込みに任せます。そのため YouTube リンクでは「あとで見るに保存」「後で通知」ボタンも付きません。`providers.youtube` を有効にした場合のみ、`youtube.com/watch?v=` / `youtu.be/` / `youtube.com/shorts/` / `youtube.com/live/` / `music.youtube.com/watch?v=` をタイトル・チャンネル名・サムネイル付きで展開します (色: 赤)。Bot の自前 Embed には動画プレイヤーを付けられない (Discord の仕様) ため、展開時は元投稿のネイティブ埋め込み (プレイヤー付き) を抑制せず残し、自前 Embed と両方表示します (`preserveNativeEmbeds.youtube` で変更できます。この設定は YouTube 展開を有効にした場合にのみ効きます)。Shorts / Live は元 URL のネイティブ埋め込みにプレイヤーが付かないため、展開メッセージに watch 形式の URL を併記して Discord に unfurl させ、プレイヤー付きで表示します (こちらも YouTube 展開を有効にした場合のみです)。
  - Spotify: `open.spotify.com` の track / album / playlist / episode / show をタイトル・サムネイル付きで展開します (色: 緑)。Spotify の oEmbed は著者情報を返さないため、著者は表示しません。
  - TikTok: `tiktok.com/@<user>/video/<id>` を展開します (色: 黒)。TikTok の oEmbed はタイトル・著者・サムネイルを返さないため、著者名は URL の @ID から補って表示します。`vm.tiktok.com` 等の短縮URLは oEmbed が解決できないため対象外です。
  - oEmbed の展開にも「削除」ボタンが付きます (押せるのは元投稿者本人かメッセージ管理権限者だけ、X 展開と同じです)。取得に失敗した場合は何もせず元リンクを残します (fail-soft)。
- GitHub / Steam / ニコニコ動画 / Booth / Pixiv のリンクは各サービスの公開 API 等 (認証不要) で展開します。サービスごとに `providers` 設定で ON/OFF できます。展開には「削除」ボタンが付きます (権限は X 展開と同じです)。取得に失敗した場合は何もせず元リンクを残します (fail-soft)。
  - GitHub: `github.com/<owner>/<repo>` はリポジトリ名・説明・オーナー・⭐スター数・🍴フォーク数・言語を、`/issues/<n>` と `/pull/<n>` はタイトル・状態・著者・本文抜粋を表示します (色: ダークグレー)。公式 oEmbed が無いため公開 REST API (`api.github.com`) を使います。未認証 API は IP 単位で 60 リクエスト/時のレート制限があるため、取得成功した結果は10分間キャッシュして再取得を抑えます。レート制限に達した場合はそのリンクを展開しません (fail-soft)。
  - Steam: `store.steampowered.com/app/<id>` をゲーム名・ヘッダー画像・価格・発売日・ジャンル・開発元付きで展開します (色: ネイビー)。ストアの公開エンドポイント (`appdetails`) から日本向け (cc=jp / l=japanese) で取得します。
  - ニコニコ動画: `nicovideo.jp/watch/<id>` と `nico.ms/<id>` をタイトル・説明・サムネイル・投稿者・再生数・コメント数・長さ付きで展開します (色: グレー)。公式 oEmbed は現在利用できない (404) ため、公開 API `getthumbinfo` を使います。生放送 (`lv` から始まる ID) は対象外です。
  - Booth: `booth.pm/<locale>/items/<id>` と `<shop>.booth.pm/items/<id>` を商品名・説明・価格・状態 (売り切れ/販売終了)・カテゴリ・ほしいもの数・ショップ名・サムネイル付きで展開します (色: BOOTHレッド)。非公式 JSON (`booth.pm/ja/items/<id>.json`) を主系に使い、失敗時は商品ページの OGP へフォールバックします (OGP では価格・ショップ名は表示されません)。ロケール無しの `booth.pm/items/<id>` は実在しないため対象外です。
  - Pixiv: `pixiv.net/artworks/<id>` (www 有無・言語パス付き含む) をタイトル・説明・作者・サムネイル・♥ブックマーク数・👁閲覧数・ページ数・タグ付きで展開します (色: pixivブルー)。非公式 ajax API (`www.pixiv.net/ajax/illust/<id>`) を主系に使い、失敗時は作品ページの OGP へフォールバックします (OGP ではカウント類は表示されません)。サムネイルは公式の埋め込み用画像 (`embed.pixiv.net/artwork.php`) を使います (i.pximg.net の画像は Referer が無いと取得できないため)。公式 oEmbed は利用できない (400 / 404) ため使いません。年齢制限作品など未ログインで取得できない作品は展開しません (fail-soft)。
- 展開にはボタンが付きます。
  - 「削除」ボタン (Danger): 押せるのは元投稿者本人か、メッセージ管理権限を持つメンバーだけです。
  - 「翻訳」ボタン (Primary): 誰でも押せます。ツイート本文を日本語へ翻訳し、押した人だけに見える形 (ephemeral) で返します。翻訳は認証不要の無料エンドポイント (translate.googleapis.com) を使い、失敗しても展開には影響しません。元ツイートが日本語の場合はその旨を返します。連打抑止のためユーザ単位のクールダウン (5秒) があります。
  - 「引用元ポストを見る」ボタン (Secondary、引用ツイートがある場合だけ): 誰でも押せます。引用元ポストを通常の展開形式で、押した人だけに見える形 (ephemeral) で表示します。取得に失敗した場合はその旨を ephemeral で返します。連打抑止のためユーザ単位のクールダウン (5秒) があります。
  - 「メディアを添付ファイルとして表示」ボタン (Secondary、メディアがある場合だけ): 押せるのは元投稿者本人か、メッセージ管理権限を持つメンバーだけです。メディアを実ファイルとして再投稿します。添付上限 (25MB) を超えるメディアは表示できず、その旨を案内します。動画は上限に収まる最大の解像度を選びます。
  - 「後で通知」ボタン (Secondary、`enableReminders` が有効な場合だけ): 誰でも押せます。後述のリマインダーを設定します。
  - 「あとで見るに保存」ボタン (Secondary、2行目に単独表示。Bot API の env が設定されている場合だけ): 誰でも押せます。押した本人のポータル「あとで見る」ライブラリへ展開元のリンクを保存します。後述します。
- `suppressOriginal` が有効な場合、展開に成功した元投稿の Discord 公式埋め込みを抑制します (Botにメッセージ管理権限が必要です。失敗しても展開は続行します)。ただし `preserveNativeEmbeds` の対象サービス (YouTube は展開を有効にした場合、TikTok は設定で有効にした場合) だけの投稿では抑制せず、元投稿のネイティブ埋め込みを残します。抑制はメッセージ単位でしかできないため、保持対象と抑制対象のリンクが混在する投稿では、抑制対象の展開が成功した時点で元投稿ごと抑制されます (その場合も Shorts / Live は併記した watch URL から再生できます)。なお、展開メッセージの「削除」ボタンは Herta 側の展開メッセージを削除するもので、元投稿に残したネイティブ埋め込みは元投稿側に残ります。

## 後で通知 (リマインダー)

- X 展開メッセージの「後で通知」ボタンを押すと、押した人だけに見える形 (ephemeral) で「いつ見返しますか？通知は自分へのDMに届きます。」と時刻の選択肢 ([1時間後] [今日21時] [日時を指定]) が表示されます。
  - 「今日21時」は日本時間 (JST) 基準で、既に21時を過ぎている場合は翌日の21時になります。
  - 「日時を指定」はモーダルで日時を入力します。`2026/12/25 21:00` のような形式で、日本時間として解釈します (年を省略した場合は今年)。形式が読み取れない場合や過去の日時を指定した場合はエラーが返り、時刻選択からやり直せます。
- リマインダーは DB (`x_embed_reminders` テーブル) に保存され、Bot の再起動を跨いでも保持されます。スケジューラが30秒間隔で予定時刻になったリマインダーを処理し、対象ユーザーへ DM で通知します (ツイート URL と元の投稿へのリンクを含みます)。
- 同じツイートに対して同じユーザーが再度リマインダーを設定した場合は、既存のリマインダーの通知時刻が新しい指定で上書きされます (重複した DM は届きません)。
- DM が送れない場合 (DM を閉じている等) は、ログに記録だけを残してリマインダーを消化済みにします (再送はしません)。

## あとで見る (ポータル保存)

- 展開メッセージの「あとで見るに保存」ボタンを押すと、展開元のリンクが**押した本人**のメンバーポータル「あとで見る」(`https://member.ivrm.jp/saved-links`) に保存され、結果が押した人だけに見える形 (ephemeral) で返ります。誰が押しても保存先は押した本人のライブラリで、他人の分へは保存できません。
- 対象は全プロバイダの展開メッセージ (X / YouTube / Spotify / TikTok / GitHub / Steam / ニコニコ動画 / Booth / Pixiv) です。保存される URL とタイトルは展開 Embed のものを使い、元の投稿への参照 (チャンネル・メッセージ ID) も一緒に保存されるため、ポータルから元のメッセージへ戻れます。
- 同じリンクを再度保存しても重複しません。「すでに保存されています」と返り、ポータル側で付けたタイトル・メモ・タグは上書きされません。
- ポータルに登録していないメンバーが押した場合は、その旨とポータルへの案内が返ります。
- 保存は ivrm-web の Bot API (`POST /saved-links/bot/save`、HMAC 署名) 経由で行います。有効化には Bot の env `IVRM_WEB_API_BASE_URL` (他の連携と共用) と `HERTA_SAVED_LINKS_BOT_SECRET` (ivrm-web 側と対になる共有鍵)、および ivrm-web 側のフラグ `SAVED_LINKS_BOT_API_ENABLED=true` が必要です。env が揃わない間はボタン自体を表示しません。API に接続できない場合も展開自体には影響せず、失敗の案内だけが返ります (fail-soft)。連打抑止のためユーザ単位のクールダウン (5秒) があります。

## 展開しない条件

- `<URL>` 形式 (Discordの埋め込み抑制記法) と `||URL||` (スポイラー) の内側のURL
- Bot・Webhook・システムメッセージ
- `fxtwitter.com` / `vxtwitter.com` / `fixupx.com` / `fixvx.com` 等の代替ドメインのリンク
- プロフィールURLなどステータス以外のURL、YouTube のチャンネルURL、Spotify のアーティストURL、TikTok の短縮URL、GitHub のプロフィール/リポジトリ内ファイルURL、Steam のバンドルURL、ニコニコ生放送のURLなど、コンテンツ単位でないURL
- 同一コンテンツの重複 (1回だけ展開)。1メッセージあたりの展開数は全サービス合算で `maxEmbedsPerMessage` まで。取得試行回数にも全サービス合算の上限 (6回) があり、取得できないリンクが多い場合は途中で打ち切ります

## Plugin設定

| 設定                           | 型       | 既定値  | 説明                                                                                                              |
| ------------------------------ | -------- | ------- | ----------------------------------------------------------------------------------------------------------------- |
| `enabled`                      | boolean  | `true`  | 自動展開の有効/無効                                                                                               |
| `suppressOriginal`             | boolean  | `true`  | 展開成功時に元投稿の公式埋め込みを抑制します                                                                      |
| `allowedChannelIds`            | string[] | `[]`    | 展開対象チャンネル。空配列は全チャンネルです                                                                      |
| `blockedChannelIds`            | string[] | `[]`    | 展開除外チャンネル。対象指定より優先されます                                                                      |
| `maxEmbedsPerMessage`          | integer  | `2`     | 1メッセージあたりの最大展開数 (1〜3)                                                                              |
| `linkVideoWithFixupx`          | boolean  | `true`  | 動画/GIFに fixupx リンクを併記してインライン再生する                                                              |
| `showQuotedTweet`              | boolean  | `true`  | 「引用元ポストを見る」ボタンを表示する (押した人だけに表示)                                                       |
| `enableReminders`              | boolean  | `true`  | 「後で通知」ボタンと DM リマインダーを有効にする                                                                  |
| `preserveNativeEmbeds.youtube` | boolean  | `true`  | YouTube 展開時に元投稿のネイティブ埋め込み (プレイヤー) を保持する (`providers.youtube` を有効にした場合のみ効く) |
| `preserveNativeEmbeds.tiktok`  | boolean  | `false` | TikTok 展開時に元投稿のネイティブ埋め込みを保持する (実機確認後に有効化を判断)                                    |
| `providers.youtube`            | boolean  | `false` | YouTube リンクを oEmbed で展開する (既定 OFF: Discord のネイティブ埋め込みに任せる)                               |
| `providers.spotify`            | boolean  | `true`  | Spotify リンクを oEmbed で展開する                                                                                |
| `providers.tiktok`             | boolean  | `true`  | TikTok リンクを oEmbed で展開する                                                                                 |
| `providers.github`             | boolean  | `true`  | GitHub リンクを公開 REST API で展開する                                                                           |
| `providers.steam`              | boolean  | `true`  | Steam リンクをストア公開 API で展開する                                                                           |
| `providers.nicovideo`          | boolean  | `true`  | ニコニコ動画リンクを getthumbinfo で展開する                                                                      |
| `providers.booth`              | boolean  | `true`  | Booth 商品リンクを商品 JSON / OGP で展開する                                                                      |
| `providers.pixiv`              | boolean  | `true`  | Pixiv 作品リンクを ajax API / OGP で展開する                                                                      |

設定はJSON Schemaで検証されます。保存済み設定に新しいキーが無い場合は既定値で補われるため、アップデート時の再保存は不要です。リンク展開自体はステートレスですが、「後で通知」のリマインダーだけは DB (`x_embed_reminders` テーブル) を使用します。

## 対象外 (後続スライス)

- S5 (#1188): Instagram / Amazon / Twitch は評価の結果見送り (Pixiv は S5b で実装済み)
- パーク (#1189): 「あとで通知」は S7 #1205、ツイート保存／あとで見るはポータル連携 (ivrm-web Epic #3228 の S3) で実装済み
