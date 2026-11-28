#!/usr/bin/env bash
# Teste ponta a ponta de backup/restauracao (projeto compose proprio: appodcast-backup-test, porta 18081).
# Uso: bash scripts/test-backup.sh   (Git Bash no Windows ou Linux)
# Sobe a stack, cria tema + episodio + progresso, faz o backup, DESTROI os volumes do projeto,
# sobe tudo vazio, restaura e confere tema, episodio, bytes do audio, progresso e login.
set -u
export MSYS_NO_PATHCONV=1  # Git Bash: nao reescrever args que comecam com /
cd "$(dirname "$0")/.."
ROOT=$(pwd)

PROJECT=appodcast-backup-test
PORT=18081
BASE="http://127.0.0.1:$PORT"
TMPD=$(mktemp -d)
ENVF="$TMPD/test.env"
BKP="$TMPD/backups"
COOKIE=''
# valores fortes gerados so para este teste (nada disso e impresso)
rnd() { head -c 48 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
PASS="Bk-$(rnd | head -c 24)"
cat > "$ENVF" <<EOF
GATEWAY_PORT=$PORT
POSTGRES_PASSWORD=$(rnd | head -c 24)
ADMIN_USERNAME=admin
ADMIN_PASSWORD=$PASS
SESSION_SECRET=$(rnd)
EOF
ENVF_ARG="$ENVF"
if command -v cygpath >/dev/null 2>&1; then ENVF_ARG=$(cygpath -m "$ENVF"); fi

dc() { docker compose -p "$PROJECT" --env-file "$ENVF_ARG" "$@"; }
export DC="docker compose -p $PROJECT --env-file $ENVF_ARG"

cleanup() {
  dc down -v --remove-orphans --rmi local >/dev/null 2>&1
  rm -rf "$TMPD"
}
trap cleanup EXIT

fail() { echo "FAIL: $*" >&2; dc ps >&2; dc logs --tail 30 >&2; exit 1; }
ok() { echo "OK: $*"; }

req() {
  local method=$1 url=$2; shift 2
  curl -s -o "$TMPD/body" -D "$TMPD/head" -w '%{http_code}' -X "$method" "$@" "$url"
}
expect() { # expect <status> <descricao> <metodo> <url> [curl args...]
  local want=$1 desc=$2; shift 2
  local got; got=$(req "$@")
  [ "$got" = "$want" ] || fail "$desc: esperado $want, recebido $got ($(head -c 200 "$TMPD/body"))"
}
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1; fi
}
JSON='Content-Type: application/json'
json_id() { sed -E 's/.*"id":"([^"]+)".*/\1/' "$TMPD/body"; }

login() {
  expect 200 'login' POST "$BASE/api/auth/login" -H "$JSON" \
    -d "{\"username\":\"admin\",\"password\":\"$PASS\"}"
  COOKIE=$(grep -i '^set-cookie:' "$TMPD/head" | head -1 | sed -E 's/^[^:]+: *//; s/;.*//' | tr -d '\r')
  [ -n "$COOKIE" ] || fail 'login sem Set-Cookie'
}

wait_health() {
  for _ in $(seq 1 60); do
    [ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/health")" = 200 ] && return 0
    sleep 1
  done
  fail 'api nao ficou saudavel'
}

dc up -d --build --wait || fail 'docker compose up'
ok 'stack saudavel'

login
ok 'login com as credenciais do teste'

# --- dados de teste pela API real ---
expect 201 'criar tema' POST "$BASE/api/topics" -H "$JSON" -H "Cookie: $COOKIE" \
  -d '{"name":"Tema de backup","description":"descricao do tema"}'
TOPIC_ID=$(json_id)
[ -n "$TOPIC_ID" ] || fail 'tema sem id'

dc exec -T api ffmpeg -v error -f lavfi -i 'sine=frequency=523:duration=4' -ac 1 -f mp3 pipe:1 > "$TMPD/tone.mp3" \
  || fail 'ffmpeg no container da api'
SIZE=$(wc -c < "$TMPD/tone.mp3" | tr -d ' ')
[ "$SIZE" -gt 1000 ] || fail "mp3 gerado muito pequeno ($SIZE bytes)"

expect 200 'POST /api/uploads' POST "$BASE/api/uploads" -H "$JSON" -H "Cookie: $COOKIE" \
  -d "{\"filename\":\"backup.mp3\",\"size\":$SIZE}"
UPLOAD_ID=$(sed -E 's/.*"uploadId":"([^"]+)".*/\1/' "$TMPD/body")
expect 200 'PUT parte 0' PUT "$BASE/api/uploads/$UPLOAD_ID/parts/0" -H "Cookie: $COOKIE" \
  -H 'Content-Type: application/octet-stream' --data-binary "@$TMPD/tone.mp3"
TITLE='Episodio do backup'
expect 200 'POST complete' POST "$BASE/api/uploads/$UPLOAD_ID/complete" -H "$JSON" -H "Cookie: $COOKIE" \
  -d "{\"title\":\"$TITLE\"}"
EP_ID=$(json_id)
[ -n "$EP_ID" ] || fail 'complete sem id de episodio'
expect 200 'publicar e mover para o tema' PATCH "$BASE/api/episodes/$EP_ID" -H "$JSON" -H "Cookie: $COOKIE" \
  -d "{\"state\":\"published\",\"topicId\":\"$TOPIC_ID\"}"
grep -q '"state":"published"' "$TMPD/body" || fail "episodio nao publicou: $(head -c 300 "$TMPD/body")"
expect 200 'gravar progresso' PUT "$BASE/api/progress/$EP_ID" -H "$JSON" -H "Cookie: $COOKIE" \
  -d "{\"positionSeconds\":2,\"clientUpdatedAt\":$(date +%s)000}"

