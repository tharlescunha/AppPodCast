#!/usr/bin/env bash
# Restaura um backup feito por scripts/backup.sh (banco + midia).
#
# Uso: bash scripts/restore.sh [--yes] <pasta-do-backup>
#   --yes  nao pede confirmacao (uso em testes)
#
# ATENCAO: SUBSTITUI todo o banco e TODA a midia atuais pelo conteudo do backup.
# Variavel opcional DC (padrao "docker compose"), igual ao backup.sh.
set -euo pipefail
# evita que o Git Bash (MSYS) reescreva argumentos que comecam com / (ex.: /data/media) como caminhos do Windows
export MSYS_NO_PATHCONV=1

YES=0
SRC=''
while [ $# -gt 0 ]; do
  case "$1" in
    --yes) YES=1; shift ;;
    -h|--help) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "ERRO: opcao desconhecida: $1" >&2; exit 2 ;;
    *)
      [ -z "$SRC" ] || { echo 'ERRO: informe uma unica pasta' >&2; exit 2; }
      SRC=$1; shift ;;
  esac
done
[ -n "$SRC" ] || { echo 'Uso: bash scripts/restore.sh [--yes] <pasta-do-backup>' >&2; exit 2; }

die() { echo "ERRO: $*" >&2; exit 1; }
[ -d "$SRC" ] || die "pasta nao encontrada: $SRC"
SRC=$(cd "$SRC" && pwd)
cd "$(dirname "$0")/.."
DC=${DC:-docker compose}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

for f in db.sql.gz media.tar.gz MANIFEST.txt; do
  [ -s "$SRC/$f" ] || die "arquivo ausente ou vazio na pasta do backup: $f"
done
for f in db.sql.gz media.tar.gz; do
  want=$(grep "^$f.sha256=" "$SRC/MANIFEST.txt" | head -1 | cut -d= -f2)
  [ -n "$want" ] || die "MANIFEST.txt sem sha256 de $f"
  got=$(sha256_of "$SRC/$f")
  [ "$want" = "$got" ] || die "sha256 de $f nao confere com o MANIFEST (arquivo alterado ou corrompido)"
  gzip -t "$SRC/$f" || die "$f corrompido (gzip -t)"
done

echo "Backup: $SRC"
grep -E '^(date|git_commit)=' "$SRC/MANIFEST.txt" || true
cat <<EOF

Isto vai SUBSTITUIR:
  - todo o banco de dados atual (tabelas apagadas e recriadas a partir do backup)
  - TODOS os arquivos do volume de midia (esvaziado e preenchido com o backup)
Os servicos api e gateway serao parados durante a restauracao e religados no fim.
EOF
if [ "$YES" -ne 1 ]; then
  printf 'Para continuar digite exatamente "restaurar": '
  read -r answer || answer=''
  [ "$answer" = restaurar ] || die 'confirmacao nao recebida; nada foi alterado'
fi

# a partir daqui api e gateway ficam parados: se algo falhar, diga como religar
die_stopped() {
  echo "ERRO: $*" >&2
  echo 'A api e o gateway podem estar parados. Para religar a stack (com os dados atuais): docker compose up -d' >&2
  echo '(se usou DC=..., rode o mesmo comando com o seu DC, trocando o final por: up -d)' >&2
  exit 1
}
echo '- parando api e gateway...'
# shellcheck disable=SC2086
$DC stop api gateway >/dev/null 2>&1 || true
echo '- garantindo o postgres no ar...'
# shellcheck disable=SC2086
$DC up -d --wait postgres >/dev/null || die_stopped 'postgres nao subiu'

echo '- restaurando o banco...'
# O dump (pg_dump --clean --if-exists) so apaga o que ELE conhece. Um backup feito antes de uma
# migracao que acrescenta uma chave estrangeira (ex.: tts_jobs -> episodes, migracao 0003) nao
# menciona essa tabela, e o Postgres recusaria o DROP de episodes. Por isso, NA MESMA transacao
# e antes do dump, o schema inteiro e recriado. As tabelas, o extension unaccent e o diario de
# migracoes (schema drizzle) vem do proprio dump; a API reaplica no start as migracoes que o
# backup nao tinha (todas idempotentes). Recriar `public` como o postgres:16 entrega:
# dono pg_database_owner, USAGE para todos.
RESET_SQL=$(cat <<'SQL'
DROP SCHEMA IF EXISTS drizzle CASCADE;
DROP SCHEMA IF EXISTS public CASCADE;
CREATE SCHEMA public AUTHORIZATION pg_database_owner;
COMMENT ON SCHEMA public IS 'standard public schema';
GRANT USAGE ON SCHEMA public TO PUBLIC;
SQL
)
db_input() {
  echo "$RESET_SQL"
  gzip -dc "$SRC/db.sql.gz"
}
# shellcheck disable=SC2086
db_input | $DC exec -T postgres psql -U podcast -d podcast -q -v ON_ERROR_STOP=1 --single-transaction -f - >/dev/null || die_stopped 'falha ao restaurar o banco (a restauracao do banco e uma transacao unica, inclusive a recriacao do schema: nada do banco foi alterado; a midia ainda nao foi tocada)'

echo '- restaurando a midia...'
# shellcheck disable=SC2086
$DC run --rm --no-deps -T --entrypoint sh api -c \
  'find /data/media -mindepth 1 -delete && tar -xzf - -C /data/media' < "$SRC/media.tar.gz" \
  || die_stopped 'falha ao restaurar a midia (o banco JA foi restaurado e a midia pode estar incompleta; repita o restore.sh com o mesmo backup)'

echo '- subindo a stack...'
# shellcheck disable=SC2086
$DC up -d --wait >/dev/null || die_stopped 'a stack nao ficou saudavel; veja: docker compose ps / docker compose logs'

echo
echo "OK: restauracao concluida a partir de $SRC"
echo '    banco e midia restaurados; stack no ar e saudavel.'
echo
echo 'ATENCAO: o backup guarda o endereco secreto do feed RSS. Se alguma vez voce revogou ou vazou esse'
echo 'endereco, o restore trouxe o antigo de volta: abra Ajustes e clique em "Gerar novo endereco".'
