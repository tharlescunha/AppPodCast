#!/usr/bin/env bash
# Teste de fumaca da stack completa (gateway + api + admin + pwa + postgres).
# Uso: bash scripts/smoke-compose.sh   (Git Bash no Windows ou Linux)
set -u
export MSYS_NO_PATHCONV=1  # Git Bash: nao reescrever args que comecam com /
cd "$(dirname "$0")/.."

PROJECT=appodcast-smoke
PORT=18080
BASE="http://127.0.0.1:$PORT"
PASS='senha-smoke-forte-123456'
TMPD=$(mktemp -d)
ENVF="$TMPD/smoke.env"
COOKIE=''

cat > "$ENVF" <<EOF
GATEWAY_PORT=$PORT
POSTGRES_PASSWORD=smoke-db-pass
ADMIN_USERNAME=admin
ADMIN_PASSWORD=$PASS
SESSION_SECRET=smoke-secret-smoke-secret-smoke-secret-0123456789
EOF
ENVF_ARG="$ENVF"
if command -v cygpath >/dev/null 2>&1; then ENVF_ARG=$(cygpath -m "$ENVF"); fi

dc() { docker compose -p "$PROJECT" --env-file "$ENVF_ARG" "$@"; }

cleanup() {
  dc down -v --remove-orphans >/dev/null 2>&1
  rm -rf "$TMPD"
}
trap cleanup EXIT

fail() { echo "FAIL: $*" >&2; dc ps >&2; dc logs --tail 30 >&2; exit 1; }
ok() { echo "OK: $*"; }

# status HTTP de uma requisicao; corpo e cabecalhos ficam em $TMPD/body e $TMPD/head
req() {
  local method=$1 url=$2; shift 2
  curl -s -o "$TMPD/body" -D "$TMPD/head" -w '%{http_code}' -X "$method" "$@" "$url"
}
expect() { # expect <status> <descricao> <metodo> <url> [curl args...]
  local want=$1 desc=$2; shift 2
  local got; got=$(req "$@")
  [ "$got" = "$want" ] || fail "$desc: esperado $want, recebido $got ($(head -c 200 "$TMPD/body"))"
}

dc up -d --build --wait || fail 'docker compose up'
dc ps
ok 'stack saudavel (up --wait)'

expect 200 '/api/health' GET "$BASE/api/health"
grep -q '"db":true' "$TMPD/body" || fail "/api/health sem db:true: $(cat "$TMPD/body")"
ok '/api/health 200 com db:true'

for path in / /admin/ /admin/episodes; do
  expect 200 "GET $path" GET "$BASE$path"
  grep -qi '<html' "$TMPD/body" || fail "GET $path nao devolveu HTML"
  ok "GET $path 200 com HTML"
done
# /admin sem barra: redirect relativo (sem host/porta), que depois resolve para HTML
expect 301 'GET /admin' GET "$BASE/admin"
LOC=$(grep -i '^location:' "$TMPD/head" | sed -E 's/^[^:]+: *//' | tr -d '\r')
[ "$LOC" = '/admin/' ] || fail "redirect de /admin deveria ser relativo '/admin/', veio '$LOC'"
expect 200 'seguir redirect de /admin' GET "$BASE$LOC"
grep -qi '<html' "$TMPD/body" || fail 'redirect de /admin nao levou a HTML'
ok '/admin = 301 com Location relativo /admin/ e destino 200 HTML'

expect 200 'GET /index.html' GET "$BASE/index.html"
grep -qi '^cache-control: no-cache' "$TMPD/head" || fail 'index.html sem Cache-Control: no-cache'
ok 'index.html do PWA com Cache-Control: no-cache'

# em producao a API recusa valores de exemplo no SESSION_SECRET
if dc run --rm --no-deps -T -e SESSION_SECRET=troque-por-um-segredo-longo-e-aleatorio-0123456789 api >"$TMPD/refuse.log" 2>&1; then
  fail 'API iniciou com SESSION_SECRET de exemplo'
fi
grep -q 'SESSION_SECRET' "$TMPD/refuse.log" || fail "recusa sem citar SESSION_SECRET: $(tail -3 "$TMPD/refuse.log")"
ok 'API recusa SESSION_SECRET de exemplo em producao'

