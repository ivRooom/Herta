# @herta/plugin-senryu-detection

川柳／俳句／短歌 検出プラグイン (Epic #1214、S1 = #1215、S2 = #1216、S3 = #1217、S5 = #1275、S7a = #1284)。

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
    を有効とし、ボタン経由と観測で二重に残さない (冪等化)。
  - messageDelete の観測対象は検出返信のみ。削除者は取れず actor は
    null、Bot オフライン中の削除や一括削除は拾えない (取りこぼしは
    「削除観測なし」として残る)。
  - あわせて `senryu_detection_reviews` (分類タグ、書き込みは S7b)、
    `senryu_season_words` (内蔵75語を初期投入)、`senryu_exclusion_words`、
    `senryu_rule_changes` のテーブルを用意する
    (migration `20261227030000_add_senryu_detection_events_and_rules`)。
  - **季語・除外語の実効データは当面、内蔵リストが正**。DB からの
    読み替えは S7a2、Admin 連携 API (読み取り投影と季語・除外語の
    書き込み) は S7b、ivrm-web Admin 画面は S7c (ivrm-web #3456)。
    **migration の本番適用は列車の前提ステップで別途承認が必要。**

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
