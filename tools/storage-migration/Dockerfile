# Herramienta de UN SOLO USO: migra el storage de MinIO a un Railway Storage
# Bucket, comprime los videos de la home y genera sus miniaturas WebP.
# Se despliega como servicio temporal en Railway (red privada hacia MinIO) y
# se borra cuando termina. Ver README.md.
FROM alpine:3.20
RUN apk add --no-cache bash ffmpeg rclone postgresql16-client jq coreutils
COPY migrate.sh /migrate.sh
RUN chmod +x /migrate.sh
CMD ["/migrate.sh"]
