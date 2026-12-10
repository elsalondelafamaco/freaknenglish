#!/usr/bin/env bash
# Migración MinIO → Railway Storage Bucket (un solo uso).
#
# MODE=copy      Copia todo el bucket de MinIO al bucket nuevo, guarda los
#                originales de los videos de la home en originals/, los
#                recomprime (720p H.264, faststart) y genera miniaturas WebP.
#                No toca la base de datos ni el sitio.
# MODE=finalize  Después de cambiar el backend al bucket nuevo: copia lo que
#                se haya subido a MinIO entretanto, reescribe en la base las
#                URLs viejas de MinIO a la nueva base pública y registra las
#                miniaturas en el contenido de la home.
# MODE=report    Solo cuenta URLs viejas en la base (no cambia nada).
#
# Variables: SRC_ENDPOINT SRC_ACCESS_KEY SRC_SECRET_KEY SRC_BUCKET
#            DST_ENDPOINT DST_ACCESS_KEY DST_SECRET_KEY DST_BUCKET
#            DATABASE_URL OLD_PUBLIC_BASE NEW_PUBLIC_BASE
set -euo pipefail

log() { echo "[migracion] $*"; }

export RCLONE_CONFIG_SRC_TYPE=s3 RCLONE_CONFIG_SRC_PROVIDER=Minio
export RCLONE_CONFIG_SRC_ENDPOINT="$SRC_ENDPOINT" RCLONE_CONFIG_SRC_ACCESS_KEY_ID="$SRC_ACCESS_KEY" RCLONE_CONFIG_SRC_SECRET_ACCESS_KEY="$SRC_SECRET_KEY"
export RCLONE_CONFIG_SRC_FORCE_PATH_STYLE=true
export RCLONE_CONFIG_DST_TYPE=s3 RCLONE_CONFIG_DST_PROVIDER=Other
export RCLONE_CONFIG_DST_ENDPOINT="$DST_ENDPOINT" RCLONE_CONFIG_DST_ACCESS_KEY_ID="$DST_ACCESS_KEY" RCLONE_CONFIG_DST_SECRET_ACCESS_KEY="$DST_SECRET_KEY"
export RCLONE_CONFIG_DST_REGION=auto RCLONE_CONFIG_DST_FORCE_PATH_STYLE=false
export RCLONE_CONFIG_DST_NO_CHECK_BUCKET=true

SRC="src:${SRC_BUCKET}"
DST="dst:${DST_BUCKET}"
WORK=/tmp/work
mkdir -p "$WORK"

psql_q() { psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -At "$@"; }

media_json() { psql_q -c "select coalesce(value->'media','{}'::jsonb)::text from app_settings where key='site.content'" || echo '{}'; }

copy_all() {
  local extra=("$@")
  log "copiando ${SRC} → ${DST} ${extra[*]:-}"
  rclone copy "$SRC" "$DST" --transfers 8 --checkers 16 --stats 30s --stats-one-line "${extra[@]}"
  log "tamaño origen:";  rclone size "$SRC"
  log "tamaño destino:"; rclone size "$DST"
}

# Lado corto a 720 px como máximo, sin agrandar.
SCALE="scale='if(lt(iw,ih),min(720,iw),-2)':'if(lt(iw,ih),-2,min(720,ih))'"

optimize_videos() {
  local media; media="$(media_json)"
  for key in $(rclone lsf "$SRC/site" --files-only | grep -- '-video$' || true); do
    local slot="$key" img="${key%-video}-image"
    log "video site/${slot}"
    rclone copyto "$SRC/site/$slot" "$WORK/in"
    local antes; antes=$(stat -c %s "$WORK/in")
    # Original intacto como respaldo.
    rclone copyto "$WORK/in" "$DST/originals/site/$slot" --header-upload "Content-Type: video/mp4"

    ffmpeg -nostdin -loglevel error -y -i "$WORK/in" -vf "$SCALE" \
      -c:v libx264 -preset slow -crf 27 -maxrate 1800k -bufsize 3600k -profile:v high -pix_fmt yuv420p \
      -c:a aac -b:a 96k -ac 2 -movflags +faststart -f mp4 "$WORK/out.mp4"
    local despues; despues=$(stat -c %s "$WORK/out.mp4")
    if [ "$despues" -lt "$antes" ]; then
      rclone copyto "$WORK/out.mp4" "$DST/site/$slot" --header-upload "Content-Type: video/mp4"
      log "  ${slot}: $((antes/1024/1024)) MB → $((despues/1024/1024)) MB"
    else
      log "  ${slot}: ya estaba liviano ($((antes/1024/1024)) MB), se deja igual"
    fi

    # Miniatura solo si el slot de imagen no tiene foto propia.
    if echo "$media" | jq -e --arg k "$img" 'has($k) and (.[$k] // "") != ""' >/dev/null; then
      log "  ${img}: ya tiene foto propia, no se genera miniatura"
    else
      ffmpeg -nostdin -loglevel error -y -ss 1 -i "$WORK/out.mp4" -frames:v 1 -vf "$SCALE" \
        -c:v libwebp -quality 80 "$WORK/poster.webp"
      rclone copyto "$WORK/poster.webp" "$DST/site/$img" --header-upload "Content-Type: image/webp"
      log "  ${img}: miniatura WebP $(( $(stat -c %s "$WORK/poster.webp") / 1024 )) KB"
    fi
    rm -f "$WORK/in" "$WORK/out.mp4" "$WORK/poster.webp"
  done
}

