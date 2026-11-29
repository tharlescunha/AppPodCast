#!/usr/bin/env bash
# Teste ponta a ponta de backup/restauracao (projeto compose proprio: appodcast-backup-test, porta 18081).
# Uso: bash scripts/test-backup.sh   (Git Bash no Windows ou Linux)
# Sobe a stack, cria tema + episodio + progresso, faz o backup, DESTROI os volumes do projeto,
# sobe tudo vazio, restaura e confere tema, episodio, bytes do audio, progresso e login.
set -u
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

check_roundtrip() {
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
}

check_roundtrip

# --- CROSS-VERSION: backup de um schema ANTIGO restaurado sobre o schema ATUAL ---
# Um dump feito antes das migracoes 0002 (feed_settings), 0003 (tts_jobs, com FK para episodes),
# 0004 (episodes.restore_state), 0005 (episodes.favorite/favorited_at) e 0006 (listen_stats/listen_batches) nao menciona essas
# tabelas/colunas. O restore deve recriar o schema na mesma transacao e a API deve
# reaplicar as migracoes que faltam no start.
psqlc() { dc exec -T postgres psql -U podcast -d podcast -tA -v ON_ERROR_STOP=1 "$@"; }
tables_present() { psqlc -c "select count(*) from pg_tables where schemaname='public' and tablename in ('tts_jobs','feed_settings','listen_stats','listen_batches')" | tr -d '\r '; }
fav_cols() { psqlc -c "select count(*) from information_schema.columns where table_name='episodes' and column_name in ('restore_state','favorite','favorited_at')" | tr -d ' '; }
journal_rows() { psqlc -c 'select count(*) from drizzle.__drizzle_migrations' | tr -d '\r '; }

FULL_ROWS=$(journal_rows)
# o diario volta a ter so as 2 primeiras migracoes (0000 e 0001: o schema da fase 1); o resto o migrador reaplica
DROP_ROWS=$((FULL_ROWS - 2))
[ "$FULL_ROWS" -ge 6 ] || fail "diario de migracoes com poucas linhas ($FULL_ROWS)"
[ "$(tables_present)" = 4 ] || fail 'schema atual deveria ter tts_jobs e feed_settings'
[ "$(fav_cols)" = 3 ] || fail 'schema atual deveria ter restore_state, favorite e favorited_at'
# volta o banco a como era na fase 1: sem as quatro tabelas (inclui listen_*), sem as tres colunas e so com as duas primeiras migracoes no diario
psqlc -c 'DROP TABLE tts_jobs; DROP TABLE feed_settings; DROP TABLE listen_stats; DROP TABLE listen_batches; ALTER TABLE episodes DROP COLUMN restore_state, DROP COLUMN favorite, DROP COLUMN favorited_at; DELETE FROM drizzle.__drizzle_migrations WHERE id IN (SELECT id FROM drizzle.__drizzle_migrations ORDER BY id DESC LIMIT '"$DROP_ROWS"')' >/dev/null \
  || fail 'nao consegui simular o schema antigo'
[ "$(tables_present)" = 0 ] || fail 'schema antigo ainda tem tts_jobs/feed_settings'
[ "$(fav_cols)" = 0 ] || fail 'schema antigo ainda tem as colunas novas'
[ "$(journal_rows)" = "$((FULL_ROWS - DROP_ROWS))" ] || fail "diario nao perdeu as $DROP_ROWS migracoes"
BKP_OLD="$TMPD/backups-old"
bash "$ROOT/scripts/backup.sh" "$BKP_OLD" > "$TMPD/backup-old.log" 2>&1 || { cat "$TMPD/backup-old.log" >&2; fail 'backup.sh (schema antigo) falhou'; }
BDIR_OLD=$(find "$BKP_OLD" -mindepth 1 -maxdepth 1 -type d -name 'appodcast-*' | head -1)
[ -n "$BDIR_OLD" ] || fail 'backup antigo nao criado'
if gzip -dc "$BDIR_OLD/db.sql.gz" | grep -q -e 'tts_jobs' -e 'feed_settings' -e 'favorited_at' -e 'listen_stats'; then fail 'o dump antigo nao deveria conhecer tts_jobs/feed_settings/favorited_at/listen_stats'; fi
ok 'backup de schema antigo criado (sem tts_jobs/feed_settings/favorited_at, diario so com as 2 primeiras migracoes)'

