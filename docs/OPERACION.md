# Operación: continuidad, monitoreo y ambientes

> Retroalimentación de la Evaluación 3, fase 3. Solo documentación: por decisión del usuario **no se ejecutan pruebas sobre las bases reales** (Supabase, Neon) ni respaldos propios (D-26b). Lo que aquí se propone y no está implementado queda como recomendación con responsable, plazo e indicador.

## 1. Componentes en producción

| Componente | Servicio | Plan | Qué guarda o hace |
|---|---|---|---|
| Web (PWA) | Vercel | Hobby (gratis) | Interfaz; reenvía `/api` a Render |
| API + worker | Render `aquaplants-api` | Free (0,1 CPU, 512 MB) | Ingesta, alertas, informes; el worker corre dentro de la API (`WORKER_EN_API=true`) |
| Simulador | Render `aquaplants-simulador` | Free | AquaBrain virtuales de la demostración |
| Base principal | Supabase (PostgreSQL 17) | Free | Usuarios, torres, mediciones (30 días), alertas, auditoría, cola de evaluación |
| Mensajes originales | Neon (PostgreSQL) | Free | Payload crudo de cada lote (90 días) y detalle de eventos |

## 2. RPO y RTO

**RPO** (Recovery Point Objective): cuántos datos se pueden perder como máximo. **RTO** (Recovery Time Objective): cuánto tiempo puede estar el servicio sin funcionar.

| Almacenamiento / falla | Situación actual (medida o según el diseño) | Objetivo propuesto |
|---|---|---|
| **Supabase**: caída temporal (minutos u horas) | **RPO 0 para mediciones**: el AquaBrain guarda los lotes en su cola local y los reenvía con el mismo `id_lote` (la API descarta duplicados, CP-08). Cola del simulador: 512 KB, del orden de 2 horas de lecturas cada 10 s; si se llena se descartan las más antiguas y queda registrado el periodo perdido. RTO = lo que tarde el proveedor | RPO 0 · RTO 1 h |
| **Supabase**: pérdida total del proyecto (borrado, corrupción) | Sin respaldo propio (D-26b, decisión del usuario). El plan gratuito no ofrece copias descargables: **RPO y RTO no acotados** | **RPO 24 h · RTO 4 h** con `pg_dump` diario cifrado fuera de Supabase y restauración de prueba mensual |
| **Neon**: caída temporal | La API responde 503 y **no guarda nada en Supabase** (el payload se guarda primero, sección 3.2 del diseño); el AquaBrain reintenta con espera creciente. **RPO 0** mientras alcance la cola del equipo. `/health` muestra el almacén como `caido` | RPO 0 · RTO 1 h |
| **Neon**: pérdida total | Se pierden los mensajes originales (90 días), pero las mediciones ya procesadas siguen en Supabase. Historial de restauración del plan gratuito: limitado a horas | RPO 24 h · RTO 8 h (menos crítico que Supabase) |
| **Render** (API) caída o dormida | Los equipos reintentan; nada se pierde mientras alcance su cola. Despertar desde reposo: 30–60 s. RTO = redespliegue (≈ 5 min) | RPO 0 · RTO 15 min |
| **Caída simultánea de Supabase, Neon y Render** | Igual que la caída de Render: la ingesta se detiene en el borde; cada AquaBrain acumula en su cola y, al volver los tres servicios, envía lo pendiente (lotes marcados como «recuperados» en Continuidad). El RPO pasa a ser > 0 solo si la caída dura más que la capacidad de la cola | RPO 0 hasta 2 h de caída · RTO = el del último servicio en volver |

Consistencia Supabase ↔ Neon: la **reconciliación** del worker (cada 5 min, `WORKER_RECONCILIAR_CADA_S`) busca mensajes de Neon que quedaron «recibido» por más de 2 min y los reprocesa; si ya estaban en Supabase solo los marca como procesados. La prueba de carga (fase 2) confirmó que cada lote aceptado (201) quedó en PostgreSQL: 101.549 = 101.549.

## 3. Disponibilidad con el plan gratuito de Render

| Restricción | Efecto | Medida actual | Recomendación |
|---|---|---|---|
| El servicio se duerme tras 15 min sin tráfico entrante | Primera solicitud tarda 30–60 s | Con un AquaBrain real enviando cada 10 s la API **nunca se duerme**. Para demostraciones sin equipos: flujo manual «Mantener despierto» (llama a `/health` cada 10 min durante N horas) | No depender de tareas programadas: plan pagado de Render (sin reposo) para producción real |
| 0,1 CPU y 512 MB | Capacidad medida: **600 equipos** (p95 775 ms); en 800 la CPU llega al tope y aparecen 503 | Suficiente para la escala del proyecto (1 AquaBrain por torre) | Si se superan ~400 equipos, separar el worker (`WORKER_EN_API=false`) en otro servicio |
| Horas gratuitas mensuales limitadas por cuenta (dos servicios encendidos todo el mes las superan) | Render puede suspender los servicios hasta el mes siguiente | El simulador solo se mantiene despierto durante las presentaciones | Plan pagado para la API; el simulador no es necesario con equipos reales |
| Supabase gratis pausa el proyecto tras días sin actividad | La API responde 503 hasta reactivarlo (ocurrió el 2026-12-13) | Reactivación manual desde el panel de Supabase | Plan pagado o actividad real continua (equipos enviando) |

