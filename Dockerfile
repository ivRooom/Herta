# ============================================================
# Herta. — 本番用 Docker イメージ (モノレポ共通)
# ============================================================
# Node本体は現行の公式Node 22 Alpine imageから取得する。
# builder/runtimeは同じAlpine 3.21基盤に揃え、Prisma / Sharpなどのnative artifactのABIを一致させる。
# Alpine 3.21はOpenSSL 3.3系を提供するため、OpenSSL 3.5以降のQUIC実装由来CVEをruntimeへ持ち込まない。
# Pin to the latest Node 22 security patch and a reviewed multi-arch manifest digest.
# Bump the tag AND digest together after retesting linux/amd64 + linux/arm64.
FROM node:22.24.0-alpine3.24@sha256:c61d3350ca158f233d0089b94230c2225bbad04cf25d7c7b9f7dd1a113ff8a75 AS node-current

FROM alpine:3.21 AS builder

RUN apk add --no-cache libc6-compat openssl bash libstdc++
COPY --from=node-current /usr/local /usr/local
# Fail closed if an unexpected binary was copied from the pinned image.
RUN test "$(node -p 'process.version')" = 'v22.24.0'
# node-currentのYarn shimは/usr/local外の/opt配下を参照するため、stage間copy後は壊れる。
# HertaはpackageManagerでpnpmを固定しているので、不要なshimを除去してpnpmだけを有効化する。
RUN rm -f /usr/local/bin/pnpm /usr/local/bin/pnpx /usr/local/bin/yarn /usr/local/bin/yarnpkg \
  && corepack enable pnpm
WORKDIR /app

COPY . .

# 全workspaceをビルドした後、実行対象サービスとその依存だけをproduction構成で再配置する。
# pnpm storeはbuilder内に残るため、production再インストールはofflineで完結する。
RUN pnpm install --frozen-lockfile \
  && pnpm --filter @herta/db exec prisma generate \
  && pnpm build \
  && rm -rf node_modules \
    apps/*/node_modules \
    packages/*/node_modules \
    plugins/*/node_modules \
    examples/*/node_modules \
  && pnpm install --prod --offline --frozen-lockfile \
    --filter @herta/api... \
    --filter @herta/bot... \
    --filter @herta/worker... \
  && pnpm --filter @herta/db exec prisma generate

# Next.js standalone出力ではPrisma Query Engine / static / publicが自動追跡されない場合があるため、
# production依存から生成したClientとStudio配信アセットをstandaloneへ明示的に配置する。
RUN PRISMA_SOURCE="$(find node_modules/.pnpm -path '*/node_modules/.prisma/client' -type d -print -quit)" \
  && PRISMA_DEST="apps/studio/.next/standalone/apps/studio/.prisma/client" \
  && STUDIO_STANDALONE="apps/studio/.next/standalone/apps/studio" \
  && test -n "${PRISMA_SOURCE}" \
  && PRISMA_ENGINE="$(find "${PRISMA_SOURCE}" -maxdepth 1 -type f -name 'libquery_engine-*.so.node' -print -quit)" \
  && test -n "${PRISMA_ENGINE}" \
  && mkdir -p "${PRISMA_DEST}" "${STUDIO_STANDALONE}/public" \
  && cp -r "${PRISMA_SOURCE}/." "${PRISMA_DEST}/" \
  && cp -r apps/studio/.next/static "${STUDIO_STANDALONE}/.next/static" \
  && cp -r apps/studio/public/. "${STUDIO_STANDALONE}/public/" \
  && test -f "${STUDIO_STANDALONE}/public/birthday-card-presets/herta-lavender-tea.webp" \
  && test -n "$(find "${PRISMA_DEST}" -maxdepth 1 -type f -name 'libquery_engine-*.so.node' -print -quit)"