# volta ao schema atual: reiniciar a API roda o migrador
dc restart api >/dev/null 2>&1 || fail 'reiniciar a api'
wait_health
[ "$(tables_present)" = 4 ] || fail 'o migrador nao recriou tts_jobs/feed_settings ao reiniciar a api'
[ "$(journal_rows)" = "$FULL_ROWS" ] || fail 'diario nao voltou ao tamanho cheio'
[ "$(fav_cols)" = 3 ] || fail 'o migrador nao recriou restore_state/favorite/favorited_at'
ok 'schema atual de volta (migrador reaplicou 0002 a 0006)'

# controle negativo: SEM recriar o schema, o dump antigo falha neste banco e a transacao desfaz tudo
if gzip -dc "$BDIR_OLD/db.sql.gz" | dc exec -T postgres psql -U podcast -d podcast -q -v ON_ERROR_STOP=1 --single-transaction -f - > "$TMPD/neg.out" 2>&1; then
  fail 'controle negativo: o dump antigo restaurou sem recriar o schema (cenario nao reproduzido)'
fi
grep -qE 'cannot drop .*(episodes|topics)' "$TMPD/neg.out" || fail "controle negativo: erro inesperado: $(grep -m3 -i -e error -e detail "$TMPD/neg.out" | head -c 400)"
[ "$(tables_present)" = 4 ] || fail 'controle negativo: a transacao nao desfez (tabelas sumiram)'
ok 'controle negativo: dump antigo sem recriar o schema e recusado pelo Postgres (nada muda)'

# restore.sh de verdade
bash "$ROOT/scripts/restore.sh" --yes "$BDIR_OLD" > "$TMPD/restore-old.log" 2>&1 || { cat "$TMPD/restore-old.log" >&2; fail 'restore.sh do backup antigo falhou'; }
grep -q 'Gerar novo endereco' "$TMPD/restore-old.log" || fail 'restore.sh nao lembrou de gerar novo endereco do feed'
wait_health
[ "$(tables_present)" = 4 ] || fail 'apos restaurar o backup antigo, a api nao recriou tts_jobs/feed_settings'
[ "$(journal_rows)" = "$FULL_ROWS" ] || fail 'diario de migracoes incompleto apos restaurar o backup antigo'
[ "$(fav_cols)" = 3 ] || fail 'apos restaurar o backup antigo, a api nao recriou as colunas favorite/favorited_at'
ok 'backup antigo restaurado; a API reaplicou 0002 a 0006 (tts_jobs, feed_settings e colunas de favoritos de volta)'
check_roundtrip
# favoritos sobre dados restaurados de um backup antigo: coluna nova vale false e o PATCH funciona
expect 200 'episodios (favorite)' GET "$BASE/api/episodes?includeDrafts=true" -H "Cookie: $COOKIE"
grep -q '"favorite":false' "$TMPD/body" || fail "episodio restaurado deveria ter favorite=false: $(head -c 300 "$TMPD/body")"
expect 200 'favoritar' PATCH "$BASE/api/episodes/$EP_ID" -H "Cookie: $COOKIE" -H 'Content-Type: application/json' -d '{"favorite":true}'
grep -q '"favorite":true' "$TMPD/body" || fail "PATCH favorite nao respondeu favorite=true: $(head -c 300 "$TMPD/body")"
ok 'favoritos: backup antigo restaurado fica com favorite=false e aceita favoritar'
expect 200 'feed settings (tabela recriada)' GET "$BASE/api/feed/settings" -H "Cookie: $COOKIE"
ok 'cross-version: episodio, audio e progresso intactos e o feed funciona'

echo 'TODOS OS CHECKS PASSARAM'
