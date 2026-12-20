#!/bin/bash
# ============================================================
# Herta. — デプロイスクリプト共通処理
# 各スクリプトから source して使用します。
# ============================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
cd "${REPO_ROOT}"

ENV_FILE="${REPO_ROOT}/.env.production"
source "${SCRIPT_DIR}/_database-mode.sh"
COMPOSE=herta_compose
HEALTH_DOMAIN="${HEALTH_DOMAIN:-herta.ivrm.jp}"
IMAGE_REPOSITORY="${IMAGE_REPOSITORY:-ghcr.io/ivrooom/herta}"
PRISMA_BIN="/app/packages/db/node_modules/.bin/prisma"
PRISMA_SCHEMA="/app/packages/db/prisma/schema.prisma"

require_env_file() {
  if [ ! -f "${ENV_FILE}" ]; then
    echo "ERROR: .env.production が見つかりません。" >&2
    echo "       cp .env.production.example .env.production で作成し、値を設定してください。" >&2
    exit 1
  fi

  if [ ! -r "${ENV_FILE}" ]; then
    echo "ERROR: .env.production を読み取れません。権限を確認してください。" >&2
    exit 1
  fi
  select_database_topology
}

# Runtime Secret Encryption master key (HERTA_RUNTIME_SECRET_KEY) が
# .env.production へ注入済みで、かつAES-256向けに正しい長さ (32 bytes) であることを確認する。
# 値そのものはstdout / stderr へ出さず、長さと形式だけを検証する。
# 本番のCI/CDでは production Environment secret HERTA_RUNTIME_SECRET_KEY から注入される。
assert_runtime_secret_key() {
  local line raw decoded_bytes
  line="$(grep -E '^HERTA_RUNTIME_SECRET_KEY=' "${ENV_FILE}" | tail -n 1 || true)"
  raw="${line#HERTA_RUNTIME_SECRET_KEY=}"
  raw="${raw%$'\r'}"
  # docker compose --env-file と同様に、対応する外側のquoteを1組だけ除去する。
  case "${raw}" in
    '"'*'"') raw="${raw#\"}"; raw="${raw%\"}" ;;
    "'"*"'") raw="${raw#\'}"; raw="${raw%\'}" ;;
  esac

  if [ -z "${line}" ] || [ -z "${raw}" ]; then
    echo "ERROR: HERTA_RUNTIME_SECRET_KEY が .env.production に設定されていません。" >&2
    echo "       Runtime Secret Encryption (Studio > AI Provider Credentials) に必須です。" >&2
    echo "       GitHub production Environment の secret HERTA_RUNTIME_SECRET_KEY を確認してください。" >&2
    return 1
  fi

  if printf '%s' "${raw}" | grep -qE '^[0-9a-fA-F]{64}$'; then
    return 0
  fi

  # base64判定は resolveRuntimeSecretMasterKey() と同じく長さが4の倍数であることも要求する。
  if printf '%s' "${raw}" | grep -qE '^[A-Za-z0-9+/]+={0,2}$' && [ $(( ${#raw} % 4 )) -eq 0 ]; then
    decoded_bytes="$(printf '%s' "${raw}" | base64 -d 2>/dev/null | wc -c | tr -d ' ' || true)"
    if [ "${decoded_bytes}" = '32' ]; then
      return 0
    fi
  fi

  echo "ERROR: HERTA_RUNTIME_SECRET_KEY の形式が不正です (32-byte base64 または 64桁hexが必要)。" >&2
  return 1
}

resolve_image_for_ref() {
  local ref="$1"
  local sha
  sha="$(git rev-parse "${ref}")"
  printf '%s:%s\n' "${IMAGE_REPOSITORY}" "${sha}"
}

reclaim_production_docker_space() {
  local migrator_id migrator_running image_id

  echo "=== Docker容量を事前回収 ==="
  docker system df || true

  # migratorは正常終了後に停止したまま残るため、次回deploy前にだけ削除する。
  # 稼働中のcontainerは削除せず、volumeも一切pruneしない。
  migrator_id="$(${COMPOSE} ps -aq migrator 2>/dev/null | head -n 1 || true)"
  if [ -n "${migrator_id}" ]; then
    migrator_running="$(docker inspect --format '{{.State.Running}}' "${migrator_id}" 2>/dev/null || true)"
    if [ "${migrator_running}" != 'true' ]; then
      docker rm "${migrator_id}" > /dev/null 2>&1 || true
    fi
  fi

  # commit SHAごとに増えるHerta imageだけを削除対象にする。
  # 現在の稼働containerが参照しているimageはDocker自身が削除を拒否するため保持される。
  while IFS= read -r image_id; do
    [ -n "${image_id}" ] || continue
    docker image rm "${image_id}" > /dev/null 2>&1 || true
  done < <(docker image ls "${IMAGE_REPOSITORY}" --format '{{.ID}}' 2>/dev/null | sort -u)

  # dangling layerと古いbuild cacheだけを回収する。named volumeは触らない。
  docker image prune -f > /dev/null 2>&1 || true
  docker builder prune -f --filter 'until=24h' > /dev/null 2>&1 || true

  docker system df || true
  df -h /var/lib/docker 2>/dev/null || df -h / || true
}

pull_production_images() {
  reclaim_production_docker_space
  echo "=== 本番imageを取得 (${HERTA_IMAGE}) ==="
  if [[ "${HERTA_SELECTED_DATABASE_MODE:-local}" = local ]]; then
    ${COMPOSE} pull postgres redis nginx caddy api
  else
    ${COMPOSE} pull redis nginx caddy api
  fi
  # 音楽サイドカー (profile music) も明示的に取得する (#1197)。yt-cipher は
  # pull_policy: always でもあるが、lavalink の固定タグ含め鮮度を揃える。
  ${COMPOSE} pull lavalink yt-cipher
}

verify_app_image() {
  echo "=== 配布image内の成果物を検証 ==="
  docker run --rm --entrypoint sh "${HERTA_IMAGE}" -lc '
    set -eu
    test -f apps/api/dist/main.js
    test -f apps/bot/dist/main.js
    test -f apps/worker/dist/main.js
    test -f apps/studio/.next/standalone/apps/studio/server.js
    test -n "$(find apps/studio/.next/standalone/apps/studio/.prisma/client \
      -maxdepth 1 -type f -name "libquery_engine-*.so.node" -print -quit)"
  '
}

restart_proxies() {
  echo "=== nginx / caddy 再起動 (upstream 再解決) ==="
  ${COMPOSE} restart nginx caddy
  sleep 5
}

verify_running_services() {
  echo "=== コンテナ稼働確認 ==="
  local service container_id
  local services="redis api studio bot worker nginx caddy"
  [[ "${HERTA_SELECTED_DATABASE_MODE:-local}" != local ]] || services="postgres $services"
  for service in $services; do
    container_id="$(${COMPOSE} ps -q "${service}")"
    if [ -z "${container_id}" ]; then
      echo "ERROR: ${service}コンテナが存在しません。" >&2
      return 1
    fi
    if [ "$(docker inspect --format '{{.State.Running}}' "${container_id}")" != "true" ]; then
      echo "ERROR: ${service}コンテナが停止しています。" >&2
      ${COMPOSE} logs --tail=100 "${service}" || true
      return 1
    fi
  done
  verify_music_services
}

# 音楽サイドカー (profile music) の着地確認 (#1197)。profile が通常デプロイで
# 有効化されるようになったため、lavalink / yt-cipher の不在・停止は静かな
# 劣化ではなくデプロイ失敗として扱う。あわせて lavalink ログの cipher 関連
# 出力 (remote cipher 経路の証跡) を確認する。ただしログ文言は版で変わり
# 得るため、見つからない場合は警告に留める。external mode では生ログ参照が
# herta_compose で禁止されているため、ログ確認はスキップする。
verify_music_services() {
  echo "=== 音楽サイドカー稼働確認 (lavalink / yt-cipher) ==="
  local service container_id
  for service in lavalink yt-cipher; do
    container_id="$(${COMPOSE} ps -q "${service}")"
    if [ -z "${container_id}" ]; then
      echo "ERROR: ${service}コンテナが存在しません。profile music が有効化されていない可能性があります。" >&2
      return 1
    fi
    if [ "$(docker inspect --format '{{.State.Running}}' "${container_id}")" != "true" ]; then
      echo "ERROR: ${service}コンテナが停止しています。" >&2
      ${COMPOSE} logs --tail=100 "${service}" || true
      return 1
    fi
  done
  if [[ "${HERTA_SELECTED_DATABASE_MODE:-local}" = external ]]; then
    echo "external mode のため lavalink ログ確認はスキップします (生ログは運用手順で確認)"
  elif ${COMPOSE} logs --tail=200 lavalink 2>/dev/null | grep -qi 'cipher'; then
    echo "lavalink ログに cipher 関連の出力があります (remote cipher 経路)"
  else
    echo "WARNING: lavalink ログに cipher 関連の出力が見つかりませんでした。" >&2
  fi
}

verify_migration() {
  local migrator_id
  migrator_id="$(${COMPOSE} ps -aq migrator)"
  if [ -z "${migrator_id}" ] || \
    [ "$(docker inspect --format '{{.State.ExitCode}}' "${migrator_id}")" != "0" ]; then
    echo "ERROR: migrationが正常終了していません。" >&2
    ${COMPOSE} logs --tail=100 migrator || true
    return 1
  fi
}

service_runtime_state() {
  local service="$1"
  local container_id
  container_id="$(${COMPOSE} ps -aq "${service}" 2>/dev/null | head -n 1 || true)"
  if [ -z "${container_id}" ]; then
    printf 'missing\n'
    return 0
  fi

  docker inspect \
    --format 'status={{.State.Status}} running={{.State.Running}} exit={{.State.ExitCode}} health={{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' \
    "${container_id}" 2>/dev/null || printf 'inspect_failed\n'
}

print_migration_history() {
  [[ "${HERTA_SELECTED_DATABASE_MODE:-local}" = local ]] || return 0
  local postgres_id
  postgres_id="$(${COMPOSE} ps -q postgres 2>/dev/null || true)"
  if [ -z "${postgres_id}" ] || \
    [ "$(docker inspect --format '{{.State.Running}}' "${postgres_id}" 2>/dev/null || true)" != 'true' ]; then
    echo "PostgreSQLが起動していないためmigration履歴確認をスキップします"
    return 0
  fi

  echo "=== Prisma migration history (latest 10) ==="
  ${COMPOSE} exec -T postgres sh -lc \
    'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P pager=off -c '\''SELECT migration_name, started_at, finished_at, rolled_back_at, applied_steps_count FROM "_prisma_migrations" ORDER BY started_at DESC LIMIT 10;'\''' \
    2>&1 || true

  echo "=== Prisma migrate status ==="
  ${COMPOSE} run --rm --no-deps migrator \
    "${PRISMA_BIN}" migrate status --schema "${PRISMA_SCHEMA}" 2>&1 || true
}

# Secretや環境変数そのものは出力せず、障害切り分けに必要な状態と安全な末尾ログだけを残す。
print_deploy_diagnostics() (
  set +e
  local deploy_exit_code="${1:-1}"
  local service

  echo
  echo "=== Deploy failure diagnostics (exit=${deploy_exit_code}) ==="
  printf 'git HEAD: '
  git rev-parse --short HEAD 2>/dev/null || echo unknown

  echo "=== docker compose ps -a ==="
  ${COMPOSE} ps -a 2>&1 || true

  echo "=== container runtime states ==="
  for service in postgres redis migrator api studio bot worker nginx caddy; do
    printf '%s: %s\n' "${service}" "$(service_runtime_state "${service}")"
  done

  if [[ "${HERTA_SELECTED_DATABASE_MODE:-local}" = external ]]; then
    echo "External diagnostics omit database history and raw application logs."
    return 0
  fi
  print_migration_history

  for service in migrator api studio bot worker nginx caddy; do
    echo "=== ${service} logs (tail 80) ==="
    ${COMPOSE} logs --tail=80 "${service}" 2>&1 || true
  done

  echo "=== End deploy failure diagnostics ==="
)

_deploy_exit_handler() {
  local status=$?
  trap - EXIT
  if [ "${status}" -ne 0 ]; then
    print_deploy_diagnostics "${status}"
  fi
  exit "${status}"
}

install_deploy_exit_trap() {
  trap _deploy_exit_handler EXIT
}

clear_deploy_exit_trap() {
  trap - EXIT
}

# AOP有効後はlocalhost -> Caddy HTTPSがCloudflare client certificateを持たず
# 正常系healthとして成立しない。API container自身のloopback endpointを確認する。
wait_for_health() {
  echo "=== Internal API health check (api:3001) ==="
  for i in $(seq 1 24); do
    if ${COMPOSE} exec -T api node -e \
      "fetch('http://127.0.0.1:3001/api/v1/health').then((response) => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))" \
      > /dev/null 2>&1; then
      echo "API internal health check 成功"
      return 0
    fi
    echo "API 応答待ち... (${i}/24)"
    sleep 5
  done
  echo "ERROR: API internal health check に失敗しました。" >&2
  ${COMPOSE} logs --tail=100 api || true
  return 1
}

# Studio/Auth.jsもCaddyを経由せずcontainer内部で確認する。
wait_for_auth() {
  echo "=== Internal Auth.js health check (studio:3000) ==="
  for i in $(seq 1 12); do
    if ${COMPOSE} exec -T studio node -e \
      "fetch('http://127.0.0.1:3000/api/auth/providers').then((response) => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))" \
      > /dev/null 2>&1; then
      echo "Auth.js internal health check 成功"
      return 0
    fi
    echo "Studio認証応答待ち... (${i}/12)"
    sleep 5
  done
  echo "ERROR: Auth.js internal health check に失敗しました。" >&2
  ${COMPOSE} logs --tail=100 studio || true
  return 1
}

# Cloudflare -> Caddy -> nginx -> application のpublic edge経路を確認する。
# rollbackではこの関数をcheckout前にsourceしておくことで、古いrevisionの
# health-check.shへ依存せずAOP対応checkを維持する。
# 接続後に応答がstallしてもoperational commandを無期限にblockしないよう、
# 各transferとretry全体の両方に明示的なdeadlineを設定する。
wait_for_edge() {
  echo "=== Cloudflare経由 external health ==="
  curl --fail --show-error --silent \
    --connect-timeout 5 --max-time 15 \
    --retry 3 --retry-delay 2 --retry-max-time 60 --retry-all-errors \
    "https://${HEALTH_DOMAIN}/api/v1/health" > /dev/null
  curl --fail --show-error --silent \
    --connect-timeout 5 --max-time 15 \
    --retry 3 --retry-delay 2 --retry-max-time 60 --retry-all-errors \
    "https://${HEALTH_DOMAIN}/api/auth/providers" > /dev/null
  echo "External health check 成功"
}

wait_for_bot() {
  local bot_container bot_health
  bot_container="$(${COMPOSE} ps -q bot)"
  echo "=== Discord Bot health check ==="
  if [ -z "${bot_container}" ]; then
    echo "ERROR: Discord Botコンテナが存在しません。" >&2
    return 1
  fi

  for i in $(seq 1 12); do
    bot_health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "${bot_container}" 2>/dev/null || true)"
    if [ "${bot_health}" = 'healthy' ] || [ "${bot_health}" = 'running' ]; then
      echo "Discord Bot health check 成功 (${bot_health})"
      return 0
    fi
    echo "Bot health待ち... (${i}/12, status=${bot_health:-unknown})"
    sleep 5
  done
  echo "ERROR: Discord Botがhealthyになりませんでした。" >&2
  ${COMPOSE} logs --tail=100 bot || true
  return 1
}
