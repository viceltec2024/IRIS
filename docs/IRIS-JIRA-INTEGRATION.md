# IRIS Jira Integration — Fase 1 (solo lectura)

Estado: **Fase 1 implementada en la rama `feat/iris-jira-phase1-readonly`**.
No desplegada. No fusionada. La escritura en Jira está desactivada.

## Qué hace la Fase 1

- Lee proyectos e incidencias de Jira Cloud con la API REST oficial v3.
- Muestra la sección **Project Management** del dashboard (`#projects`):
  - Progreso por proyecto.
  - Tareas pendientes, atrasadas y completadas.
  - Bugs abiertos y críticos.
  - Responsables, fechas límite, prioridades y estados.
- Sincroniza **solo con el botón "Sincronizar"**. No hay cron.
- Genera un resumen en texto (`coreBrief`) que hoy **solo llega al panel**.
  Conectarlo a Ask IRIS en el servidor modifica un flujo existente y queda
  pendiente de aprobación.
- El Coordinator clasifica como `project` solo las preguntas que mencionan
  Jira, o proyectos junto a una palabra de estado. Se evalúa al final, así
  que no reenruta consultas que antes iban a voz, misión, creador, proveedor
  o edición.

Lo que **no** hace: crear, editar, eliminar, comentar, asignar ni mover
incidencias. La API responde `403` y audita `JIRA_WRITE_DENIED` ante
cualquiera de esas acciones, aunque `IRIS_JIRA_WRITE_ENABLED` no sea `0`.

## Archivos

| Archivo | Función |
|---|---|
| `lib/iris-jira-core.ts` | Núcleo puro: configuración, permisos, JQL, mapeo, Guardian, resumen, caché, redacción de secretos, errores |
| `lib/iris-jira-client.ts` | Cliente REST GET-only con rutas permitidas, timeout y reintento ante 429 |
| `lib/iris-jira-service.ts` | Servicio con dependencias inyectadas: permisos, vinculación por organización, auditoría y caché |
| `app/api/iris-jira/route.ts` | `GET` (panel) y `POST {action:"sync"}`; cualquier escritura devuelve 403 |
| `app/dashboard/iris-jira-panel.tsx` | Panel Project Management (no maneja credenciales) |
| `tests/iris-jira.test.mjs` | Pruebas unitarias |
| `tests/iris-jira-integration.test.mjs` | Pruebas de integración con un Jira simulado y dos organizaciones |

Cambios aditivos en módulos existentes:

- `lib/iris-tool-acl.ts`:
  - Nueva herramienta `jira_read`, que no se concede por defecto a los agentes.
  - `jira_edit_issue`, `jira_delete_issue` y `jira_transition_issue` pasan a prohibidas.
- `lib/iris-coordinator.ts`: nueva tarea `project`.
- `lib/iris-memory.ts`: nuevos tipos `project_reference` y `decision`.
- `app/dashboard/security-operations.tsx`: nueva sección `projects`.
- `app/globals.css`: estilos `.jira-*`.

Sin migraciones en la Fase 1. La caché vive en `app_settings`, bajo la
clave `iris_jira_cache:org:<organizationId>`, y se escribe con el CAS
existente (`iris-settings-cas`). Las tablas propias de Jira se crearán
cuando haga falta (Fase 2: propuestas pendientes de aprobación).

## Variables de entorno (solo backend)

Configúralas en las variables seguras de ChatGPT Sites / Cloudflare.
Nunca en el frontend, en `.env.example` con valores, ni en el repositorio.

