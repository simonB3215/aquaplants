import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { DB_URL } from './entorno.js';

/**
 * Retroalimentación ES3: EXPLAIN ANALYZE antes y después de los índices, con 30 días
 * completos de mediciones (1 lectura/min × 8 sensores = 345.600 filas). Se usan dos tablas
 * temporales con las mismas columnas que `medicion`, como en Supabase (sin TimescaleDB):
 *   · «sin índices»: sin clave primaria ni índices;
 *   · «con índices»: los de la migración 001 (PK, UNIQUE (id_sensor, ts), índice (id_sensor, ts DESC) INCLUDE (valor) y BRIN (ts)).
 * Las consultas son las de HistoricoService. Deja planes y tiempos en docs/evidencias/explain-indices.json.
 * Prueba de integración (PostgreSQL real): se ejecuta en el CI.
 */
const DIAS = 30;
const SENSORES = 8;
const CONSULTAS: { nombre: string; sql: string; params: unknown[] }[] = [
  {
    nombre: 'Histórico crudo de 1 sensor, últimas 24 h',
    sql: `SELECT ts AS t, valor AS v FROM {T} WHERE id_sensor = ANY($1::int[]) AND ts BETWEEN $2 AND $3 ORDER BY ts LIMIT 5000`,
    params: [[3], 'fin-1d', 'fin'],
  },
  {
    nombre: 'Histórico agregado por hora de 1 sensor, 30 días',
    sql: `SELECT date_bin(make_interval(secs => 3600), ts, TIMESTAMPTZ '2000-01-01') AS t, avg(valor), min(valor), max(valor), count(*)
            FROM {T} WHERE id_sensor = ANY($1::int[]) AND ts BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 1`,
    params: [[3], 'inicio', 'fin'],
  },
  {
    nombre: 'Comparar 4 sensores por hora, 7 días',
    sql: `SELECT date_bin(make_interval(secs => 3600), ts, TIMESTAMPTZ '2000-01-01') AS t, avg(valor), count(*)
            FROM {T} WHERE id_sensor = ANY($1::int[]) AND ts BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 1`,
    params: [[1, 2, 3, 4], 'fin-7d', 'fin'],
  },
  {
    nombre: 'Detección de huecos de 1 sensor, 30 días',
    sql: `SELECT prev, ts FROM (SELECT ts, lag(ts) OVER (ORDER BY ts) AS prev FROM {T} WHERE id_sensor = $1 AND ts BETWEEN $2 AND $3) x
           WHERE prev IS NOT NULL AND ts - prev > interval '3 minutes' ORDER BY ts LIMIT 200`,
    params: [3, 'inicio', 'fin'],
  },
  {
    nombre: 'Última lectura de cada sensor (estado actual)',
    sql: `SELECT s.id, m.ts, m.valor FROM unnest($1::int[]) s(id) CROSS JOIN LATERAL (SELECT ts, valor FROM {T} WHERE id_sensor = s.id ORDER BY ts DESC LIMIT 1) m`,
    params: [[1, 2, 3, 4, 5, 6, 7, 8]],
  },
];

let c: pg.Client;
const fin = new Date('2026-12-01T00:00:00Z');
const valor = (p: unknown) =>
  p === 'fin' ? fin : p === 'inicio' ? new Date(fin.getTime() - DIAS * 86400_000) : p === 'fin-1d' ? new Date(fin.getTime() - 86400_000) : p === 'fin-7d' ? new Date(fin.getTime() - 7 * 86400_000) : p;

