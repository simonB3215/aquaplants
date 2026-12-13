import { jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { autorizado, FUNCIONALIDADES, ROLES, type Accion, type Funcionalidad, type Rol } from '@aquaplants/shared';
import { cargarConfig } from '../src/config.js';
import { crearServicios } from '../src/contenedor.js';
import { crearApp } from '../src/app.js';
import type { IBaseDatos, IPayloadStore } from '../src/ports/index.js';

/**
 * Escalamiento de privilegios — matriz completa (retroalimentación ES3): las 19
 * funcionalidades de la Tabla 48 × los 5 perfiles × leer/escribir. Para cada celda se
 * llama a una ruta real de la API con un JWT del rol y se exige que la respuesta sea 403
 * exactamente cuando `autorizado()` (permisos.ts) lo niega. Así la tabla publicada y lo
 * que aplica el servidor no pueden divergir. Sin base de datos: una ruta permitida puede
 * terminar en 200, 404, 409, 422 o 500 (base vacía), pero nunca en 403.
 * Deja el resultado de cada celda en docs/evidencias/matriz-permisos.json.
 */
const db: IBaseDatos = {
  query: async (sql: string) => {
    if (/SELECT version_token, activo FROM usuario/.test(sql)) return { rows: [{ version_token: 1, activo: true }], rowCount: 1 } as never;
    return { rows: [], rowCount: 0 } as never;
  },
  transaccion: async (fn) => fn(db),
  ping: async () => undefined,
  cerrar: async () => undefined,
} as IBaseDatos;
const payloads = { ping: async () => undefined, cerrar: async () => undefined } as unknown as IPayloadStore;
const cfg = cargarConfig({ DATABASE_URL: 'postgres://x@localhost/x', PAYLOADS_DATABASE_URL: 'postgres://x@localhost/y', JWT_SECRET: 'x'.repeat(32) });
const app = crearApp(cfg, crearServicios(cfg, { db, payloads }));
const silenciar = jest.spyOn(console, 'error').mockImplementation(() => undefined);

const token = (rol: Rol) =>
  jwt.sign({ sub: '7', rol, nombre: 'N', email: 'n@x.cl', ver: 1, jti: randomUUID(), exp: Math.floor(Date.now() / 1000) + 600 }, cfg.JWT_SECRET, { algorithm: 'HS256' });

type Metodo = 'get' | 'post' | 'patch' | 'put';
type Sonda = [Metodo, string, object?];
const H = '?tipo_variable=1&torres=1&desde=2026-01-01T00:00:00Z&hasta=2026-01-02T00:00:00Z';
/** Ruta representativa de cada funcionalidad para leer y para escribir (el cuerpo puede ser inválido: el permiso se revisa antes). */
const SONDAS: Partial<Record<Funcionalidad, Partial<Record<Accion, Sonda>>>> = {
  'estado.ver': { leer: ['get', '/torres/estado'] },
  'alertas.ver': { leer: ['get', '/alertas'] },
  'alertas.resolver_advertencia': { escribir: ['patch', '/alertas/1/resolver', { comentario: 'x' }] },
  'historicos.consultar': { leer: ['get', `/mediciones/historico${H}`] },
  'historicos.comparar_exportar': { escribir: ['get', `/mediciones/comparar${H}`] },
  'umbrales.gestionar': { leer: ['get', '/sensores/1/umbrales'], escribir: ['put', '/umbrales/1', {}] },
  'infraestructura.gestionar': { leer: ['get', '/dispositivos'], escribir: ['post', '/torres', {}] },
  'usuarios.gestionar': { escribir: ['get', '/usuarios'] },
  'auditoria.consultar': { leer: ['get', '/auditoria'] },
  'cultivos.gestionar': { leer: ['get', '/cultivos'], escribir: ['post', '/cultivos', {}] },
  'incidencias.atender': { leer: ['get', '/incidencias'], escribir: ['patch', '/incidencias/1/atender'] },
  'clientes.gestionar': { leer: ['get', '/clientes'], escribir: ['post', '/clientes', {}] },
  'especies.gestionar': { leer: ['get', '/especies'], escribir: ['post', '/especies', {}] },
  'informes.gestion': { escribir: ['get', '/informes/gestion'] },
  'seguridad.configurar': { leer: ['get', '/configuracion/seguridad'], escribir: ['patch', '/configuracion/seguridad', {}] },
};
/** Funcionalidades que no se prueban con una ruta + rol (y dónde están cubiertas). */
const CUBIERTAS_APARTE: Partial<Record<Funcionalidad, string>> = {
  'telemetria.enviar': 'solo credencial de dispositivo: todo JWT humano recibe 401 (abajo y NEG-12 en api.test.ts)',
  'sesion.iniciar': 'ruta pública /auth/login, común a los 5 perfiles',
  'alertas.resolver_critica': 'depende de la severidad guardada: NEG-01 / CP-11 en api.test.ts',
  'administradores.gestionar': 'se decide en el servicio por el rol a crear (abajo y RN-12 en rolesAnexoC.test.ts)',
};

const resultados: { funcionalidad: string; accion: Accion; rol: Rol; esperado: 'permitido' | 'denegado'; http: number; ok: boolean }[] = [];
afterAll(() => {
  silenciar.mockRestore();
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../docs/evidencias');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'matriz-permisos.json'), JSON.stringify({ ejecutado_en: new Date().toISOString(), celdas: resultados.length, cubiertas_aparte: CUBIERTAS_APARTE, resultados }, null, 2));
});

describe('Matriz de privilegios: 19 funcionalidades × 5 perfiles', () => {
  test('cada funcionalidad de la Tabla 48 tiene sonda o justificación', () => {
    for (const f of Object.keys(FUNCIONALIDADES) as Funcionalidad[]) expect(SONDAS[f] ?? CUBIERTAS_APARTE[f]).toBeTruthy();
    expect(Object.keys(FUNCIONALIDADES)).toHaveLength(19);
  });

  const celdas = (Object.entries(SONDAS) as [Funcionalidad, Partial<Record<Accion, Sonda>>][]).flatMap(([f, porAccion]) =>
    (Object.entries(porAccion) as [Accion, Sonda][]).flatMap(([accion, sonda]) => ROLES.map((rol) => [f, accion, rol, sonda] as const)),
  );
  test.each(celdas)('%s (%s) — %s', async (f, accion, rol, [metodo, ruta, cuerpo]) => {
    const r = await request(app)[metodo](`/api/v1${ruta}`).set('authorization', `Bearer ${token(rol)}`).send(cuerpo ?? {});
    const permitido = autorizado(rol, f, accion);
    const ok = permitido ? r.status !== 403 && r.status !== 401 : r.status === 403;
    resultados.push({ funcionalidad: f, accion, rol, esperado: permitido ? 'permitido' : 'denegado', http: r.status, ok });
    expect({ f, accion, rol, http: r.status, ok }).toMatchObject({ ok: true });
  });

  test.each([...ROLES])('telemetria.enviar: un JWT de %s no envía telemetría (401)', async (rol) => {
    const r = await request(app).post('/api/v1/telemetria').set('authorization', `Bearer ${token(rol)}`).send({});
    expect(r.status).toBe(401);
  });

  test.each([
    ['administrador', 403],
    ['supervisor', 403],
    ['administrador_principal', 'no-403'],
  ] as [Rol, number | 'no-403'][])('administradores.gestionar: %s crea un Administrador → %s', async (rol, esperado) => {
    const r = await request(app).post('/api/v1/usuarios').set('authorization', `Bearer ${token(rol)}`).send({ nombre: 'Nuevo', email: 'nuevo@x.cl', rol: 'administrador' });
    if (esperado === 'no-403') expect(r.status).not.toBe(403);
    else expect(r.status).toBe(esperado);
  });
});

describe('Tokens manipulados', () => {
  const base = { sub: '7', rol: 'encargado', nombre: 'N', email: 'n@x.cl', ver: 1, exp: Math.floor(Date.now() / 1000) + 600 };
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  test('firma con otra clave → 401', async () => {
    const t = jwt.sign({ ...base, jti: randomUUID() }, 'otra-clave-'.padEnd(40, 'z'), { algorithm: 'HS256' });
    expect((await request(app).get('/api/v1/torres/estado').set('authorization', `Bearer ${t}`)).status).toBe(401);
  });
  test('alg «none» (sin firma) → 401', async () => {
    const t = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ ...base, rol: 'administrador', jti: randomUUID() })}.`;
    expect((await request(app).get('/api/v1/auditoria').set('authorization', `Bearer ${t}`)).status).toBe(401);
  });
  test('rol cambiado a mano en un token válido (Encargado → Administrador) → 401', async () => {
    const [cab, , firma] = token('encargado').split('.');
    const t = `${cab}.${b64({ ...base, rol: 'administrador', jti: randomUUID() })}.${firma}`;
    expect((await request(app).get('/api/v1/auditoria').set('authorization', `Bearer ${t}`)).status).toBe(401);
  });
  test('token vencido → 401; sin token → 401', async () => {
    const t = jwt.sign({ ...base, jti: randomUUID(), exp: Math.floor(Date.now() / 1000) - 5 }, cfg.JWT_SECRET, { algorithm: 'HS256' });
    expect((await request(app).get('/api/v1/torres/estado').set('authorization', `Bearer ${t}`)).status).toBe(401);
    expect((await request(app).get('/api/v1/torres/estado')).status).toBe(401);
  });
});