report() {
  log "URLs viejas (${OLD_PUBLIC_BASE}) en la base, por columna:"
  psql_q <<SQL
DO \$\$
DECLARE r record; n bigint;
BEGIN
  FOR r IN
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND data_type IN ('text','character varying','json','jsonb')
  LOOP
    EXECUTE format('SELECT count(*) FROM %I WHERE %I::text LIKE %L', r.table_name, r.column_name, '%' || '${OLD_PUBLIC_BASE}' || '%') INTO n;
    IF n > 0 THEN RAISE NOTICE '%.%: % fila(s)', r.table_name, r.column_name, n; END IF;
  END LOOP;
END \$\$;
SQL
}

rewrite_db() {
  log "reescribiendo URLs ${OLD_PUBLIC_BASE} → ${NEW_PUBLIC_BASE}"
  psql_q <<SQL
BEGIN;
-- Lecciones: solo las editadas en plataforma (su HTML ya no coincide con el
-- del repo). Las demás las actualiza la sincronización del repo al desplegar,
-- y así su hash de origen sigue cuadrando.
UPDATE lessons
   SET content_html = replace(content_html, '${OLD_PUBLIC_BASE}', '${NEW_PUBLIC_BASE}')
 WHERE content_html LIKE '%${OLD_PUBLIC_BASE}%'
   AND (content_source_hash IS NULL
        OR encode(sha256(convert_to(content_html, 'UTF8')), 'hex') <> content_source_hash);

DO \$\$
DECLARE r record; n bigint;
BEGIN
  FOR r IN
    SELECT table_name, column_name, data_type FROM information_schema.columns
    WHERE table_schema = 'public' AND data_type IN ('text','character varying','json','jsonb')
      AND NOT (table_name = 'lessons' AND column_name = 'content_html')
  LOOP
    EXECUTE format(
      'UPDATE %I SET %I = replace(%I::text, %L, %L)::%s WHERE %I::text LIKE %L',
      r.table_name, r.column_name, r.column_name,
      '${OLD_PUBLIC_BASE}', '${NEW_PUBLIC_BASE}',
      CASE r.data_type WHEN 'character varying' THEN 'varchar' ELSE r.data_type END,
      r.column_name, '%' || '${OLD_PUBLIC_BASE}' || '%');
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN RAISE NOTICE '%.%: % fila(s) actualizadas', r.table_name, r.column_name, n; END IF;
  END LOOP;
END \$\$;
COMMIT;
SQL
}

register_posters() {
  local media; media="$(media_json)"
  local v; v=$(date +%s%3N)
  for key in $(rclone lsf "$DST/site" --files-only | grep -- '-image$' || true); do
    if echo "$media" | jq -e --arg k "$key" 'has($k) and (.[$k] // "") != ""' >/dev/null; then continue; fi
    # Solo las miniaturas generadas aquí (pareja de un video).
    rclone lsf "$DST/site" --files-only | grep -qx -- "${key%-image}-video" || continue
    local url="${NEW_PUBLIC_BASE}/site/${key}?v=${v}"
    psql_q -c "UPDATE app_settings SET value = jsonb_set(value, '{media,${key}}', to_jsonb('${url}'::text), true), updated_at = now() WHERE key = 'site.content'"
    log "  media.${key} = ${url}"
  done
}

case "${MODE:-report}" in
  copy)
    copy_all
    optimize_videos
    log "COPY OK"
    ;;
  finalize)
    copy_all --ignore-existing
    report
    rewrite_db
    register_posters
    report
    log "FINALIZE OK"
    ;;
  report)
    report
    ;;
  *) log "MODE desconocido: ${MODE}"; exit 1 ;;
esac
