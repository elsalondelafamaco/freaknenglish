# Migración de storage: MinIO → Railway Storage Bucket

Herramienta de **un solo uso**. Se despliega como servicio temporal en Railway
(para llegar a MinIO por la red privada), corre y termina. Después se borra el
servicio.

- `MODE=copy`: copia todo el bucket, guarda los originales de los videos de la
  home en `originals/`, los recomprime a 720p (H.264, `faststart`) y genera
  miniaturas WebP en el slot de imagen de cada video que no tenga foto propia.
  No toca la base ni el sitio.
- `MODE=finalize`: después de apuntar el backend al bucket nuevo, copia lo que
  se haya subido entretanto, reescribe en la base las URLs viejas de MinIO a la
  nueva base (`/api/v1/files`) y registra las miniaturas en el contenido de la
  home.
- `MODE=report`: solo cuenta URLs viejas en la base.

Variables: ver la cabecera de `migrate.sh`.