## 4. Monitoreo

| Qué se vigila | Dónde se ve hoy | Umbral de alerta propuesto | Acción |
|---|---|---|---|
| Disponibilidad de API, Supabase y Neon | `GET /api/v1/health` (200 ok / 503 degradado, por componente) | 2 respuestas no-200 seguidas | Revisar el proveedor caído; si Supabase está pausado, reactivarlo |
| Cola de trabajo pendiente | `/health` → `outbox.pendientes` y `outbox.cuarentena` | pendientes > 500 durante 10 min, o cuarentena > 0 | Revisar el worker (registros de Render); alertas atrasadas |
| Errores de ingesta | Pantalla **Continuidad**: descartes, intentos rechazados, relojes desfasados, lotes recuperados y duplicados (24 h) | cualquier `datos_descartados` o `intento_rechazado` | Revisar el equipo o su credencial |
| Equipos sin señal | Continuidad y alerta «sin señal» (3 intervalos sin reportar, RN-04) con correo | automático | Encargado revisa la torre |
| CPU y memoria de la API | Panel de Render → Metrics | CPU > 80 % de la cuota sostenida 10 min, RAM > 400 MB | Escalar plan o separar el worker |
| Conexiones a la base | Panel de Supabase → Reports / `pg_stat_activity` | > 80 % del máximo del pooler | Revisar fugas o bajar el pool |

**Pendiente (recomendación):** un monitor externo de disponibilidad (por ejemplo un servicio de *uptime* gratuito) que consulte `/health` cada 5 min y avise por correo. No se activó porque cada consulta mantiene despierta la API y consulta la base; queda a decisión del equipo.

## 5. Ambientes

| Ambiente | Dónde | Base de datos | Datos | Quién lo usa |
|---|---|---|---|---|
| **Desarrollo** | PC de cada integrante (`npm run dev`) | PostgreSQL local o API simulada | Ficticios (`seed`) | Desarrolladores |
| **Pruebas** | GitHub Actions (CI en cada cambio; carga y ZAP a mano) | PostgreSQL y MongoDB **temporales** creados para la ejecución y destruidos al terminar | Ficticios, generados por las pruebas | Automático |
| **Producción** | Vercel + Render + Supabase + Neon | Supabase y Neon | Reales (y la demostración, `DEMO_MODE`) | Usuarios |

Reglas:
1. **Ninguna prueba automática ni manual se ejecuta contra Supabase o Neon** (decisión del usuario, 2026-12-13). Las pruebas de carga, OWASP ZAP activo e integración usan solo bases temporales del CI.
2. Las migraciones se prueban primero en el CI (base limpia) y solo después, con aprobación, se aplican en Supabase.
3. Las versiones de vista previa de Vercel (ramas) están protegidas con inicio de sesión de Vercel y no reciben usuarios.
4. Los secretos de producción viven solo en Render y Vercel; nunca en el repositorio.

**Divergencia a corregir antes de usar con clientes reales:** hoy producción corre con `NODE_ENV=development` y `DEMO_MODE=true` (datos de demostración mezclados con los reales) y la API se conecta con el usuario administrador de la base en vez de `app_rw`. Recomendado: un proyecto Supabase aparte para la demostración y producción con `NODE_ENV=production`, `DEMO_MODE=false` y `app_rw`.

## 6. Recomendaciones con responsable, plazo e indicador

| # | Recomendación | Responsable | Plazo | Indicador de cumplimiento | Criterio de aceptación |
|---|---|---|---|---|---|
| 1 | Respaldo diario cifrado (`pg_dump` de Supabase y Neon) en almacenamiento externo | Administrador del sistema | Antes de operar con clientes reales | % de días con respaldo exitoso | ≥ 99 % en 30 días; aviso `respaldo_fallido` por correo |
| 2 | Restauración de prueba mensual en una base aparte | Administrador del sistema | Mensual desde la recomendación 1 | Restauraciones exitosas / programadas | Conteos de filas iguales al origen; tiempo ≤ RTO |
| 3 | Monitor externo de `/health` | Administrador del sistema | 1 semana | Alertas recibidas / caídas reales | Aviso en ≤ 10 min de cada caída |
| 4 | API en plan pagado (sin reposo) | Jefe de proyecto | Antes de operar con clientes reales | Disponibilidad mensual | ≥ 99,5 % |
| 5 | Separar demostración y producción; API con `app_rw` | Desarrollador backend | 2 semanas | Ambientes separados y rol en uso | `DEMO_MODE=false` en producción; la API no usa el usuario administrador |
| 6 | Worker en servicio aparte si se superan 400 equipos | Desarrollador backend | Cuando se alcancen 400 equipos | `outbox.pendientes` | < 100 sostenido con la carga real |
