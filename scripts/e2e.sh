#!/usr/bin/env bash
# E2E (Playwright + Chrome/Edge do sistema) contra um projeto compose proprio: appodcast-e2e, porta 18082.
# Uso: bash scripts/e2e.sh   (da raiz do repo ou de qualquer pasta)
# Sobe a stack, roda `npx playwright test` e derruba tudo (down -v) ao sair, mesmo com falha.
set -u
export MSYS_NO_PATHCONV=1  # Git Bash: nao reescrever args que comecam com /
cd "$(dirname "$0")/.."

PROJECT=appodcast-e2e
PORT=18082
TMPD=$(mktemp -d)
ENVF="$TMPD/e2e.env"
rnd() { head -c 48 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
PASS="E2e-$(rnd | head -c 24)"
cat > "$ENVF" <<EOT
GATEWAY_PORT=$PORT
POSTGRES_PASSWORD=$(rnd | head -c 24)
ADMIN_USERNAME=admin
ADMIN_PASSWORD=$PASS
SESSION_SECRET=$(rnd)
EOT
ENVF_ARG="$ENVF"
if command -v cygpath >/dev/null 2>&1; then ENVF_ARG=$(cygpath -m "$ENVF"); fi

dc() { docker compose -p "$PROJECT" --env-file "$ENVF_ARG" "$@"; }
cleanup() {
  dc down -v --remove-orphans --rmi local >/dev/null 2>&1
  rm -rf "$TMPD"
}
trap cleanup EXIT

dc up -d --build --wait || { echo 'FAIL: docker compose up' >&2; dc ps >&2; dc logs --tail 30 >&2; exit 1; }

MP3="$TMPD/tone.mp3"
dc exec -T api ffmpeg -v error -f lavfi -i 'sine=frequency=440:duration=60' -ac 1 -b:a 32k -f mp3 pipe:1 > "$MP3" \
  || { echo 'FAIL: ffmpeg no container da api' >&2; exit 1; }
MP3_ARG="$MP3"
if command -v cygpath >/dev/null 2>&1; then MP3_ARG=$(cygpath -m "$MP3"); fi

E2E_BASE_URL="http://localhost:$PORT" E2E_ADMIN_USER=admin E2E_ADMIN_PASSWORD="$PASS" E2E_MP3="$MP3_ARG" \
  npx playwright test
rc=$?
if [ $rc -ne 0 ]; then
  echo "FAIL: playwright saiu com $rc" >&2
  dc logs --tail 40 api >&2
fi
exit $rc
