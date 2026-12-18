# 音楽再生 (Music Plugin) Runbook

Issue: Epic #1166 / S1 #1168 / S2 #1169 / 設計 S0 #1167

## 構成

- Bot: Plugin `music`
  - 再生: `/music play` / `/music queue` / `/music leave`
  - 制御 (S2): `/music skip` / `pause` / `resume` / `stop`（キュー保持）/ `nowplaying` /
    `loop <off|track|queue>` / `shuffle` / `volume <0-100>` / `seek <mm:ss>` /
    `remove <番号>` / `clear`
  - nowplaying と再生開始時のメッセージにはボタンパネルが付く
    （一時停止/再開・スキップ・停止・ループ切替・音量±10）。
    パネルは曲が変わるたびに自動で最新化され、古いパネルのボタンは無効化される
- 制御の権限: 再生中の VC の参加者のみ操作できる。Guild 設定 `djRoleIds` を
  設定した場合は、DJ ロール保持者か対象曲のリクエスト者本人だけが制御できる
  （コマンドとボタンで同一ルール）
- 再生基盤: Lavalink v4.3.0 サイドカー（compose profile `music`、ホストへポート公開なし）
- YouTube: youtube-source プラグイン 1.18.2（組み込み YouTube ソースは無効）
- SoundCloud: Lavalink 組み込み
- Spotify: S1 では対象外（S3 #1170 で LavaSrc により対応予定）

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
- VC Recap とは Guild 単位で双方向排他。同時利用はできない（後から来た方を断る）。
- YouTube 側のブロックで再生が壊れた場合は、まず youtube-source プラグインの
  版上げを検討する（`deploy/docker/lavalink/application.yml` の dependency と
  Lavalink 本体の版は S0 の方針どおりピン留めしている）。
- Lavalink のみを止める場合は `--profile music stop lavalink`。再生中の
  セッションは切断され、Bot 側セッションも終端イベントで破棄される。
