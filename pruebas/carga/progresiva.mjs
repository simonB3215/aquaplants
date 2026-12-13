// Retroalimentación ES3: carga PROGRESIVA y PROLONGADA para encontrar el límite de capacidad.
// Etapas con más AquaBrain virtuales (1 lote de 5 lecturas cada 10 s c/u, como el equipo real),
// ESTAPA_S segundos cada una. Cada 5 s mide la CPU y memoria del proceso de la API, las
// conexiones a PostgreSQL y la cola de trabajo (outbox) pendiente. Una etapa supera el límite
// si el p95 > 1 s o más del 1 % de las solicitudes falla. Pensado para el CI (base de pruebas
// local), NO contra producción. Uso:
//   API_URL=http://localhost:3000/api/v1 DB_URL=postgres://... API_PID=1234 node pruebas/carga/progresiva.mjs
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const pg = createRequire(path.join(raiz, 'packages/backend/package.json'))('pg');
const API = process.env.API_URL ?? 'http://localhost:3000/api/v1';
const ETAPAS = (process.env.ETAPAS ?? '10,25,50,100,200,400,600,800,1200').split(',').map(Number);
const ETAPA_S = Number(process.env.ETAPA_S ?? 300);
const PERFIL = process.env.PERFIL ?? 'sin límite';
const PID = process.env.API_PID ? Number(process.env.API_PID) : null;
const SALIDA = process.env.SALIDA ?? path.join(raiz, 'docs/evidencias/carga-progresiva.json');
const TORRE = 'Carga progresiva (temporal)';

const db = new pg.Client({ connectionString: process.env.DB_URL });
await db.connect();

// --- dispositivos temporales (los necesarios para la etapa más grande)
const N = Math.max(...ETAPAS);
await db.query('BEGIN');
const inst = (await db.query(`INSERT INTO instalacion (nombre, tipo, ubicacion) VALUES ($1,'aeroponica','Prueba de carga') RETURNING id_instalacion`, [TORRE])).rows[0].id_instalacion;
const tipos = (await db.query(`SELECT id_tipo_variable, clave FROM tipo_variable WHERE clave IN ('ph','ce','temperatura','nivel','caudal') ORDER BY id_tipo_variable`)).rows;
const equipos = [];
for (let i = 1; i <= N; i++) {
  const token = randomBytes(32).toString('base64url');
  const d = (await db.query(`INSERT INTO dispositivo (id_instalacion, nombre, credencial_hash, intervalo_muestreo_s) VALUES ($1,$2,$3,10) RETURNING id_dispositivo`, [inst, `Carga-${i}`, createHash('sha256').update(token, 'utf8').digest('hex')])).rows[0].id_dispositivo;
  const sensores = [];
  for (const t of tipos) sensores.push({ clave: t.clave, id: (await db.query(`INSERT INTO sensor (id_dispositivo, id_tipo_variable) VALUES ($1,$2) RETURNING id_sensor`, [d, t.id_tipo_variable])).rows[0].id_sensor });
  equipos.push({ id: d, token, sensores });
}
await db.query('COMMIT');