| Variable | Obligatoria | Descripción |
|---|---|---|
| `JIRA_SITE_URL` | Sí | `https://example.atlassian.net`. Solo se usa para enlaces `/browse/KEY` |
| `JIRA_CLOUD_ID` | Sí | UUID del sitio: `https://example.atlassian.net/_edge/tenant_info` |
| `JIRA_AUTH_SCHEME` | No | `basic` (correo:token, por defecto) o `bearer` (token de cuenta de servicio) |
| `JIRA_EMAIL` | Con `basic` | Correo de la cuenta de servicio |
| `JIRA_API_TOKEN` | Sí | API token **con scopes** |
| `JIRA_ORG_ID` | Sí | ID de la única organización IRIS vinculada |
| `JIRA_PROJECT_ALLOWLIST` | Sí | Claves permitidas, separadas por comas (`IRIS,OPS`) |
| `JIRA_MAX_ISSUES` | No | 500 por defecto, con un tope de 1000 |
| `JIRA_TIMEZONE` | No | Zona IANA del sitio para decidir vencimientos (UTC por defecto; si no es válida, se usa UTC y se avisa) |
| `IRIS_JIRA_WRITE_ENABLED` | — | Debe ser `0`. La Fase 1 lo ignora |

Si falta o no es válida cualquier variable obligatoria:

- La conexión queda **pendiente**.
- El panel lista los **nombres** de las variables, nunca sus valores.
- No se hace ninguna llamada a Jira.

IRIS no asume ningún identificador de organización ni ninguna clave de proyecto.

## Configuración en Atlassian (mínimo privilegio)

1. Crea una **cuenta de servicio** en admin.atlassian.com y dale acceso a Jira.
2. En Jira, concede a esa cuenta solo **Browse Projects** en los proyectos de
   `JIRA_PROJECT_ALLOWLIST`. No le des Create, Edit, Delete ni Transition.
3. Genera un **API token con scopes**:
   - `read:jira-work` (incidencias, proyectos, búsqueda JQL).
   - `read:jira-user` (nombre visible del responsable).
   - **No** añadas `write:jira-work`.
4. Obtén el Cloud ID en `https://example.atlassian.net/_edge/tenant_info`.
5. Copia los valores a las variables del backend.

Los tokens con scopes solo funcionan contra la pasarela
`https://api.atlassian.com/ex/jira/{cloudId}`. Por eso el cliente nunca llama
directamente a `example.atlassian.net`.

Esquemas de autenticación:
- `basic` (correo:token) es el habitual con tokens con scopes.
- `bearer` corresponde a la guía de Atlassian para cuentas de servicio
  (`Authorization: Bearer <token>` contra la pasarela):
  https://support.atlassian.com/user-management/docs/manage-api-tokens-for-service-accounts/

## Permisos (por organización)

| Rol | Ver panel | Sincronizar | Proponer (Fase 2) | Aprobar escritura (Fase 2) |
|---|---|---|---|---|
| VIEWER | Sí | No | No | No |
| OPERATOR | Sí | Sí | Sí | No |
| ADMIN | Sí | Sí | Sí | Sí |
| OWNER | Sí | Sí | Sí | Sí |

En la Fase 1 las columnas de la Fase 2 devuelven `write_disabled_phase1`
para todos los roles.

Otra organización distinta de `JIRA_ORG_ID` recibe una respuesta mínima
`{status:"not_linked", phase, readOnly, writeEnabled, message}`:

- No ve sitio, claves de proyecto, esquema, avisos ni datos.
- No puede sincronizar.
- No genera tráfico a Jira.

En estado **pendiente**, los nombres de las variables que faltan solo los ven
OWNER/ADMIN de la organización a la que apunta `JIRA_ORG_ID`. Si no hay
vinculación, ningún cliente ve la configuración de la plataforma.

## Controles de seguridad

- **Solo lectura por diseño:**
  - El cliente solo tiene métodos GET, con `redirect: "manual"`, que es lo
    que admite Cloudflare Workers. Cualquier 3xx u `opaqueredirect` se trata
    como petición bloqueada, así que el token nunca viaja a otro host.
  - Las rutas permitidas son `/rest/api/3/myself`, `/rest/api/3/project/{KEY}` y `/rest/api/3/search/jql`.
  - Usa `redirect: "error"` y comprueba que el host sea `api.atlassian.com`.
