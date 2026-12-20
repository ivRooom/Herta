# 音楽再生 (Music Plugin) Runbook

Issue: Epic #1166 / S1 #1168 / S2 #1169 / S3a #1170 / cipher 対策 #1194 / 設計 S0 #1167

## 構成

- Bot: Plugin `music`
  - 再生: `/music play` / `/music queue` / `/music leave`
  - 制御 (S2): `/music skip` / `pause` / `resume` / `stop`（キュー保持）/ `nowplaying` /
    `loop <off|track|queue>` / `shuffle` / `volume <0-100>` / `seek <mm:ss>` /
    `remove <番号>` / `clear`
  - プレイリスト・履歴 (S3a): `/music playlist <action> [name]` / `/music recent`
  - nowplaying と再生開始時のメッセージにはボタンパネルが付く
    （一時停止/再開・スキップ・停止・ループ切替・音量±10）。
    パネルは曲が変わるたびに自動で最新化され、古いパネルのボタンは無効化される
- 制御の権限: 再生中の VC の参加者のみ操作できる。Guild 設定 `djRoleIds` を
  設定した場合は、DJ ロール保持者か対象曲のリクエスト者本人だけが制御できる
  （コマンドとボタンで同一ルール）
- 再生基盤: Lavalink v4.3.0 サイドカー（compose profile `music`、ホストへポート公開なし）
- YouTube: youtube-source プラグイン（組み込み YouTube ソースは無効）
  - バージョンはリリース版ではなく snapshot ビルド
    `2be8e542d3f6f178e048dca565892684c2e40177` にピン留めする。リリース版
    1.18.2 の TV クライアントは YouTube の User-Agent 拒否で再生できず
    （upstream issue #226）、修正（TV UA / 長さ回復 / cipher）が未リリースの
    ため。リリース版へ切り替える場合は TV の修正を含む版以降にすること
  - クライアントは `clients` で明示する（MUSIC / ANDROID_VR / WEB /
    WEBEMBEDDED / TV）。OAuth トークンを使うのは TV のみで、プラグイン
    既定のクライアント集合には TV が含まれないため、TV の明示が必須
  - データセンター IP では未認証リクエストが `LOGIN_REQUIRED`（bot 判定）で
    弾かれるため、OAuth を有効化し TV クライアントで再生する（poToken は併用しない）
  - 署名 cipher の解読は yt-cipher サイドカー（`remoteCipher`、#1194）へ委譲する。
    ローカル抽出は YouTube のプレイヤースクリプト更新で壊れる（2026-12-19 実測:
    player `32ecd6ef` で `Must find sig function from script` となり TV の
    ログイン通過後も全曲再生失敗）ため使わない
- cipher サイドカー: yt-cipher（`ghcr.io/kikkia/yt-cipher:master`、compose
  profile `music`、ホストへポート公開なし。到達範囲は compose ネットワーク
  内に限られるが、ネットワーク内の他サービスからも到達しうるため、防御は
  ネットワーク境界ではなく `API_TOKEN` の認証が担う）。
  cipher の鮮度が要る性質上、upstream 公式 compose と同じく `:master` を使う。
  認証は `API_TOKEN`（env `YT_CIPHER_PASSWORD`、Lavalink 側の
  `remoteCipher.password` と同値）。プレイヤー変種は `OVERRIDE_PLAYER_VARIANT=IAS`
  を固定する（upstream 推奨）
- SoundCloud: Lavalink 組み込み
- Spotify: S3b #1170 で LavaSrc により対応予定（S3a では未対応）

## プレイリスト・再生履歴 (S3a)

- `/music playlist` はサブコマンド1つ＋ `action` 選択肢で実装している
  （Herta のコマンド基盤はサブコマンドグループに対応していないため、
  `/music playlist save` のような2段構成にはしていない）。
  - `save <名前>`: 再生中の曲＋キューを名前付きで保存する。名前は100文字まで。
    同名の上書きはできず、既にある場合はエラーになる（削除してから保存し直す）
  - `load <名前>`: 保存した曲をキューへ投入する。再生中は制御系と同じ権限
    （同一VC・DJロール設定）に従い、セッションが無い場合は `play` と同じ前提で開始する
  - `list`: 自分のプレイリスト一覧（自分だけに見える）
  - `show <名前>`: 中身の表示
  - `delete <名前>`: 削除。保存・削除・表示・呼び出しはいずれも**自分の
    プレイリストだけ**が対象（名前は Guild 内で所有者ごとに一意）
  - 上限: 1人あたり20件まで、1プレイリストあたり200件まで