expect 200 'baixar audio' GET "$BASE/api/episodes/$EP_ID/audio" -H "Cookie: $COOKIE"
cp "$TMPD/body" "$TMPD/audio-before.bin"
AUDIO_SHA=$(sha256_of "$TMPD/audio-before.bin")
AUDIO_SIZE=$(wc -c < "$TMPD/audio-before.bin" | tr -d ' ')
[ "$AUDIO_SIZE" = "$SIZE" ] || fail "audio servido ($AUDIO_SIZE) difere do enviado ($SIZE)"
ok "episodio $EP_ID criado e publicado; audio $AUDIO_SIZE bytes sha256 ${AUDIO_SHA:0:16}..."

# --- backup ---
bash "$ROOT/scripts/backup.sh" --keep 3 "$BKP" > "$TMPD/backup.log" 2>&1 || { cat "$TMPD/backup.log" >&2; fail 'backup.sh falhou'; }
BDIR=$(find "$BKP" -mindepth 1 -maxdepth 1 -type d -name 'appodcast-*' | head -1)
[ -n "$BDIR" ] || fail 'backup.sh nao criou a pasta appodcast-*'
for f in db.sql.gz media.tar.gz MANIFEST.txt; do [ -s "$BDIR/$f" ] || fail "backup sem $f"; done
[ -z "$(find "$BKP" -name '.tmp-*')" ] || fail 'sobrou pasta temporaria no destino'
ok "backup criado: $(basename "$BDIR") ($(wc -c < "$BDIR/db.sql.gz" | tr -d ' ') B de banco, $(wc -c < "$BDIR/media.tar.gz" | tr -d ' ') B de midia)"

# restore recusa pasta invalida e backup adulterado (sem tocar em nada)
mkdir "$TMPD/vazia"
if bash "$ROOT/scripts/restore.sh" --yes "$TMPD/vazia" >/dev/null 2>&1; then fail 'restore aceitou pasta vazia'; fi
cp -r "$BDIR" "$TMPD/adulterado"
printf 'x' >> "$TMPD/adulterado/media.tar.gz"
if bash "$ROOT/scripts/restore.sh" --yes "$TMPD/adulterado" >/dev/null 2>&1; then fail 'restore aceitou backup adulterado'; fi
ok 'restore.sh recusa pasta vazia e backup com sha256 diferente'

# sem a palavra de confirmacao nada acontece
if echo 'nao' | bash "$ROOT/scripts/restore.sh" "$BDIR" >/dev/null 2>&1; then fail 'restore rodou sem confirmacao'; fi
expect 200 'episodio intacto apos recusa' GET "$BASE/api/episodes/$EP_ID" -H "Cookie: $COOKIE"
ok 'restore.sh exige a palavra "restaurar"'

# --- destruir os dados deste projeto ---
dc down -v --remove-orphans >/dev/null 2>&1 || fail 'down -v'
if docker volume ls -q | grep -q "^${PROJECT}_"; then fail 'volumes do projeto ainda existem'; fi
dc up -d --wait || fail 'subir a stack vazia'
login
expect 200 'listar episodios (stack vazia)' GET "$BASE/api/episodes?includeDrafts=true" -H "Cookie: $COOKIE"
grep -q '"items":\[\]' "$TMPD/body" || fail "stack nao ficou vazia: $(head -c 300 "$TMPD/body")"
expect 404 'episodio some' GET "$BASE/api/episodes/$EP_ID" -H "Cookie: $COOKIE"
ok 'dados destruidos: stack nova esta vazia (login funciona, lista vazia)'

# --- restaurar ---
bash "$ROOT/scripts/restore.sh" --yes "$BDIR" > "$TMPD/restore.log" 2>&1 || { cat "$TMPD/restore.log" >&2; fail 'restore.sh falhou'; }
tail -2 "$TMPD/restore.log"
wait_health

login
ok 'login com as mesmas credenciais apos restaurar'

expect 200 'tema' GET "$BASE/api/topics?includeDrafts=true" -H "Cookie: $COOKIE"
grep -q "\"id\":\"$TOPIC_ID\"" "$TMPD/body" && grep -q 'Tema de backup' "$TMPD/body" || fail "tema nao voltou: $(head -c 300 "$TMPD/body")"
ok 'tema restaurado'

expect 200 'episodio' GET "$BASE/api/episodes/$EP_ID" -H "Cookie: $COOKIE"
grep -q "\"title\":\"$TITLE\"" "$TMPD/body" || fail "titulo diferente: $(head -c 300 "$TMPD/body")"
grep -q '"state":"published"' "$TMPD/body" || fail 'episodio nao esta publicado'
grep -q "\"topicId\":\"$TOPIC_ID\"" "$TMPD/body" || fail 'episodio fora do tema'
ok 'episodio restaurado (mesmo id, titulo, publicado, no tema)'

expect 200 'audio apos restaurar' GET "$BASE/api/episodes/$EP_ID/audio" -H "Cookie: $COOKIE"
[ "$(sha256_of "$TMPD/body")" = "$AUDIO_SHA" ] || fail 'sha256 do audio mudou apos restaurar'
ok "audio restaurado byte a byte (sha256 igual, $AUDIO_SIZE bytes)"

expect 200 'progresso' GET "$BASE/api/progress" -H "Cookie: $COOKIE"
grep -q "\"episodeId\":\"$EP_ID\"" "$TMPD/body" || fail "progresso nao voltou: $(head -c 300 "$TMPD/body")"
ok 'progresso de escuta restaurado'

echo 'TODOS OS CHECKS PASSARAM'
