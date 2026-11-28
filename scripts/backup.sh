#!/usr/bin/env bash
# Backup do AppPodCast: banco (pg_dump) + volume de midia (tar).
#
# Uso: bash scripts/backup.sh [--keep N] <destino>
#   cria <destino>/appodcast-AAAAMMDD-HHMM/{db.sql.gz,media.tar.gz,MANIFEST.txt}
#   --keep N  depois do backup, mantem so os N mais recentes (apenas pastas appodcast-* com MANIFEST.txt)
#
# Variaveis opcionais:
#   DC   comando do compose (padrao: "docker compose"). Ex.: DC="docker compose -p meuprojeto --env-file /caminho/.env"
#        (COMPOSE_PROJECT_NAME, COMPOSE_FILE e COMPOSE_ENV_FILES tambem sao respeitados pelo proprio compose)
#
# O banco e despejado DENTRO do container postgres; a midia e lida pelo container da api (que ja
# monta o volume "media"), em fluxo por stdout, sem montar pastas do host e sem baixar imagens.
# Nada de segredos e impresso.
set -euo pipefail
# evita que o Git Bash (MSYS) reescreva argumentos que comecam com / (ex.: /data/media) como caminhos do Windows
export MSYS_NO_PATHCONV=1

KEEP=0
DEST=''
while [ $# -gt 0 ]; do
  case "$1" in
    --keep)
      [ $# -ge 2 ] || { echo 'ERRO: --keep exige um numero' >&2; exit 2; }
      KEEP=$2; shift 2 ;;
    --keep=*) KEEP=${1#--keep=}; shift ;;
    -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "ERRO: opcao desconhecida: $1" >&2; exit 2 ;;
    *)
      [ -z "$DEST" ] || { echo 'ERRO: informe um unico destino' >&2; exit 2; }
      DEST=$1; shift ;;
  esac
done
[ -n "$DEST" ] || { echo 'Uso: bash scripts/backup.sh [--keep N] <destino>' >&2; exit 2; }
case "$KEEP" in ''|*[!0-9]*) echo 'ERRO: --keep deve ser um inteiro >= 0' >&2; exit 2 ;; esac

mkdir -p "$DEST"
DEST=$(cd "$DEST" && pwd)
cd "$(dirname "$0")/.."
DC=${DC:-docker compose}

die() { echo "ERRO: $*" >&2; exit 1; }
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1; fi
}
size_of() { wc -c < "$1" | tr -d ' '; }

# shellcheck disable=SC2086
running=$($DC ps --status running --services 2>/dev/null) || die 'nao consegui consultar o docker compose (o Docker esta rodando?)'
echo "$running" | grep -qx postgres || die 'o servico postgres nao esta rodando (suba com: docker compose up -d)'

STAMP=$(date +%Y%m%d-%H%M)
NAME="appodcast-$STAMP"
[ ! -e "$DEST/$NAME" ] || NAME="$NAME$(date +%S)"
[ ! -e "$DEST/$NAME" ] || die "ja existe $DEST/$NAME"
TMPDIR_B="$DEST/.tmp-$NAME-$$"
mkdir "$TMPDIR_B"
trap 'rm -rf "$TMPDIR_B"' EXIT

echo "Backup em $DEST/$NAME"

echo '- banco de dados (pg_dump)...'
# shellcheck disable=SC2086
$DC exec -T postgres pg_dump -U podcast -d podcast --no-owner --clean --if-exists \
  | gzip > "$TMPDIR_B/db.sql.gz" || die 'pg_dump falhou'
gzip -t "$TMPDIR_B/db.sql.gz" || die 'db.sql.gz corrompido (gzip -t falhou)'
[ "$(size_of "$TMPDIR_B/db.sql.gz")" -gt 500 ] || die 'db.sql.gz suspeitamente pequeno'
[ "$(gzip -dc "$TMPDIR_B/db.sql.gz" | grep -c 'PostgreSQL database dump')" -ge 1 ] \
  || die 'db.sql.gz nao parece um dump do PostgreSQL'

echo '- midia (volume media)...'
# shellcheck disable=SC2086
$DC run --rm --no-deps -T --entrypoint sh api -c 'tar -czf - -C /data/media .' > "$TMPDIR_B/media.tar.gz" \
  || die 'tar da midia falhou'
gzip -t "$TMPDIR_B/media.tar.gz" || die 'media.tar.gz corrompido (gzip -t falhou)'
tar -tzf "$TMPDIR_B/media.tar.gz" >/dev/null || die 'media.tar.gz ilegivel (tar -t falhou)'
[ "$(size_of "$TMPDIR_B/media.tar.gz")" -gt 20 ] || die 'media.tar.gz vazio'

COMMIT=$(git rev-parse --short HEAD 2>/dev/null || echo n/a)
{
  echo 'AppPodCast backup'
  echo "date=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "git_commit=$COMMIT"
  echo "db.sql.gz.bytes=$(size_of "$TMPDIR_B/db.sql.gz")"
  echo "db.sql.gz.sha256=$(sha256_of "$TMPDIR_B/db.sql.gz")"
  echo "media.tar.gz.bytes=$(size_of "$TMPDIR_B/media.tar.gz")"
  echo "media.tar.gz.sha256=$(sha256_of "$TMPDIR_B/media.tar.gz")"
} > "$TMPDIR_B/MANIFEST.txt"

mv "$TMPDIR_B" "$DEST/$NAME"
trap - EXIT

if [ "$KEEP" -gt 0 ]; then
  # so pastas deste script: appodcast-AAAAMMDD-HHMM* com MANIFEST.txt; mais recentes primeiro
  mapfile -t all < <(find "$DEST" -mindepth 1 -maxdepth 1 -type d -name 'appodcast-[0-9]*-[0-9]*' \
    -exec test -f '{}/MANIFEST.txt' ';' -print | sort -r)
  i=0
  for d in "${all[@]}"; do
    i=$((i + 1))
    if [ "$i" -gt "$KEEP" ]; then
      rm -rf "$d"
      echo "- removido backup antigo: $(basename "$d")"
    fi
  done
fi

echo "OK: backup concluido: $DEST/$NAME"
cat "$DEST/$NAME/MANIFEST.txt"
