#!/bin/sh
# Nächtliche Kopie der Supabase-Datenbank nach /share/ella (Freigabe "share" in
# Home Assistant). Enthält Struktur und Daten der App sowie die Anmeldungen,
# nicht die Bilder aus dem Storage. Wiederherstellen: siehe README.

CONFIG_PATH=${CONFIG_PATH:-/data/options.json}
DIR=${BACKUP_DIR:-/share/ella}
STATUS=${STATUS_PATH:-/www/backup-status.json}
KEEP=30

log() { echo "[Sicherung] $*"; }
backups() { ls -1 "$DIR"/ella-*.sql.gz 2>/dev/null | sort; }

# status <eingerichtet> <fehlgeschlagen>
status() {
  newest=$(backups | tail -n 1)
  last=null
  [ -n "$newest" ] && last="\"$(date -u -r "$newest" +%Y-%m-%dT%H:%M:%SZ)\""
  echo "{\"configured\":$1,\"last\":$last,\"failed\":$2}" > "$STATUS"
}

PASSWORD=$(jq -r '.backup_db_password // ""' "$CONFIG_PATH")
HOST=$(jq -r '.backup_db_host // ""' "$CONFIG_PATH")
REF=$(jq -r '.supabase_url // ""' "$CONFIG_PATH" | sed -E 's#^https?://([^./]+).*#\1#')

if [ -z "$PASSWORD" ]; then
  log "Nicht eingerichtet, in den Optionen fehlt backup_db_password"
  status false false
  exit 0
fi

export PGPASSWORD="$PASSWORD" PGDATABASE=postgres PGCONNECT_TIMEOUT=15
export PGSSLMODE=${PGSSLMODE:-require} PGPORT=${PGPORT:-5432}

# Der direkte Datenbank-Server ist nur über IPv6 erreichbar, deshalb zuerst die
# Pooler. Auf welchem das Projekt liegt, verrät Supabase nur im Dashboard.
connect() {
  for h in ${HOST:-aws-1-eu-west-1.pooler.supabase.com aws-0-eu-west-1.pooler.supabase.com "db.$REF.supabase.co"}; do
    case "$h" in
      *.pooler.supabase.com) user="postgres.$REF" ;;
      *) user=postgres ;;
    esac
    if err=$(PGHOST="$h" PGUSER="$user" psql -Atqc 'select 1' 2>&1); then
      export PGHOST="$h" PGUSER="$user"
      return 0
    fi
    log "$h: $err"
    # Bei falschem Passwort nicht weiterprobieren, Supabase sperrt sonst die Adresse.
    case "$err" in *"password authentication failed"*) return 1 ;; esac
  done
  return 1
}

backup() {
  mkdir -p "$DIR" && connect || return 1
  tmp="$DIR/.unfertig.sql"
  rm -f "$tmp"
  umask 077
  # Anmeldungen zuerst, employees verweist darauf.
  pg_dump --data-only --table=auth.users --table=auth.identities > "$tmp" || return 1
  pg_dump --schema=public --no-owner >> "$tmp" || return 1
  # Nur eine vollständige Datei zählt.
  [ "$(grep -c '^-- PostgreSQL database dump complete' "$tmp")" = 2 ] && grep -q '^COPY public.shifts ' "$tmp" || {
    log "Die Kopie ist unvollständig"
    return 1
  }
  gzip -c "$tmp" > "$tmp.gz" && mv "$tmp.gz" "$1" && rm -f "$tmp" || return 1
  backups | sort -r | tail -n +$((KEEP + 1)) | while read -r old; do rm -f "$old"; done
  log "Fertig: $1 ($(du -h "$1" | cut -f1))"
}

status true false
while true; do
  file="$DIR/ella-$(date +%Y-%m-%d).sql.gz"
  # Nachts ab 3 Uhr, die allererste sofort.
  if [ ! -e "$file" ] && { [ "$(date +%H)" -ge 3 ] || [ -z "$(backups)" ]; }; then
    if backup "$file"; then
      status true false
    else
      rm -f "$DIR/.unfertig.sql" "$DIR/.unfertig.sql.gz"
      log "Fehlgeschlagen, nächster Versuch in 6 Stunden"
      status true true
      [ -n "$BACKUP_ONCE" ] && exit 1
      sleep 21600
    fi
  fi
  [ -n "$BACKUP_ONCE" ] && exit 0
  sleep 900
done
