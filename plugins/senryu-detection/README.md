# @herta/plugin-senryu-detection

川柳／俳句／短歌 検出プラグイン (Epic #1214、S1 = #1215、S2 = #1216、S3 = #1217、S5 = #1275、S6 = #1282、S7a = #1284、S7b = #1285、S7a2 = #1286)。

Discord 非依存の純粋モジュールとして、メッセージ本文全体が五七五 (17 音) や
五七五七七 (31 音) にぴったり一致するかだけを判定する。
部分抜き出し・末尾切り捨てはしない。
仕様の正は設計書 `~/workspace/senryu-detection-2026-12-21/DESIGN.md` §3・§4。

## スライスの範囲

- S1: 検出コア (`src/detect.ts`)、モーラ数え (`src/mora.ts`)、
  読み取得層 (`src/tokenizer.ts`) とテストコーパス。
- S2: Discord プラグイン統合 (`src/plugin.ts` / `src/manifest.ts` /
  `src/config.ts`)。catalog・Bot Registry・Studio への登録込み。
  表示は Issue #1216 の受け入れ形として「川柳っぽいのを検出しました！」の
  固定文案＋区切り表示とし、俳句/川柳の推定振り分けは S3 で接続する。
  `detectTanka` の設定は用意するが実効化は S3 (S2 では五七五のみ検出)。
- S3: 短歌の実効化と推定表示 (Issue #1217)。
  - 31 音形 (短歌) はコアの既定パターンには含めず、プラグインが
    `config.detectTanka` の有効な Guild でのみ `TANKA_PATTERN` を
    `detectVerse` の patterns へ追加する。`detectTanka` の既定値は
    設計書 §5 どおり true (OFF の二重担保は `enabled` 側で維持)。
  - 季語判定は `src/season-words.ts` の `ListSeasonWordDetector` が担う。
    内蔵季語リスト (代表的な季語 75 語: 春17・夏15・秋17・冬15・新年11) と
    形態素の基本形 (kuromoji の basic_form) を照合し、一致すれば
    「俳句っぽい」、なければ「川柳っぽい」、31 音形は「短歌っぽい」と
    推定表示する。単独では一般語として頻出する語 (月・星・風・雨・夢・空
    など) は誤認防止のためリストに入れていない。
- S5: 検出返信へのフィードバックボタン (Issue #1275)。
  - 返信のボタン行に「いいね」「微妙」を追加 (削除ボタンは従来どおり
    投稿者本人かメッセージ管理権限者のみ)。誰でも押せて1人1票、
    別種別は変更、同じ種別の再押下は取り消し。票数はラベルに表示する
    (0票は数字なし、例: 「いいね（3）」)。
  - 永続化は `src/votes.ts` が担い、Prisma モデル
    `senryu_detections` / `senryu_detection_votes`
    (migration `20261226190000_add_senryu_detection_votes`) を使う。
    検出は返信成功後に fail-soft で記録し、投票は Bot 再起動を跨いで
    保持される。migration 未適用の環境では delegate が存在しないため
    投票だけが無効化され、検出・削除は従来どおり動く。
    **migration の本番適用は列車の前提ステップで別途承認が必要。**
- S7a: 検出ライフサイクルのイベント記録と、ルール系テーブルの基盤
  (Issue #1284、設計の正は S7 = #1283)。
  - 削除 (ボタン経由／messageDelete 観測) と投票 (作成・変更・取り消し)
    を追記専用テーブル `senryu_detection_events` へ fail-soft で記録する
    (`src/events.ts`)。現在票の正は `senryu_detection_votes` のままで、
    events からは導出しない。削除イベントは同一検出につき最初の1件だけ
    を有効とし、ボタン経由と観測で二重に残さない (冪等化)。冪等化は
    `deletion_key` の一意制約で DB レベルで原子的に担保する。投票の
    変更・取り消しは変更前の票を条件に含めた条件付き更新でコミットし、
    イベントは集計より前に記録する。投票イベントの記録は投票の応答
    パスから分離し (fire-and-forget)、記録の完了を待たせない。
  - テーブル未作成の環境 (クライアント生成済み・migration 未適用)
    では、最初の記録失敗でサーキットブレーカーが作動して記録だけが
    無効化される (再有効化は Bot 再起動まで)。返信の送信から検出
    レコードの保存までの間に削除された返信は、削除の観測を保留して
    保存完了時にイベントとして残す。
  - messageDelete の観測対象は検出返信のみ。削除者は取れず actor は
    null、Bot オフライン中の削除や一括削除は拾えない (取りこぼしは
    「削除観測なし」として残る)。
  - あわせて `senryu_detection_reviews` (分類タグ、書き込みは S7b)、
    `senryu_season_words` (内蔵75語を初期投入)、`senryu_exclusion_words`、
    `senryu_rule_changes` のテーブルを用意する
    (migration `20261227030000_add_senryu_detection_events_and_rules`)。
- S7a2: 季語・除外語の DB 読み替え (Issue #1286、設計の正は S7 = #1283
  §5・§6)。
  - Bot (プラグイン) の季語判定と除外語適用の実効データを、コード内蔵
    リストから DB (`senryu_season_words` / `senryu_exclusion_words`) の
    読み込みへ切り替える (`src/rules.ts` の `SenryuRuleStore`)。
    季語・除外語は全 Guild 共通のグローバルリストのため、Bot プロセス
    全体で1つのルールスナップショットを共有する。検出のホットパスは
    DB を叩かずメモリ内スナップショットだけを見る。
  - 再読込は **TTL 5分**。onEnable 時の初回ロードと、TTL 満了時の
    次回アクセス (メッセージ処理・provideEvents) での再読込で回す。
    再読込はバックグラウンド非同期で、当該メッセージは旧スナップ
    ショットで処理する。Admin の変更は、TTL 満了後の次回リフレッ
    シュの成功後に Bot の検出へ反映される (リフレッシュを kick した
    当該メッセージは旧スナップショットで処理するため、アイドル期間
    が5分を超えた後の1通目も旧ルールで判定され得る)。再起動は不要。
    季語は `enabled:true` の行だけを読む。
  - フォールバック (fail-soft): delegate が無い環境 (migration 未適用
    など) や読み取り失敗時は、内蔵75語＋除外語なしで検出を続ける。
    失敗時は直前のスナップショットを保持し、再試行は次回 TTL 満了時
    まで行わない。読み込み中の並行実行は単一の in-flight Promise に
    集約する。内蔵リストはフォールバック兼・初期データの出所として
    残す。
  - 除外語は形態素の基本形で照合し、検出パイプラインの構造的除外
    (§3.5) の後段、パターン照合の前段に適用する (不成立理由は
    `excluded-word`)。構造的除外条件は引き続きコードが正で、Admin
    からは変更できない。
  - **migration の本番適用は列車の前提ステップで別途承認が必要。**
- S6: いいね集計ランキングのスナップショット生成と投影 (Issue #1282、
  設計の正は設計書 §11)。
  - `src/ranking.ts` が S5 の現在票を期間集計し、結果を
    `senryu_ranking_snapshots` (migration
    `20261228210000_add_senryu_ranking_snapshots`) へ凍結保存する。
    ランキングは総合 TOP5＋種別 (俳句っぽい／川柳っぽい／短歌っぽい)
    ごとの1位併記、足切りはいいね1以上、微妙数も併記し、順位は
    いいね降順→微妙の少ない順→検出の早い順 (同点は同順位で併記)。
    S7a の削除イベントがある検出は除外する。
  - 生成フロー: 定期 tick (onEnable で開始する setInterval、10分間隔)
    が月末最終日に draft を生成し、翌月1日 9:00 JST 以降に公開時点の
    票で再集計して published 化する。12月は yearly も同時に生成・
    確定する。生成・確定は (guild_id, period_type, period_start) の
    一意制約を正として冪等で、published は以後書き換えない。
    候補0件の期間も payload.hasCandidates=false のスナップショットを
    作り、月次ハイライト側が「候補なし」と「未確定」を区別できる。
    SDK の PluginContext.schedule は現行ホストが definePlugin の実行
    コンテキストへ配線していないため setInterval 方式を採る (詳細は
    ranking.ts 冒頭コメント)。
  - 投影は apps/api の `senryu-ranking` モジュールが担う
    (GET /api/v1/senryu-ranking/guilds/:guildId/snapshots/...)。
    published のみを、投影専用シークレット
    `HERTA_SENRYU_RANKING_SECRET` の HMAC 署名で返す (未設定時は
    503 fail-closed)。表示先は川柳単独ではなく月次ハイライト
    (ivrm-web Epic #2727) の1要素で、取り込み側は ivrm-web #3476。
    **migration の本番適用とシークレットの発行・env 反映は個別承認
    ゲート。**

## 形態素解析の選定 (kuromoji)

- 採用: npm `kuromoji` 0.1.2 (純 JavaScript、IPADIC 辞書同梱)。
  - 本体ライセンス: Apache-2.0 (`LICENSE-2.0.txt` がパッケージに同梱)。
  - 辞書は mecab-ipadic-2.7.0-20070801 由来で、著作権・ライセンス条件は
    パッケージ同梱の `NOTICE.md` に記載されている (別途 NOTICE の追加は不要)。
  - 本家は長期間更新が無いが、Node 向けに枯れて安定しており、辞書ロードが
    ファイル読み込みで完結する。
- 保守フォークの不採用理由:
  - `@aiktb/kuromoji`: ブラウザ専用目的のフォークで、README に長期保守しない旨が
    明記されている。辞書が非圧縮で配布サイズも大きい。
  - `@sglkc/kuromoji`: ブラウザ互換が主目的で、Node サーバー用途の利点が薄い。
  - 差し替えが必要になった場合は `MorphologicalAnalyzer` インターフェース越しに
    読み取得層だけを交換する。
- 実測 (2026-12-21、開発 VM・Node 24):
  - 辞書ロード (初回 tokenize): 素の Node 実行で約 1.1 秒、vitest 経由の初回で
    約 2.9 秒 → 遅延初期化を採用し、初期化完了までは無反応 (fail-soft)。
    プロセス内シングルトンで再利用する。
  - tokenize 自体は短文 100 件で約 11〜15 ミリ秒 (1 件あたり 0.2 ミリ秒未満)。

## 設計書からの実測による補正

- カタカナのみの形態素は、辞書に読みが無くても表層形そのものが読みになる
  (例: 「ガチャ」は IPADIC に読みが無い)。漢字・英字など読みが一意に決まらない
  表層形には適用せず、従来どおり読み不明として不成立にする。
- 設計書 §3.6 の短歌例は kuromoji 実測で 32 音 (「君の幸せを」の句が 8 音) だった
  ため、31 音を実測確認した文へ差し替えてテストに入れた。
- 「蛙」の第一読みは kuromoji では カワズ でなく カエル (どちらも 3 音で判定は不変)。
