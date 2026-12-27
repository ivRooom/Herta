# Herta Repository Agent Rules

このファイルが Herta の開発知識の正本。Claude Code 向けの `CLAUDE.md` はこのファイルへの参照のみで、二重管理しない。

## Source of Truth / 最初に読む

- Source of Truth はこの Repository の最新 `main`、Issue、PR、CI、`README.md`、`docs/`。過去のチャットや古いデプロイ状態で固定しない。
- 作業開始時は `README.md`（構成・クイックスタート・本番デプロイ概要）→ 対象領域の `docs/` → [`.agents/skills/README.md`](.agents/skills/README.md) の順に読む。共通の変更管理・Incident・MCP/Plugin 利用は [ivrm-platform Agent Skills](https://github.com/ivRooom/ivrm-platform/tree/main/.agents/skills) に従う。
- 構成の地図: `apps/api`（NestJS、ポート 3001）／`apps/bot`（discord.js Bot）／`apps/studio`（Next.js 管理ダッシュボード、ポート 3000）／`apps/worker`（BullMQ）／`packages/db`（Prisma スキーマ・クライアント `@herta/db`）／`packages/plugin-sdk` ほか共通 packages／`plugins/`（公式 Plugin 群）／`deploy/`（本番デプロイ設定）。
- 既存 README/Runbook と Skill が異なる場合は Repository 内の実装と安全な制約を優先し、矛盾は Issue へ記録する。

## 開発の進め方（ivRooom 共通）

- 流れは「Kanata → ヘルタが設計・Issue 化・スライス指示書 → Claude Code が実装 → Codex＋ヘルタがレビュー → CI → ゲート提示 → Kanata 承認 → マージ → デプロイ列車」の1本（2026-12-27 改訂）。実装の既定は Claude Code。Codex はヘルタの VM ではファイル読み書きツールが起動できないため、自律実装には使わず、証拠テキストを埋め込む方式のレビュー／判定専任とする。レビューは書いた側と別ベンダーを含めるのが原則。
- デプロイ列車は1日4便（00:30／08:30／12:00／18:00 JST、締切は30分前）。締切で対象 SHA・含む PR・migration 集合を凍結し、承認はその SHA に対してだけ行う。凍結区間（締切→第1波 dispatch 完了まで）は `main` へのマージを止める。マージした変更は「次の列車に乗る」と報告して止めるのが既定で、即時デプロイは緊急レーン（個別承認）だけ。

## よく使うコマンド

前提: Node.js >= 22、pnpm 9.15（`packageManager` 固定）。整形は repo ルートの `.prettierrc` が正本。

```bash
pnpm install
pnpm dev            # 全アプリ一括起動（個別は pnpm dev --filter @herta/bot 等）
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm format:check   # 整形チェック（CI の Format check と同じ）
pnpm db:generate    # Prisma クライアント生成
pnpm db:migrate     # 開発用マイグレーション
pnpm db:migrate:deploy  # 適用専用（本番・検証環境）
```

- 変更に応じて `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` を選び、実施済み／未実施を PR に記録する。CI・review・mergeability を確認してからマージ判断に進む。

## 規約

- Producer/Consumer の契約、Guild 境界、静的 Plugin Registry、Prisma migration の immutable history を尊重する。適用済み migration は改変しない（checksum 保護と P3009 復旧判断は Skill `herta-prisma-migration`、Plugin のライフサイクルは Skill `herta-plugin-lifecycle` を参照）。
- `@herta/db` の手書き行型は Prisma モデル名と衝突させない（2026-11-19 実測、PR #943）。`packages/db/src/index.ts` が `export type * from '@prisma/client'` を再エクスポートするため、同名にすると TS2308 で db ビルド全体が落ちる。行型には `Row` サフィックスを付ける（例: `DailySpecialDayRuleRow`）。
- Secrets／Token／private key／production connection string を commit、Issue、PR、ログへ記載しない。
- Security SAST の gitleaks は PR 範囲の全コミット履歴（main..HEAD）を走査する。一度コミットした検出文字列は後続コミットで除去しても落ち続けるので、秘密らしき文字列や合成 ID（Discord の client-id ルールに触れる値など）をテストに書くときは最初から検出されない値を選ぶ。

## 地雷（実測済み。日付は実測日）

### Deploy Production は migration を適用しない（2026-11-19、Run #608）

`deploy-production.yml` の migrator コンテナは `prisma migrate status` のゲート専用で、未適用 migration があると exit 1 になり、サービスが起動前に止まる（実際に約30分の停止が発生）。**migration を含むデプロイは、先に migrate deploy を別途適用してから dispatch する。** 手動適用は migrator と同一の env・マウント2件（postgresql-ca.crt、validate-external-database.mjs）・extra-hosts（ivrm-db-postgres.internal）・network（herta_default）を再現したワンオフコンテナで行う。デプロイのマニフェストや手順書に「migration はデプロイ内で適用される」と書かない。

### Deploy の quality gate は前回 SSH Deploy の失敗を引きずる（2026-11-28、Run #709）

`production-quality-gate.mjs` は直近の本番 attestation（成功した SSH Deploy の証跡）を前提にする。失敗した dispatch の後は有効な attestation が無く、`Latest production SSH attempt failed or lacks completed health/proof` で fail-closed して再 dispatch をブロックする。正規の回避経路 incident_recovery は `inputs.ref == 'main'` 必須＋稼働中4サービスの live baseline が前提で、サービス停止中・凍結 SHA 運用とは両立しない。

### API マージの 405 は必須チェックの失敗ではなくブランチの遅れ（2026-11-27、#1034）

Herta は「マージ前に main 最新化必須」の厳格ルール。main が前進すると、head で成功済みの必須チェックでも `2 of 2 required status checks are expected` で API マージが 405 になる。解消はブラウザの Update branch → 必須チェック再実行（約8〜12分）→ 緑になった直後の即マージ（朝のラッシュ時は更新中に再び遅れることがある）。PR 画面に auto-merge のコントロールは無い。

### 本番の単一サービス再作成は HERTA_IMAGE の export が必須（2026-11-22）

本番（`/app/herta`）で1サービスだけ再作成するときは、稼働中イメージのフルタグを export してから実行する。

```bash
export HERTA_IMAGE=<稼働中イメージのフルタグ>
docker compose -f docker-compose.external.yml up -d --no-deps --no-build <service>
```

`.env.production` の `HERTA_IMAGE` は `:latest` のプレースホルダで、deploy.sh が HEAD の SHA タグを export して上書きするのが正規形。export 無しだと `:latest` を引きに行き unauthorized で失敗し、`--no-build` 無しだとローカルビルドが始まって終わらない。env 変更時は `.env.production` のバックアップ（`.env.production.bak-<UTC時刻>-<slug>`）を取るのが既存の慣例。

### Bot の Plugin config は onEnable 時のスナップショット（2026-12-25）

Bot の Plugin config は onEnable 時に読み込んだスナップショットで動く。DB へ直接書き込んでも、Studio 保存時の resync イベント無しでは worker に届かない。有効化の確認は「DB の値を読み戻した」ではなく「Studio で保存した、または Bot を再起動し、ログに onEnable が記録された」まで含める。

### 機能の既定 OFF は enabled 側で担保する

Plugin の設定値（例: 検出種別のフラグ）の既定値だけで本番 OFF を担保しない。Guild 単位の enabled が OFF の間は一切動作しない構造にする（川柳検出で `detectTanka` 既定 true でも enabled 側で担保した実例がある）。

## 本番境界とゲート

- 本番 deploy、DB DDL／bulk write、Discord Bot の重大な権限変更、IAM／DNS／Secret 変更は、対象操作への明示承認が必要（Kanata の個別承認ゲート）。
- フラグや Guild 設定の有効化（ON にする操作）も、コードのマージ・着地とは別のゲートとして扱う。
- 適用済み migration の一覧のような動的状態はこのファイルに書かない。記録は Issue／PR と本番確認の結果に残し、ここには「どこを見れば分かるか」だけを書く。

## エージェント非依存の原則（ivRooom 共通、2026-12-27）

担当分担（実装・レビュー等の割り当て）は既定であって固定ではない。どの作業も、別のエージェントが途中から引き継げることが合格条件になる。そのために: 知識・地雷はこの AGENTS.md のような共有正本に置く／作業状態は Issue・PR に残す／スライス指示書は「前提・現在状態・残作業・検証方法」を含み、書いた本人以外が読んでも再開できる完全さで書く。