// --- métricas del proceso de la API (Linux /proc) y de la base
const HZ = 100;
let cpuPrev = null;
function procesoApi() {
  if (!PID) return {};
  try {
    const stat = fs.readFileSync(`/proc/${PID}/stat`, 'utf8').split(') ')[1].split(' ');
    const ticks = Number(stat[11]) + Number(stat[12]);
    const ahora = performance.now();
    const rss = Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${PID}/status`, 'utf8'))[1]) / 1024;
    let cpu = null;
    if (cpuPrev) cpu = ((ticks - cpuPrev.ticks) / HZ / ((ahora - cpuPrev.t) / 1000)) * 100;
    cpuPrev = { ticks, t: ahora };
    return { cpu_pct: cpu, rss_mb: rss };
  } catch {
    return { caido: true };
  }
}
async function base() {
  const r = await db.query(`SELECT (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database())::int AS conexiones,
                                   (SELECT count(*) FROM outbox_evaluacion WHERE procesado_en IS NULL AND NOT cuarentena)::int AS outbox`);
  return r.rows[0];
}

// --- una etapa
/** Valores típicos por variable, dentro de los rangos físicos. */
const VALOR = { ph: 6, ce: 1.2, temperatura: 21, nivel: 80, caudal: 4 };
let seq = 0;
/** Primer cuerpo de respuesta por cada código distinto de 201 (diagnóstico). */
const ejemplosError = {};
async function etapa(n) {
  const lat = [];
  const estados = {};
  let errRed = 0;
  const muestras = [];
  const fin = Date.now() + ETAPA_S * 1000;
  procesoApi();
  const vigia = setInterval(async () => {
    const m = { t: Math.round((Date.now() - (fin - ETAPA_S * 1000)) / 1000), ...procesoApi(), ...(await base().catch(() => ({}))) };
    muestras.push(m);
  }, 5000);
  async function ciclo(d) {
    await new Promise((r) => setTimeout(r, Math.random() * 10000));
    while (Date.now() < fin) {
      const t0 = Date.now();
      const ts = new Date();
      ts.setUTCMilliseconds(seq++ % 1000);
      const lote = { id_lote: randomUUID(), id_dispositivo: d.id, lecturas: d.sensores.map((x) => ({ id_sensor: x.id, ts: ts.toISOString(), valor: VALOR[x.clave] + Math.random() * 0.1 })), meta: { firmware: 'carga-progresiva', rssi_dbm: -60 } };
      const p0 = performance.now();
      try {
        const r = await fetch(`${API}/telemetria`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${d.token}` }, body: JSON.stringify(lote), signal: AbortSignal.timeout(30000) });
        const cuerpo = await r.text();
        if (r.status !== 201 && !ejemplosError[r.status]) ejemplosError[r.status] = cuerpo.slice(0, 300);
        lat.push(performance.now() - p0);
        estados[r.status] = (estados[r.status] ?? 0) + 1;
      } catch (e) {
        errRed++;
        if (!ejemplosError.red) ejemplosError.red = String(e?.cause?.code ?? e?.message ?? e);
      }
      await new Promise((r) => setTimeout(r, Math.max(0, 10000 - (Date.now() - t0))));
    }
  }
  await Promise.all(equipos.slice(0, n).map(ciclo));
  clearInterval(vigia);
  const s = [...lat].sort((a, b) => a - b);
  const p = (q) => Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0);
  const total = lat.length + errRed;
  const fallidas = errRed + Object.entries(estados).filter(([k]) => k !== '201').reduce((a, [, v]) => a + v, 0);
  const vals = (k) => muestras.map((m) => m[k]).filter((x) => typeof x === 'number');
  const prom = (a) => (a.length ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10 : null);
  const r = {
    dispositivos: n,
    solicitudes: total,
    por_segundo: Math.round((total / ETAPA_S) * 100) / 100,
    estados,
    errores_red: errRed,
    fallidas_pct: total ? Math.round((fallidas / total) * 10000) / 100 : 0,
    latencia_ms: { p50: p(0.5), p95: p(0.95), p99: p(0.99), max: Math.round(s.at(-1) ?? 0) },
    cpu_pct: { media: prom(vals('cpu_pct')), max: vals('cpu_pct').length ? Math.round(Math.max(...vals('cpu_pct'))) : null },
    memoria_mb: { media: prom(vals('rss_mb')), max: vals('rss_mb').length ? Math.round(Math.max(...vals('rss_mb'))) : null },
    conexiones_pg_max: vals('conexiones').length ? Math.max(...vals('conexiones')) : null,
    outbox_pendiente_max: vals('outbox').length ? Math.max(...vals('outbox')) : null,
    api_caida: muestras.some((m) => m.caido),
  };
  r.dentro_del_limite = r.latencia_ms.p95 <= 1000 && r.fallidas_pct <= 1 && !r.api_caida;
  return r;
}

const inicio = new Date();
const resultados = [];
for (const n of ETAPAS) {
  console.log(`Etapa ${n} dispositivos × ${ETAPA_S} s…`);
  const r = await etapa(n);
  console.log(JSON.stringify(r));
  resultados.push(r);
  if (r.api_caida || r.fallidas_pct === 100) break;
}
// Espera a que el worker vacíe la cola y comprueba consistencia: cada lote 201 quedó en PostgreSQL.
let pendiente = 0;
for (let i = 0; i < 60; i++) {
  pendiente = (await base()).outbox;
  if (!pendiente) break;
  await new Promise((r) => setTimeout(r, 5000));
}
const enBase = (await db.query(`SELECT count(*)::int AS n FROM lote_ingesta l JOIN dispositivo d ON d.id_dispositivo = l.id_dispositivo WHERE d.id_instalacion = $1`, [inst])).rows[0].n;
const aceptados = resultados.reduce((a, r) => a + (r.estados['201'] ?? 0), 0);
const ultimoOk = [...resultados].reverse().find((r) => r.dentro_del_limite);
const primeroMal = resultados.find((r) => !r.dentro_del_limite);
const resumen = {
  perfil: PERFIL,
  ejecutado_en: inicio.toISOString(),
  duracion_total_min: Math.round(((Date.now() - inicio.getTime()) / 60000) * 10) / 10,
  etapa_s: ETAPA_S,
  criterio: 'p95 ≤ 1000 ms y ≤ 1 % de solicitudes fallidas',
  capacidad: ultimoOk ? `${ultimoOk.dispositivos} dispositivos (${ultimoOk.por_segundo} lotes/s)` : 'ninguna etapa dentro del límite',
  limite_superado_en: primeroMal ? `${primeroMal.dispositivos} dispositivos` : `no se alcanzó con ${Math.max(...ETAPAS)} dispositivos`,
  ejemplos_error: ejemplosError,
  consistencia: { lotes_201: aceptados, lotes_en_postgresql: enBase, outbox_pendiente_final: pendiente, ok: aceptados === enBase && pendiente === 0 },
  etapas: resultados,
};
fs.mkdirSync(path.dirname(SALIDA), { recursive: true });
fs.writeFileSync(SALIDA, JSON.stringify(resumen, null, 2));
console.log(JSON.stringify(resumen, null, 2));
await db.end();