beforeAll(async () => {
  c = new pg.Client({ connectionString: DB_URL });
  await c.connect();
  for (const t of ['medicion_sin_indices', 'medicion_con_indices']) {
    await c.query(`DROP TABLE IF EXISTS ${t}`);
    await c.query(`CREATE TABLE ${t} (id_medicion bigserial NOT NULL, ts timestamptz NOT NULL, id_sensor integer NOT NULL, valor double precision NOT NULL, id_lote uuid NOT NULL)`);
    await c.query(
      `INSERT INTO ${t} (ts, id_sensor, valor, id_lote)
       SELECT $1::timestamptz - make_interval(mins => m), s, 20 + 5 * sin(m / 60.0) + s, gen_random_uuid()
         FROM generate_series(0, $2 * 1440 - 1) m, generate_series(1, $3) s`,
      [fin, DIAS, SENSORES],
    );
  }
  await c.query(`ALTER TABLE medicion_con_indices ADD PRIMARY KEY (id_medicion, ts), ADD CONSTRAINT mci_sensor_ts_uq UNIQUE (id_sensor, ts)`);
  await c.query(`CREATE INDEX mci_sensor_ts_idx ON medicion_con_indices (id_sensor, ts DESC) INCLUDE (valor)`);
  await c.query(`CREATE INDEX mci_ts_brin ON medicion_con_indices USING brin (ts)`);
  await c.query(`VACUUM ANALYZE medicion_sin_indices`);
  await c.query(`VACUUM ANALYZE medicion_con_indices`);
}, 180_000);

afterAll(async () => {
  await c.query(`DROP TABLE IF EXISTS medicion_sin_indices, medicion_con_indices`);
  await c.end();
});

/** Mediana de 5 ejecuciones (la primera calienta la caché y se descarta). */
async function medir(sql: string, params: unknown[]) {
  const tiempos: number[] = [];
  let plan = '';
  for (let i = 0; i < 6; i++) {
    const r = await c.query<{ 'QUERY PLAN': { Plan: Record<string, unknown>; 'Execution Time': number }[] }>(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`, params.map(valor));
    const p = r.rows[0]['QUERY PLAN'][0];
    if (i > 0) tiempos.push(p['Execution Time']);
    plan = JSON.stringify(p.Plan);
  }
  tiempos.sort((a, b) => a - b);
  const nodos = [...plan.matchAll(/"Node Type":"([^"]+)"/g)].map((m) => m[1]);
  const indices = [...new Set([...plan.matchAll(/"Index Name":"([^"]+)"/g)].map((m) => m[1]))];
  return { ms: Math.round(tiempos[2] * 100) / 100, nodos: [...new Set(nodos)], indices };
}

test('30 días de mediciones: con índices cada consulta usa un índice y es más rápida', async () => {
  const n = await c.query<{ n: string }>(`SELECT count(*) AS n FROM medicion_con_indices`);
  expect(Number(n.rows[0].n)).toBe(DIAS * 1440 * SENSORES);
  const filas = [];
  for (const q of CONSULTAS) {
    const antes = await medir(q.sql.replaceAll('{T}', 'medicion_sin_indices'), q.params);
    const despues = await medir(q.sql.replaceAll('{T}', 'medicion_con_indices'), q.params);
    filas.push({ consulta: q.nombre, sin_indices: antes, con_indices: despues, mejora: `${Math.round((antes.ms / Math.max(despues.ms, 0.01)) * 10) / 10}×` });
    expect(antes.indices).toHaveLength(0);
    expect(despues.indices.length).toBeGreaterThan(0);
    expect(despues.ms).toBeLessThan(antes.ms);
  }
  const version = (await c.query<{ v: string }>(`SHOW server_version`)).rows[0].v;
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../docs/evidencias');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'explain-indices.json'),
    JSON.stringify({ ejecutado_en: new Date().toISOString(), postgresql: version, filas_por_tabla: DIAS * 1440 * SENSORES, periodo: `${DIAS} días, 1 lectura/min, ${SENSORES} sensores`, resultados: filas }, null, 2),
  );
  console.table(filas.map((f) => ({ consulta: f.consulta, 'sin índices (ms)': f.sin_indices.ms, 'con índices (ms)': f.con_indices.ms, mejora: f.mejora, índice: f.con_indices.indices.join(', ') })));
}, 300_000);
