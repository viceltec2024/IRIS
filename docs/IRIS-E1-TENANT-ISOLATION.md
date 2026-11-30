# IRIS E1 — Core Security Hardening (aislamiento multiempresa)

Estado: implementado en la rama `feat/e1-core-security-hardening`. No fusionado. No desplegado.

## Decisiones aprobadas (30 nov 2026)

1. **Break-glass:**
   - Lo aprueba el OWNER de la organización cliente.
   - Máximo 4 horas y solo lectura.
   - Motivo obligatorio (20 caracteres o más), alcance limitado al SOC de esa organización.
   - Auditado en la cadena de la organización afectada.
   - Revocación automática al caducar.
2. **Backfill:** asignación automática solo cuando es inequívoca (el propietario tiene una única membresía activa). Lo ambiguo queda pendiente y lo reclama un OWNER/ADMIN.
3. **ADMIN global:** sin acceso ordinario a datos de clientes. El acceso excepcional es break-glass con aprobación del cliente.
4. **Roles separados:** `PLATFORM_OWNER`/`PLATFORM_SUPPORT` frente a OWNER/ADMIN/OPERATOR/VIEWER de cada organización.

## Qué cambia

| Área | Antes | Ahora |
|---|---|---|
| Dispositivos, alertas, planes, aplicaciones, incidentes y acciones | Por `owner_email`; el ADMIN global veía y actuaba sobre todo | Por `organization_id` de la organización activa. Las filas legadas sin organización solo las ve su propietario |
| Acciones del SOC | El propietario o el ADMIN global | Matriz por rol de organización (`lib/iris-tenant-scope.ts`), validada en el servidor |
| Auditoría del dashboard | El ADMIN global veía todos los eventos | OWNER/ADMIN ven su organización; el resto, solo sus eventos |
| `/admin/users` (auditoría por usuario) | Todos los eventos | Solo eventos de plataforma (sin organización) |
| Ask IRIS y herramientas del agente | Todos los dispositivos para el ADMIN global | Solo la organización activa |
| Alertas nuevas del agente de Mac | Sin organización | Heredan la organización de su dispositivo |
| Dispositivos nuevos | Sin organización | Se crean en la organización activa |

**Sin cambios:**
- `logAudit` y `auditEventHash`: un test lo verifica byte a byte frente a `main`.
- Guardian, ACL de herramientas, contraseñas, passkeys, higiene de secretos y worker.
- Autenticación HMAC y nonces del agente.
- IRIS Chain, Honduras Coin.
- Cartera y compras: son **datos personales** de cada usuario, ligados a su cartera, no datos de la organización. Se evaluarán en la división Blockchain. En break-glass no se exponen.

## Migración `0013_e1_tenant_isolation`

Solo añade:
- 6 columnas `organization_id` (nullable).
- 6 índices.
- `platform_roles` y `platform_access_grants` (con `CHECK`: solo lectura, motivo, sin autoaprobación, aprobado ⇒ caducidad posterior).
- Un backfill inequívoco.

Los ADMIN globales activos pasan a `PLATFORM_OWNER`.

**No tiene triggers.** La propuesta está en `scripts/e1/0014_e1_integrity_triggers.proposed.sql`: no está en `drizzle/` y Sites no la aplica. Se verifica en el D1 de Miniflare con CI antes de decidir si se incorpora.

## Rutas nuevas

- `GET|POST /api/iris-platform-access`: solicitar (rol de plataforma), aprobar o denegar (OWNER de la organización, de 1 a 4 h) y revocar (el solicitante o el OWNER).
- `GET|POST /api/iris-tenant-claims`: listar los dispositivos propios sin organización y reclamarlos (OWNER/ADMIN, con `confirm: true`, irreversible).
- `GET /api/security-state?breakGlassOrg=<id>`: vista del SOC de solo lectura con un grant vigente. Cada acceso se audita (`BREAK_GLASS_ACCESS`).

## Eventos de auditoría nuevos

| Evento | Resultados |
|---|---|
| `BREAK_GLASS_REQUESTED` | SUCCESS / DENIED |
| `BREAK_GLASS_APPROVED` | SUCCESS |
| `BREAK_GLASS_DENIED` | SUCCESS |
| `BREAK_GLASS_DECIDED` | DENIED |
| `BREAK_GLASS_REVOKED` | SUCCESS / DENIED |
| `BREAK_GLASS_ACCESS` | SUCCESS / DENIED |
| `LEGACY_DATA_CLAIMED` | SUCCESS / DENIED |
| `TENANT_ACTION` | DENIED (rol, organización suspendida o break-glass de solo lectura) |

## Verificación

- `node --experimental-strip-types --test tests/*.mjs`, que incluye:
  - `iris-e1-tenant-scope`
  - `iris-e1-isolation-integration` (las 14 migraciones reales sobre SQLite)
  - `iris-e1-static-scope`
- CI, job `d1-migrations`:
  - `scripts/verify-d1-migrations.mjs` (migraciones y propuesta de triggers en el D1 de workerd).
  - `scripts/e1/db-local-ci.sh` (`npm run db:local`).
  - La evidencia se publica como el artefacto `e1-d1-evidence`.

## Reversión

| Nivel | Acción |
|---|---|
| R0 | Marcar un punto de D1 Time Travel antes de aplicar `0013` |
| R1 | Revertir el código. El código anterior ignora las columnas nuevas; lo cubre un test de compatibilidad |
| R2 | `DROP TRIGGER IF EXISTS` si se llegaran a incorporar los triggers |
| R3 | Exportar los grants y retirar las tablas de plataforma con una migración hacia delante. Las columnas no se eliminan |
| R4 | Restauración de Time Travel a R0 |
