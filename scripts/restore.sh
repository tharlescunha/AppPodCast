#!/usr/bin/env bash
# Restaura um backup feito por scripts/backup.sh (banco + midia).
#
# Uso: bash scripts/restore.sh [--yes] <pasta-do-backup>
#   --yes  nao pede confirmacao (uso em testes)
#
# ATENCAO: SUBSTITUI todo o banco e TODA a midia atuais pelo conteudo do backup.
# Variavel opcional DC (padrao "docker compose"), igual ao backup.sh.
set -euo pipefail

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

# shellcheck disable=SC2086
echo '- parando api e gateway...' && $DC stop api gateway >/dev/null 2>&1 || true
echo '- garantindo o postgres no ar...'
# shellcheck disable=SC2086
$DC up -d --wait postgres >/dev/null || die 'postgres nao subiu'

echo '- restaurando o banco...'
# shellcheck disable=SC2086
gzip -dc "$SRC/db.sql.gz" | $DC exec -T postgres psql -U podcast -d podcast -q \
  -v ON_ERROR_STOP=1 --single-transaction >/dev/null || die 'falha ao restaurar o banco (nada foi aplicado: transacao unica)'

echo '- restaurando a midia...'
# shellcheck disable=SC2086
$DC run --rm --no-deps -T --entrypoint sh api -c \
  'find /data/media -mindepth 1 -delete && tar -xzf - -C /data/media' < "$SRC/media.tar.gz" \
  || die 'falha ao restaurar a midia (o banco JA foi restaurado; repita o comando)'

echo '- subindo a stack...'
# shellcheck disable=SC2086
$DC up -d --wait >/dev/null || die 'a stack nao ficou saudavel; veja: docker compose ps / logs'

echo
echo "OK: restauracao concluida a partir de $SRC"
echo '    banco e midia restaurados; stack no ar e saudavel.'