# Runtimeへ持ち込まないworkspace source・test・開発設定をbuilder側で除去する。
# node_modules内の外部packageは変更せず、Herta workspaceだけを明示的にpruneする。
RUN rm -rf \
    .github \
    .turbo \
    certs \
    docs \
    examples \
    deploy \
    packages/config \
    packages/ui \
    apps/api/src \
    apps/bot/src \
    apps/worker/src \
    apps/studio/src \
    apps/studio/.next/cache \
    packages/birthday-card/src \
    packages/db/src \
    packages/logger/src \
    packages/plugin-catalog/src \
    packages/plugin-sdk/src \
    packages/queue/src \
    packages/rule-engine/src \
    packages/shared/src \
    plugins/auto-response/src \
    plugins/daily-content/src \
    plugins/lfg/src \
    plugins/moderation/src \
    plugins/quote/src \
    plugins/team-split/src \
    plugins/x-embed/src \
  && rm -f \
    pnpm-lock.yaml \
    pnpm-workspace.yaml \
    turbo.json \
    tsconfig.json \
    .prettierrc* \
    .prettierignore \
  && find apps packages plugins \
    \( -path '*/node_modules' -o -path '*/.next' \) -prune -o \
    -type f \( -name 'tsconfig*.json' -o -name '*.test.ts' -o -name '*.spec.ts' \) \
    -exec rm -f {} + \
  && test -f apps/api/dist/main.js \
  && test -f apps/bot/dist/main.js \
  && test -f apps/worker/dist/main.js \
  && test -f apps/studio/.next/standalone/apps/studio/server.js \
  && test -f apps/studio/.next/standalone/apps/studio/public/birthday-card-presets/herta-lavender-tea.webp \
  && test -x packages/db/node_modules/.bin/prisma \
  && test ! -d apps/studio/.next/cache \
  && test ! -d apps/api/src \
  && test ! -d packages/shared/src \
  && test ! -d plugins/quote/src

FROM alpine:3.21 AS runtime

# Node binaryは現行公式imageから取得し、runtime OS packagesはAlpine 3.21のsecurity updatesを利用する。
# Birthday CardはDiscord表示名・日付を画像へ描画するため、日本語を含むCJK glyphをRuntimeに用意する。
# HTTP healthcheckはNode標準fetchを使い、runtimeへ追加のcurl依存を持ち込まない。
# busybox系はベースイメージ同梱の1.37.0-r14にCVE-2026-140044 (High) があり、apk addでは通常上がらないため
# 修正版1.37.0-r15へ明示的にピン留めする (ssl_client / busybox-binshはbusyboxのサブパッケージ)。
RUN apk add --no-cache libc6-compat openssl font-noto-cjk libstdc++ \
    busybox=1.37.0-r15 busybox-binsh=1.37.0-r15 ssl_client=1.37.0-r15 \
  && addgroup -g 1000 -S node \
  && adduser -u 1000 -S -G node node
COPY --from=node-current /usr/local /usr/local
# Fail closed if an unexpected binary was copied from the pinned image.
RUN test "$(node -p 'process.version')" = 'v22.24.0'
RUN rm -rf \
    /usr/local/lib/node_modules/npm \
    /usr/local/lib/node_modules/corepack \
  && rm -f \
    /usr/local/bin/npm \
    /usr/local/bin/npx \
    /usr/local/bin/corepack \
    /usr/local/bin/pnpm \
    /usr/local/bin/pnpx \
    /usr/local/bin/yarn \
    /usr/local/bin/yarnpkg

# デプロイ対象イメージのタグ（コミットSHA）と同一の値をプロセス内からも参照できるようにする。
# /version 表示用。build-args 未指定時は空となり、表示側で「不明」として扱う。
ARG HERTA_BUILD_SHA=""
ENV HERTA_BUILD_SHA=${HERTA_BUILD_SHA}
ENV NODE_ENV=production
WORKDIR /app

# root node_modulesはproduction依存のみ。workspaceはbuild成果物・package metadata・
# Prisma migration files・Next.js standaloneだけをコピーする。
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/apps ./apps
COPY --from=builder --chown=node:node /app/packages ./packages
COPY --from=builder --chown=node:node /app/plugins ./plugins

USER node

EXPOSE 3000 3001
CMD ["node", "apps/api/dist/main.js"]