LOGIN="$BASE/api/auth/login"
JSON='Content-Type: application/json'
expect 401 'login com senha errada' POST "$LOGIN" -H "$JSON" -H 'X-Forwarded-Proto: https' \
  -d '{"username":"admin","password":"errada"}'
ok 'login com senha errada = 401'

expect 200 'login com senha certa' POST "$LOGIN" -H "$JSON" \
  -d "{\"username\":\"admin\",\"password\":\"$PASS\"}"
COOKIE=$(grep -i '^set-cookie:' "$TMPD/head" | head -1 | sed -E 's/^[^:]+: *//; s/;.*//' | tr -d '\r')
[ -n "$COOKIE" ] || fail 'login sem Set-Cookie'
ok "login com senha certa = 200 com Set-Cookie"

expect 200 'GET /api/auth/me' GET "$BASE/api/auth/me" -H "Cookie: $COOKIE"
ok '/api/auth/me com cookie = 200'

# mp3 minusculo gerado com o ffmpeg do container da API
dc exec -T api ffmpeg -v error -f lavfi -i 'sine=frequency=440:duration=3' -ac 1 -f mp3 pipe:1 > "$TMPD/tone.mp3" \
  || fail 'ffmpeg no container da api'
SIZE=$(wc -c < "$TMPD/tone.mp3" | tr -d ' ')
[ "$SIZE" -gt 1000 ] || fail "mp3 gerado muito pequeno ($SIZE bytes)"

expect 200 'POST /api/uploads' POST "$BASE/api/uploads" -H "$JSON" -H "Cookie: $COOKIE" \
  -d "{\"filename\":\"smoke.mp3\",\"size\":$SIZE}"
UPLOAD_ID=$(sed -E 's/.*"uploadId":"([^"]+)".*/\1/' "$TMPD/body")
expect 200 'PUT parte 0' PUT "$BASE/api/uploads/$UPLOAD_ID/parts/0" -H "Cookie: $COOKIE" \
  -H 'Content-Type: application/octet-stream' --data-binary "@$TMPD/tone.mp3"
expect 200 'POST complete' POST "$BASE/api/uploads/$UPLOAD_ID/complete" -H "$JSON" -H "Cookie: $COOKIE" \
  -d '{"title":"Episodio de fumaca"}'
EP_ID=$(sed -E 's/.*"id":"([^"]+)".*/\1/' "$TMPD/body")
[ -n "$EP_ID" ] || fail 'complete sem id de episodio'
ok "upload em partes concluido (episodio $EP_ID)"

check_range() {
  expect 206 'range no audio' GET "$BASE/api/episodes/$EP_ID/audio" -H "Cookie: $COOKIE" -H 'Range: bytes=0-99'
  grep -qi '^content-range: bytes 0-99/' "$TMPD/head" || fail "sem Content-Range: $(cat "$TMPD/head")"
  [ "$(wc -c < "$TMPD/body" | tr -d ' ')" = 100 ] || fail 'corpo do range nao tem 100 bytes'
}
check_range
ok 'GET audio com Range = 206 com Content-Range (via gateway)'

# reinicio da API: cookie de sessao continua valido e os dados persistem (pgdata + media)
dc restart api >/dev/null || fail 'restart api'
for _ in $(seq 1 40); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/health")" = 200 ] && break
  sleep 1
done
expect 200 'me apos restart' GET "$BASE/api/auth/me" -H "Cookie: $COOKIE"
ok 'cookie de sessao valido apos restart da api'
check_range
ok 'episodio e audio persistem apos restart da api'

# spoof de X-Forwarded-For: o gateway sobrescreve com o IP real, entao o limitador nao e burlado
last=''
for i in 1 2 3 4 5 6; do
  last=$(req POST "$LOGIN" -H "$JSON" -H "X-Forwarded-For: 1.2.3.$i" \
    -d '{"username":"admin","password":"errada"}')
done
[ "$last" = 429 ] || fail "XFF forjado burlou o limitador (sexta tentativa: $last)"
ok 'X-Forwarded-For forjado nao burla o limite de login (429)'

echo 'TODOS OS CHECKS PASSARAM'
