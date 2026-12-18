# 音楽再生 (Music Plugin) Runbook

Issue: Epic #1166 / S1 #1168 / S2 #1169 / S3a #1170 / 設計 S0 #1167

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
- YouTube: youtube-source プラグイン 1.18.2（組み込み YouTube ソースは無効）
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

1. 本番 env に `LAVALINK_PASSWORD` を設定する（値は repo・Issue に書かない）。
2. Lavalink を profile 付きで起動する:
   `docker compose -f docker-compose.external.yml --env-file .env.production --profile music up -d lavalink`
3. bot を再作成し、`LAVALINK_HOST=lavalink` / `LAVALINK_PORT=2333` / `LAVALINK_PASSWORD` が
   bot の env に入っていることを確認する（compose の bot 定義に配線済み）。
4. Studio で対象 Guild の Music プラグインを有効化する（`enabled` は既定 false）。
5. canary: VC で `/music play` の検索再生・キュー追加・leave・無人時自動退出を確認する。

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
