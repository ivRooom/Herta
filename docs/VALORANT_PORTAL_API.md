# VALORANT ポータル API (Herta 側サービス API)

ivrm-web のメンバー API から VALORANT ランダムピックのセッションを
閲覧・操作するための、Bot プロセス内の内部 API リスナー
(S6、Herta #1050 / ivrm-web #2013)。セッションの正本は Herta DB の
ままで、ポータルは複製を持たない。

本書は S6-H1 (API 基盤 + 読み取り系)、S6-H2 (操作系 + 操作主体の
記録)、S6-W-H (人狼の Web 操作、Herta #1078) の仕様である。人狼は
専用ルート群と一覧の分離フィールドでのみ扱い、通常セッションの
一覧・詳細・履歴・統計からは引き続き除外する。S9-2 (Herta #1122)
で VC スナップショット (`/voice-members`) を追加し、S9-3
(Herta #1127) で縛りガチャ結果の投稿 (`/troll/post-result`) を
追加し、S9-4 (Herta #1131) で結果カード画像の添付を追加した。

## 起動と有効化

- リスナーは Bot プロセス内で起動する (`apps/bot/src/main.ts`)。
  起動失敗は fail-soft で、Bot 本体 (Discord 接続・プラグイン
  dispatch) は継続する。
- フラグ `VALORANT_PORTAL_API_ENABLED` が `true` のときだけ起動し、
  **既定は OFF (OFF のときはリスナー自体を生成しない)**。
- 起動には次の env がすべて揃う必要がある。不足する場合は起動せず
  警告ログだけを残す。秘密の実値はリポジトリ・Issue・PR に書かない。

| env                           | 役割                                                         |
| ----------------------------- | ------------------------------------------------------------ |
| `VALORANT_PORTAL_API_ENABLED` | 有効化フラグ (既定 OFF)                                      |
| `HERTA_PORTAL_API_SECRET`     | S6 専用 HMAC 秘密。S1 の `HERTA_TROLL_BOT_SECRET` とは分ける |
| `IVRM_INTEGRATION_GUILD_ID`   | 対象 Guild (単一前提。既存の ivrm 連携プラグインと同じ env)  |
| `VALORANT_PORTAL_API_HOST`    | 待受ホスト (既定 `127.0.0.1`)                                |
| `VALORANT_PORTAL_API_PORT`    | 待受ポート (既定 `3100`)                                     |

公開経路 (プロキシ/トンネル) の追加は有効化ゲート側の作業であり、
この PR には含めない。HMAC 認証が前提で、認証なしのリクエストは
到達しても全て拒否される。

## 認証 (S1 と同じ HMAC 方式)

全リクエストに次のヘッダが必須。

| ヘッダ             | 内容                    |
| ------------------ | ----------------------- |
| `X-IVRM-Timestamp` | Unix ミリ秒             |
| `X-IVRM-Event-Id`  | リクエストごとの一意 ID |
| `X-IVRM-Signature` | HMAC-SHA256 (hex)       |

署名対象は `${timestamp}.${eventId}.${method}.${pathname}.${body}`
で、時計ずれは ±5 分まで、body 上限は 8KB (S1 と同水準)。
署名なし・改竄・期限切れ・別秘密はすべて一律 `401
{ status: "error", error: "unauthorized" }` で拒否し、理由は
区別しない。エラー応答には内部情報 (例外内容等) を含めない。

読み取りも POST で統一している。署名対象に method / pathname /
body を含める S1 の検証形式をそのまま再利用でき、actor を body で
渡す読み取り (履歴など) と形式が揃うためである。

## actor と認可

- リクエスト body の `actorDiscordUserId` は、署名済み body の一部
  としてのみ信頼する (actor の確定は ivrm-web 側がメンバー
  セッションから行う)。
- Herta 側は actor の Guild メンバーを取得し、`isAdmin`
  (Administrator || ManageGuild) を自前で算出する。呼び出し側から
  `isAdmin` を申告させる経路は無い。
- actor が Guild メンバーでない場合は `403 actor_not_in_guild` で
  即時拒否する。
- Guild はリクエストで受けない (単一 Guild 前提で Herta 側設定に
  固定)。セッションの Guild 照合はクエリ条件に含める。

## エンドポイント (S6-H1: 読み取り系)

prefix は `/portal/valorant`。成功は `{ status: "ok", ... }`、
エラーは HTTP ステータス + `{ status: "error", error: <code> }`。

| エンドポイント                        | 内容                                                                                                            |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `POST /portal/valorant/channels`      | 投稿先テキストチャンネル (Bot が投稿可能なもの) と VC の候補一覧                                                |
| `POST /portal/valorant/sessions/list` | 募集中セッション (Guild 全体に公開) + actor が関係するセッション (重複なし)                                     |
| `POST /portal/valorant/sessions/get`  | セッション詳細。body: `sessionId`                                                                               |
| `POST /portal/valorant/stats`         | 全体統計 (集計済み JSON)                                                                                        |
| `POST /portal/valorant/history`       | actor 本人の履歴 (participants に actor を含む完了セッション、新しい順)。body: `limit` (任意、既定 20、上限 50) |

## エンドポイント (S6-H2: 操作系)

すべて POST で、認証・actor・`isAdmin` 算出は読み取り系と同じ。
認可の最終判定は既存 repository (行ロック + 状態再検査 + 抽選・取消・
参加者管理は作成者 or `isAdmin`) が行い、repository の戻り値
(`missing / closed / forbidden / full / not_joined / empty /
insufficient` 等) をそのままエラーコードへ写像する。

| エンドポイント                             | 内容                                                                                                                                                                                                                                                                           |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /portal/valorant/sessions/create`    | 作成。body: `channelId`、`mapId` (任意)、`mode` (RANDOM/TACTICAL、任意)、`voiceChannelId` (任意)、`vcAutoJoin`、`trollOff` (作成者の縛りオフ初期値)、`idempotencyKey` (必須)。Bot が募集 Embed を投稿し `messageId` を保存してから応答する。投稿失敗時はセッション行を作らない |
| `POST /portal/valorant/sessions/join`      | 本人の参加。body: `sessionId`                                                                                                                                                                                                                                                  |
| `POST /portal/valorant/sessions/leave`     | 本人の参加取消。body: `sessionId`                                                                                                                                                                                                                                              |
| `POST /portal/valorant/sessions/troll-off` | 本人の縛りオフ切替。body: `sessionId`                                                                                                                                                                                                                                          |
| `POST /portal/valorant/sessions/manage`    | 参加者の個別追加・削除 (作成者/管理者のみ)。body: `sessionId`、`action` (`add`/`remove`)、`targetUserId`。**VC 在室者の一括追加は初版対象外**                                                                                                                                  |
| `POST /portal/valorant/sessions/draw`      | 抽選。候補プール解決 + pick + S2 縛り合流 + 結果保存 + Discord への結果投稿まで Bot 内で完結する。結果投稿の失敗は操作の成否にしない (fail-soft)                                                                                                                               |
| `POST /portal/valorant/sessions/reroll`    | 再抽選 (新行 + 結果投稿)。body: `sessionId`、`idempotencyKey` (必須)。応答に `newSessionId` と `previousSessionId` を含める                                                                                                                                                    |
| `POST /portal/valorant/sessions/cancel`    | 募集取消 + Embed を取消表示へ再描画。body: `sessionId`                                                                                                                                                                                                                         |

- join / leave / manage / troll-off / cancel の成功後は既存
  `syncValorantRecruitmentFromClient` で募集 Embed を再描画する
  (失敗は fail-soft、DB が正本)。
- create / reroll は冪等キー必須。再送時は新しいセッションを作らず、
  キーに紐づく既存セッションを `idempotentReplay: true` で応答する。

### 操作主体の記録 (actions テーブル)

- migration `20261128173000_valorant_pick_session_actions` で
  `valorant_pick_session_actions` を追加した。列は
  `session_id / actor_user_id / source (discord|portal) / action /
idempotency_key (unique, nullable) / created_at`。
- 初版の必須記録は **ポータル起源の全操作** (create / join / leave /
  troll_off / manage_add / manage_remove / draw / reroll / cancel) と
  セッション作成時の source。Discord 起源の全量記録は必須としない。
- create / reroll の冪等キーはこのテーブルに相乗りさせる。
- actor ID はセッション本体と同じ 90 日匿名化の対象
  (`packages/db/src/valorant-retention.ts` が `actor_user_id` を
  `redacted` へ置換する)。

- 人狼 (WEREWOLF) セッションは通常セッションの一覧・履歴・統計
  から除外し、詳細 (sessions/get) と troll-off / draw / reroll は
  存在自体を伏せて 404 を返す。人狼部屋へのアクセスは S6-W-H の
  専用ルート群と一覧の分離フィールド (`werewolfSessions`) のみ。
  募集フェーズの join / leave / manage / cancel だけは人狼部屋にも
  開く (下記 S6-W-H 節)。
- セッション DTO の `permissions` (`canDraw` 等) は **表示専用の
  権限ヒント** である。最終判定は mutation 側 (S6-H2 以降は
  repository) が行い、ヒントを根拠に操作を許可してはならない。
- 表示名は Guild メンバー情報 (Discord 側) を正とし、Herta 側で
  解決して返す。

## エンドポイント (S6-W-H: 人狼)

可否の正本は Guild 設定 `trollWerewolfEnabled` で、新規の env /
SSM フラグは作らない。OFF の間は全ての人狼ルートが fail-closed
(`403 werewolf_disabled`) に倒れ、`sessions/list` は
`werewolfEnabled: false` + `werewolfSessions: []` を返すため、
ポータルは現行の案内表示のままになる (フラグ OFF でマージ可能)。

| エンドポイント                                    | 内容                                                                                                                                                                                           |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /portal/valorant/werewolf/get`              | 部屋の本人用 view。body: `sessionId`。投票期限を過ぎていれば遅延締切 (lazy close) を先に行う                                                                                                   |
| `POST /portal/valorant/werewolf/secret`           | 秘密の縛りの取得。body: `sessionId`。repository が「actor 本人が人狼」を検証したときだけ縛り文を返す。人狼の閲覧は秘密行へ記録される                                                           |
| `POST /portal/valorant/werewolf/start`            | ゲーム開始 (人狼決定 + 秘密抽選)。秘密抽選が失敗したら `assignmentFailed: true` + `assignmentCode` を返し、同じ人狼・同じ冪等キーで開始を再試行できる                                          |
| `POST /portal/valorant/werewolf/vote-open`        | 投票開始 (作成者/管理者)。body: `sessionId`                                                                                                                                                    |
| `POST /portal/valorant/werewolf/vote`             | 投票。body: `sessionId`、`targetUserId`。全員投票が揃ったらこのリクエスト内で締切 + 罰ゲーム確定まで進める。期限切れだった場合は締切だけを行い `expired: true` を返す (その投票は反映されない) |
| `POST /portal/valorant/werewolf/close`            | 手動締切 (作成者/管理者)。body: `sessionId`                                                                                                                                                    |
| `POST /portal/valorant/werewolf/abort`            | 中止 (作成者/管理者)。秘密は公開されない。body: `sessionId`                                                                                                                                    |
| `POST /portal/valorant/werewolf/punishment-retry` | 罰ゲーム抽選のリトライ。body: `sessionId`                                                                                                                                                      |

- 作成は既存の `sessions/create` に `mode: "WEREWOLF"` を渡す
  (専用作成ルートは作らない)。人狼部屋にマップは無いため
  `mapId` を付けると `400`。OFF の間は `403 werewolf_disabled`。
  作成される行は `rulesVersion: "werewolf-v1"` で、縛りオフの
  種は入れない。
- `sessions/list` の応答に `werewolfEnabled` (真偽値、常時含む) と
  `werewolfSessions` (本人用 view の配列) を追加した。人狼部屋は
  `openSessions` / `actorSessions` には混ぜない。履歴・統計にも
  人狼は含めない (結果は部屋 view で見る)。
- 成功応答は `{ status: "ok", werewolfEnabled: true, view }`
  (secret は `{ status: "ok", werewolfEnabled: true, secret }`)。
  view は S4 の本人用 DTO (`WerewolfPersonalView`) で、**秘密の
  縛り文は view に含めない**。人狼本人かどうか (`viewer.isWerewolf`)
  のような真偽値だけが入る。縛り文を返すのは secret ルートだけ。
- 秘密の縛りと人狼 ID を pick session の `result` JSON へ書く
  ことは S4 以来の不変条件として維持する (人狼の結果は game 行の
  公開列にのみある)。
- 状態変更後の Discord Embed 同期は、人狼専用の状態連動 sync
  (`syncValorantWerewolfFromClient`、port の `syncWerewolf`) を
  使う。通常セッション用の sync (殻ビルダー) を開始済みの人狼部屋
  へ適用すると phase・投票進捗・ボタンが消えて表示が壊れるため、
  人狼の開始以降は通常 sync を使わない。募集フェーズの
  join / leave / manage / cancel も人狼部屋では `syncWerewolf`
  へ寄せる。
- 遅延締切 (lazy close): scheduler は入れず、`werewolf/get` と
  `werewolf/vote` の入口で投票期限切れを検知したら Discord の
  ボタン経路と同じ締切処理 (期限切れ締切 + 罰ゲーム確定) を
  先に進める。
- 操作主体の記録には `werewolf_start` / `werewolf_vote_open` /
  `werewolf_vote` / `werewolf_close` / `werewolf_abort` /
  `werewolf_punishment_retry` を追加した (actions テーブルの
  `action` 列は値の CHECK を持たないため migration 不要)。
  get / secret は記録しない (秘密の閲覧は秘密行自体に記録される)。

## エンドポイント (S9-2: VC スナップショット)

ポータルの単独ガチャが「いま VC にいる人」を参加者として取り込む
ための読み取り (ivrm-web #2452)。認証・actor の扱いは読み取り系と
同じで、新規の env / フラグは作らない。

| エンドポイント                        | 内容                                                                                                                   |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `POST /portal/valorant/voice-members` | 対象 Guild の VC スナップショット。在室者 (Bot を除く) がいるボイス/ステージチャンネルごとに、在室メンバーの一覧を返す |

- 成功応答は `{ status: "ok", voiceChannels: [{ id, name, members:
[{ userId, displayName }] }] }`。チャンネルは表示順 (position →
  名前)、メンバーは Discord ID 順。在室者がいないチャンネルは
  含めず、誰もいなければ `voiceChannels: []` を返す。
- 取得は Bot の Discord client から行う。S3 の
  `currentValorantVoiceMembers` は Discord interaction 前提のため
  流用しない。取得に失敗した場合は部分データを返さず
  `503 { status: "error", error: "unavailable" }` に倒す
  (fail-closed)。
- 応答はサーバー間専用で Discord ID を含む。ブラウザへは ivrm-web
  の BFF がメンバー参加者/表示名ゲストへ変換し、Discord ID は
  出さない (変換と UI は ivrm-web 側の後続スライス)。

## エンドポイント (S9-3: 縛りガチャ結果の投稿)

スタンドアロン縛りガチャの記録済み結果を、指定チャンネルへ
Embed で投稿する (ivrm-web #2453)。抽選の実行・記録・本人の
抽選かどうかの検証は ivrm-web 側の責務で、Herta 側は Embed の
組み立てと投稿だけを行う。新規の env / フラグ / DB 変更はない。

| エンドポイント                            | 内容                                                                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `POST /portal/valorant/troll/post-result` | 結果 Embed の投稿。body: `channelId`、`idempotencyKey` (必須、8〜128 字)、`assignments` (下記、1〜5 件) |

- `assignments` は ivrm-web の抽選結果 DTO と同形で、参加者ごとに
  `{ participantName, troll }` を持つ。`troll` は
  `{ text, rarity, category }` (rarity は `normal` / `rare` /
  `super_rare` / `ultra_rare`、category は `troll` / `punishment` /
  `settings` / `custom`) で、縛りオフの参加者は `troll: null`。
  参加者名・トロール文は空でなく最大 100 字まで。
- Embed は参加者ごとに 1 フィールド (名前 = 参加者名、値 =
  レアリティ + カテゴリ + トロール文。縛りオフはその旨のみ) で、
  色は結果内の最高レアリティに合わせる (全員が縛りオフの場合は
  VALORANT レッド)。送信は `allowedMentions: { parse: [] }` 固定
  で、メンションは飛ばさない (名前表示のみ)。
- 投稿先の選択肢は既存の `/channels` が返す「Bot が投稿可能な
  テキストチャンネル」で足りるため、一覧ルートは新設しない。
  投稿時は対象チャンネルを再検証し、Guild 外・テキストでない
  場合は `404 channel_not_found`、Bot が閲覧・投稿・埋め込み
  できない場合は `403 channel_not_postable` で fail-closed に
  倒す。送信そのものの失敗は `503 unavailable` で、冪等キーへは
  記録しない (同じキーで再試行できる)。
- 二重投稿防止は冪等キーのみ。Bot プロセスのメモリに actor 単位
  で名前空間化して短期保持 (TTL 10 分) し、再送には投稿せず
  `{ status: "ok", channelId, messageId, alreadyPosted: true }`
  を返す。永続化はしない (Bot 再起動で保持は消える)。
- 成功応答は `{ status: "ok", channelId, messageId }`。
  投稿は利用者のボタン操作起点のみで、自動投稿の経路はない。
- S9-4 (Herta #1131): Bot にファイル添付 (AttachFiles) の権限が
  ある場合、縛り専用の生成 PNG カード (`valorant-troll-result.png`、
  レアリティ色 + カテゴリ + 縛り文、参加者 1〜5 人) を生成して
  Embed へ添付する (`attachment://` 参照)。リクエストの形は
  S9-3 から不変。AttachFiles 権限がない場合とカード生成に失敗
  した場合は Embed のみで投稿を成功させる (fail-soft で、投稿
  可否の判定には影響しない)。

## エンドポイント (S5b-1: 新春ストーリーまとめ投稿)

新春ストーリー 2027 のまとめ画像を、ivrm-web の Admin 投稿操作を
起点に固定チャンネルへ投稿する (ivrm-web #2627)。同じリスナーへ
相乗りするが、prefix・秘密・フラグは S6 と分離する。投稿文と
画像は ivrm-web 側で生成・確定し、Herta 側は検証と投稿だけを
行う (Admin プレビューとの同一性は sha256 照合で担保する)。

| env                              | 役割                                                                  |
| -------------------------------- | --------------------------------------------------------------------- |
| `NEW_YEAR_SUMMARY_POST_ENABLED`  | 有効化フラグ (既定 OFF)                                               |
| `NEW_YEAR_SUMMARY_TEST_ENABLED`  | テスト送信ルートの有効化フラグ (既定 OFF、本番フラグとは独立)         |
| `NEW_YEAR_ANNOUNCE_POST_ENABLED` | 開幕告知ルートの有効化フラグ (既定 OFF、1/9 まとめ投稿フラグとは独立) |
| `HERTA_NEW_YEAR_POST_SECRET`     | 用途専用の HMAC 秘密。S6 の `HERTA_PORTAL_API_SECRET` とは分ける      |
| `IVRM_INTEGRATION_GUILD_ID`      | 対象 Guild (S6 と同じ env)                                            |

- フラグ OFF または秘密未設定のときはルート自体を配線せず、
  `/portal/new-year` 配下は一律 404 (fail-closed)。署名は S6 と
  同じ HMAC 方式だが検証は専用秘密で行い、S6 の秘密では通らない。
- body 上限は当該ルートのみ 8MB (S6 の 8KB は変更しない)。
  nginx 側も `location ^~ /portal/new-year/` で
  `client_max_body_size 9m` を設定する。

| エンドポイント                            | 内容                                                                                                                                                      |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /portal/new-year/summary/post`      | まとめ投稿。body: `actorDiscordUserId`、`channelId`、`year`、`idempotencyKey`、`content`、`images` (下記)                                                 |
| `POST /portal/new-year/summary/test-post` | テスト送信 (S5c、ivrm-web #2799)。サンプルデータの画像をテスト専用チャンネルへ投稿するリハーサル用                                                        |
| `POST /portal/new-year/announce`          | 開幕告知 (S10、Herta #1326)。平文のみ (画像なし) を本番チャンネルへ投稿する。body: `actorDiscordUserId`、`channelId`、`year`、`idempotencyKey`、`content` |

テスト送信ルートは検証がテスト分岐になる以外は本番ルートと
同じ契約で、署名・秘密・画像検証は共用する:

- テストフラグ (`NEW_YEAR_SUMMARY_TEST_ENABLED`) が OFF の間は
  ルート自体が 404。本番フラグだけ ON の構成では開かない
  (逆に、本番フラグ OFF でもテストフラグだけで開ける)。
- `channelId` はテスト専用チャンネルの固定値
  `1520646806961258636` と一致しなければ `400 invalid_request`。
  本番チャンネル宛のテスト送信は受け付けない。
- `idempotencyKey` は別名前空間
  `new-year-summary-test:{year}:{sha256}` の形が必須で、本番
  名前空間のキーとは相互に流用できない (alreadyPosted の保持も
  キー全体で名前空間化されるため、本番の再送判定へ影響しない)。

- `channelId` は固定値 `1042846508309020782` と一致しなければ
  `400 invalid_request` (任意チャンネルへは送れない)。
- `content` は投稿文 (ヘルタの一言 + ボード URL を ivrm-web 側で
  組み立て済み) で、空でなく最大 2,000 字。送信は
  `allowedMentions: { parse: [] }` 固定でメンションは飛ばさない。
- `images` は 1〜10 件で、構成は `cover` (先頭・1 枚) → `board`
  (ページ 1..n 昇順) → `picks` (末尾・1 枚) の順序が必須。
  各要素は `{ kind, page, filename, pngBase64, sha256 }` で、
  PNG であることと sha256 が実バイト列と一致することを検証し、
  不一致は `400 image_checksum_mismatch` で拒否する。
- `idempotencyKey` は `new-year-summary:{year}:{sha256}` の形が
  必須で、末尾の sha256 は画像 sha256 を順序どおり連結したものの
  sha256 と一致しなければならない (内容が変われば別キー = 別
  投稿として扱える)。
- 投稿時は対象チャンネルを再検証し、Guild 外・テキストでない
  場合は `404 channel_not_found`、Bot が閲覧・投稿・埋め込み・
  **添付**できない場合は `403 channel_not_postable` で
  fail-closed に倒す (画像が本体のため、縛りガチャのような
  添付なしの fail-soft は採用しない)。送信そのものの失敗は
  `503 unavailable` で、冪等キーへは記録しない。
- 二重投稿防止は冪等キーのみ。Bot プロセスのメモリに actor 単位
  で名前空間化して保持 (TTL 7 日) し、再送には投稿せず
  `{ status: "ok", channelId, messageId, alreadyPosted: true }`
  を返す。永続化はしない (Bot 再起動で保持は消えるため、投稿後
  の再押下禁止は運用手順で担保する)。
- 成功応答は `{ status: "ok", channelId, messageId }`。
  投稿は Admin のボタン操作起点のみで、自動投稿の経路はない。

## 統計の定義とドリフト防止

- 集計の定義の正本は Studio の `apps/studio/src/lib/valorant-stats.ts`
  の `aggregateValorantStats`。Bot 側移植は
  `apps/bot/src/plugins/valorant-stats.ts`。
- 読み取り条件も Studio の stats route と揃える: COMPLETED かつ
  mode != WEREWOLF、新しい順、最大 5,000 件、保持期間 90 日
  (超過分は `truncated: true` で返す)。
- **統計定義を変更するときは、Studio と Bot の両方のテスト
  fixture を同時に変更すること。** Bot 側は
  `apps/bot/src/plugins/valorant-stats.test.ts` に Studio の
  `apps/studio/tests/valorant-stats.test.ts` の fixture を複製した
  契約テストを持ち、同一入力 → 同一出力を固定している。
- 試合結果の勝率集計 (`aggregateValorantMatchStats`) は S6 初版の
  対象外で、Bot 側へは移植していない。

## 実装ファイル

| ファイル                                             | 役割                                                      |
| ---------------------------------------------------- | --------------------------------------------------------- |
| `apps/bot/src/plugins/valorant-portal-api.ts`        | 設定・HMAC 検証・認可・読み取り/操作/人狼ハンドラ         |
| `apps/bot/src/plugins/valorant-portal-operations.ts` | 操作系の実体 (repository 委譲 + Discord 反映)             |
| `apps/bot/src/plugins/valorant-portal-werewolf.ts`   | 人狼操作系の実体 (S4 サービス委譲 + view 組立 + 遅延締切) |
| `apps/bot/src/plugins/valorant-portal-troll.ts`      | 縛りガチャ結果の投稿の実体 (Embed 組立 + 冪等キー保持)    |
| `apps/bot/src/plugins/valorant-troll-card.ts`        | 縛りガチャ結果カード画像の生成 (sharp + SVG、S9-4)        |
| `apps/bot/src/plugins/new-year-portal-api.ts`        | 新春まとめ投稿の設定・入力検証・ハンドラ (S5b-1)          |
| `apps/bot/src/plugins/new-year-summary-post.ts`      | 新春まとめ投稿の実体 (チャンネル検証 + 冪等キー保持)      |
| `apps/bot/src/plugins/valorant-portal-server.ts`     | node:http リスナー (fail-soft 起動)                       |
| `apps/bot/src/plugins/valorant-stats.ts`             | `aggregateValorantStats` の Bot 側移植                    |
| `apps/bot/src/bot.ts`                                | Guild メンバー/チャンネル/表示名の解決メソッド            |
| `apps/bot/src/main.ts`                               | フラグ ON 時のみリスナーを起動・停止                      |