- `/music recent`: 最近再生した曲を新しい順に20件表示する
- 保存先は専用テーブル（migration `20261218233000_add_music_playlists_and_play_history`、
  本番適用は個別承認ゲート）:
  - `music_playlists`: guild_id / owner_id / name / tracks (JSON: encoded・title・
    author・durationMs・uri の配列) / created_at / updated_at。
    (guild_id, owner_id, name) に一意制約
  - `music_play_history`: guild_id / title / author / duration_ms / uri / encoded /
    requester_id / played_at。再生開始のたびに1件記録し、Guild 単位で直近200件を
    保持して古いものから削除する。記録に失敗しても再生は止めない (fail-soft)

## 有効化手順（本番反映は個別承認ゲート）

1. 本番 env に `LAVALINK_PASSWORD` と `YT_CIPHER_PASSWORD` を設定する（値は repo・Issue に書かない）。
2. Lavalink を profile 付きで起動する（yt-cipher は `depends_on` で一緒に起動する）:
   `docker compose -f docker-compose.external.yml --env-file .env.production --profile music up -d lavalink`
3. bot を再作成し、`LAVALINK_HOST=lavalink` / `LAVALINK_PORT=2333` / `LAVALINK_PASSWORD` が
   bot の env に入っていることを確認する（compose の bot 定義に配線済み）。
4. Studio で対象 Guild の Music プラグインを有効化する（`enabled` は既定 false）。
5. YouTube を使う場合は、下記「YouTube OAuth 初回認証」を済ませる。
6. canary: VC で `/music play` の検索再生・キュー追加・leave・無人時自動退出を確認する。

## YouTube OAuth 初回認証（本番作業は個別承認ゲート）

前提: 認証に使う Google アカウントは**専用アカウント（burner）を用意し、
本人のメインアカウントでは認証しない**。youtube-source 公式 README の警告どおり、
OAuth の利用は最悪の場合アカウント停止につながり得るほか、高頻度利用では
レート制限を受けることがある。

加えて、OAuth が実際に使われるのは `plugins.youtube.clients` に `TV` が
含まれている場合のみ（プラグイン既定のクライアント集合に TV は含まれない
ため、`deploy/docker/lavalink/application.yml` で明示している）。また TV
クライアントはリリース版 1.18.2 では YouTube の UA 拒否で壊れているため、
プラグインは修正を含む snapshot ビルドにピン留めしている（同ファイル）。

refresh token の正規の保管場所は本番 `.env.production` の
`YOUTUBE_OAUTH_REFRESH_TOKEN`（repo には平文を置かない。compose 経由で
Lavalink の `plugins.youtube.oauth.refreshToken` に注入される）。

1. `.env.production` の `YOUTUBE_OAUTH_REFRESH_TOKEN` を空にしたまま、
   Lavalink を profile 付きで起動（または再作成）する。
2. 起動ログ（`docker compose ... logs lavalink`）に次の形式でデバイスコードと
   認証 URL が出力される:
   `OAUTH INTEGRATION: To give youtube-source access to your account, go to https://www.google.com/device and enter code XXXX-XXXX`
3. **コードには有効期限がある**。期限切れになると
   `OAUTH INTEGRATION: The device token has expired. OAuth integration has been canceled.`
   と出て認証はキャンセルされ、Lavalink を再起動して新しいコードを取り直す
   必要がある。ログが出たら間を置かず、専用アカウントで
   https://www.google.com/device を開き、コードを入力して承認する
   （この承認操作はアカウント所有者本人が行う）。
4. 承認が成功すると起動ログに refresh token が出力される:
   `OAUTH INTEGRATION: Token retrieved successfully. Store your refresh token as this can be reused. (<refresh token>)`
5. その token を `.env.production` の `YOUTUBE_OAUTH_REFRESH_TOKEN` に設定し、
   Lavalink を再作成する。次回からはデバイスコード認証なしで起動し、
   ログに `YouTube access token refreshed successfully` が出る。
6. refresh token はパスワードと同等の秘密情報として扱い、repo・Issue・
   チャットに値を書かない。失効した場合は手順1からやり直す。

## 運用メモ

- セッションは Bot プロセス内メモリのみ。**Bot 再起動で再生は復元されない**
  （Lavalink 側プレイヤーも破棄される）。再起動後は `/music play` からやり直す。
  プレイリストと再生履歴は DB 保存のため再起動を跨いで残る。
- VC Recap とは Guild 単位で双方向排他。同時利用はできない（後から来た方を断る）。
- YouTube 側のブロックで再生が壊れた場合は、まず youtube-source プラグインの
  版上げを検討する（`deploy/docker/lavalink/application.yml` の dependency と
  Lavalink 本体の版は S0 の方針どおりピン留めしている）。
- Lavalink のみを止める場合は `--profile music stop lavalink`。再生中の
  セッションは切断され、Bot 側セッションも終端イベントで破棄される。
