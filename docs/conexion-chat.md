# Conexión del chat (MCP de solo lectura)

Le da a la plataforma de chat los datos que ya muestra el sitio: planes, precios, la promoción vigente y los horarios con cupo del One on One. No expone alumnos, profesores ni pagos, y no cambia nada: apartar y pagar sigue siendo en la página.

- Dirección: `POST {backend}/api/v1/mcp/chat`. MCP por HTTP, sin sesión, con respuesta JSON.
- Nace apagada. Sin `CHAT_MCP_KEYS` responde 404.

## Crear una clave

```sh
CLAVE=$(openssl rand -hex 32)
echo "Clave para la plataforma: $CLAVE"
echo "CHAT_MCP_KEYS=inboxcheckout:$(printf %s "$CLAVE" | sha256sum | cut -d' ' -f1)"
```

En el servidor se guarda solo la segunda línea, que es el hash. La clave se pega en la plataforma y no se escribe en ningún otro lado. Varias conexiones van separadas por comas, una clave para cada una. Para retirar una se borra su entrada y se reinicia.

En la plataforma, el dominio permitido para los enlaces es `freaknenglish.com`.

## Herramientas

| Nombre | Entrada | Qué da |
|---|---|---|
| `get_course_plans` | ninguna | Por plan: precio mensual en dólares y en pesos, `new_student_promotion` y `renewal_promotion` (o `null`) con el precio que queda y `ends_at` |
| `check_course_schedule` | `plan_id`, `slots?` | Sin `slots`, las horas con profesor para ese plan. Con `slots` («lunes 18:00, miércoles 18:00, viernes 18:00»), `available` y hasta 5 `alternatives` |

- Las horas son de Colombia. «A las 6», sin decir mañana o tarde, no se adivina: responde `invalid_input` con lo que falta.
- `held: false`: consultar no aparta el cupo.
- Los pesos son aproximados, porque el cobro usa el dólar del día. Si no hay dólar oficial, van en `null`.
- Las campañas que solo valen con su enlace, las programadas y las vencidas no salen.

La respuesta va en `structuredContent`: `{ ok: true, data, links }` o `{ ok: false, error: { code, message } }`, con `code` en `invalid_input`, `not_found` o `unavailable`. `message` se le puede decir a la persona.

## Seguridad

- Se guarda el hash de cada clave y se compara en tiempo constante.
- Rechaza navegadores (`Origin`), lotes, cuerpos de más de 16 KB y datos que no estén en la lista.
- Límite por clave: `CHAT_MCP_PER_MINUTE` (120). Se cuenta en cada instancia.
- La misma consulta se responde una sola vez cada 10 segundos.
- El registro guarda conexión, herramienta, resultado y duración. Nunca lo que se preguntó.
- Datos de un alumno: no están aquí. Necesitan comprobar quién pregunta y son otra entrega.

## Pruebas

`pnpm test` en `backend`. No usan base de datos ni salen a internet.