- **JQL sin inyección:** solo se usan claves validadas con `^[A-Z][A-Z0-9_]{1,19}$`, entre comillas.
- **Lista permitida doble:** una vez en la JQL y otra al mapear cada incidencia. Lo que llega fuera de la lista se descarta y se cuenta (`skippedOutsideAllowlist`).
- **Datos mínimos:** no se guardan descripciones, correos ni `accountId`; solo el nombre visible del responsable.
- **Guardian:** los títulos y los nombres pasan por `detectPromptInjection`. Si se detecta una inyección, el texto se sustituye por `[Texto retenido por Guardian]`.
- **Secretos:**
  - El token, la cabecera `Authorization`, el valor base64 y el correo de la cuenta de servicio se redactan.
  - Antes de responder, auditar o guardar la caché se ejecuta `assertNoJiraSecrets`.
  - Si se detectara un secreto, la respuesta se retiene con un 500 genérico.
- **Errores:** códigos propios (`auth_failed`, `forbidden`, `endpoint_removed`, `rate_limited`, etc.). Nunca se reenvía el cuerpo de error de Jira.
- **Límites:**
  - Vista: 60/min por usuario.
  - Sincronización: 6/min por organización. El permiso se comprueba antes,
    así que un VIEWER no consume el límite.
  - Denegaciones de escritura: 10/min por usuario, con un solo evento de
    auditoría por minuto al superarlo.
  - Paginación con un máximo de 20 páginas. Si se alcanza el límite o Jira
    repite el token, la sincronización se marca como truncada.
  - 429 de Jira: un reintento, con un máximo de 5 s de espera.
  - Timeout de 10 s por petición.

## Auditoría (`logAudit`, cadena de hashes, con `organizationId`)

| Acción | Resultado |
|---|---|
| `JIRA_DASHBOARD_VIEWED` | SUCCESS / DENIED (`org_not_linked`, `invalid_role`, `rate_limited`) |
| `JIRA_SYNC` | SUCCESS (incidencias, páginas, descartadas, retenidas por Guardian) / DENIED (`role_cannot_sync`, `config_pending`, `org_not_linked`, `org_suspended`, errores de Jira, `cache_conflict`, `cache_secret_guard`, `rate_limited`, `unexpected_error`) |
| `JIRA_WRITE_DENIED` | DENIED (`write_disabled_phase1`) |

## Cron: investigación (no activado)

- Cloudflare Workers admite Cron Triggers con un handler `scheduled()` y la
  configuración `triggers.crons` de Wrangler.
- `worker/index.ts` ya exporta un `scheduled()` que no hace nada.
- IRIS se despliega con ChatGPT Sites:
  - `.openai/hosting.json` solo declara `d1`, `project_id` y `r2`.
  - El repositorio no tiene `wrangler.jsonc`.
- **No está verificado** que Sites registre Cron Triggers. Esto coincide con
  `docs/IRIS-TICK-CRON-NOTE.md`.

Propuesta para verificarlo, solo con tu autorización y en un entorno que no sea producción:

1. Confirmar con la documentación de Sites si el hosting acepta un campo de
   triggers programados.
2. Si lo acepta, desplegar en staging un `scheduled()` que solo registre
   `JIRA_SCHEDULED_PROBE` en auditoría, sin llamar a Jira.
3. Verificar durante 24 h que los eventos llegan con la frecuencia esperada.
4. Solo entonces, conectar la sincronización programada. Debe reutilizar
   `syncJiraForOrg` con un actor de sistema, los mismos límites y la misma
   auditoría.

## Limitaciones conocidas

- "Completadas" cubre los últimos 90 días (`resolved >= -90d`). Las
  incidencias abiertas se incluyen siempre.
- La sincronización trae como máximo `JIRA_MAX_ISSUES`. Si se alcanza ese
  límite, el panel lo indica.
- Ask IRIS todavía no inyecta `coreBrief` en sus respuestas (ver arriba).
- **Validación con datos reales (30 nov 2026):**
  - Se leyó en solo lectura con el conector de Atlassian del propietario el proyecto `KAN`.
  - Las 3 incidencias se mapearon correctamente, sin `accountId` ni correos guardados.
  - Esos datos no se incluyen en el repositorio.
- Sin notificaciones push: las tareas atrasadas y los bugs críticos se ven en
  el panel. `owner_notifier` no tiene un canal de entrega real.
