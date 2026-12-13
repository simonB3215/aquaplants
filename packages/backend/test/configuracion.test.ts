import request from 'supertest';
import { cerrar, login, preparar, type Siembra } from './entorno.js';
import type { Servicios } from '../src/contenedor.js';

/**
 * Parámetros de seguridad editables (retroalimentación ES3): el Administrador cambia
 * los intentos fallidos y los minutos de bloqueo del login sin tocar el código, y cada
 * cambio queda en la bitácora de auditoría. Prueba de integración (PostgreSQL real, CI).
 */
let s: Servicios;
let app: Parameters<typeof request>[0];
let semilla: Siembra;
let admin: string;
let sup: string;
const api = () => request(app);
const H = (t: string) => ({ authorization: `Bearer ${t}` });
const intentar = (email: string, password: string) => api().post('/api/v1/auth/login').send({ email, password });

beforeAll(async () => {
  const e = await preparar();
  s = e.s;
  app = e.app;
  semilla = e.semilla;
  admin = await login(app, 'admin@aquaplants.cl', semilla.passwords.administrador);
  sup = await login(app, 'supervisor@aquaplants.cl', semilla.passwords.supervisor);
});
afterAll(async () => {
  await cerrar(s);
});

describe('Parámetros de seguridad del inicio de sesión', () => {
  test('valores iniciales 5 intentos / 15 min; solo Administradores', async () => {
    const r = await api().get('/api/v1/configuracion/seguridad').set(H(admin));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ login_max_intentos: 5, login_bloqueo_min: 15, actualizado_por: null });
    expect((await api().get('/api/v1/configuracion/seguridad').set(H(sup))).status).toBe(403);
    expect((await api().patch('/api/v1/configuracion/seguridad').set(H(sup)).send({ login_max_intentos: 3 })).status).toBe(403);
  });

  test('rechaza valores fuera de rango (422) y no cambia nada', async () => {
    for (const cuerpo of [{ login_max_intentos: 2 }, { login_max_intentos: 11 }, { login_bloqueo_min: 0 }, { login_bloqueo_min: 1441 }, { login_max_intentos: 4.5 }, {}]) {
      expect((await api().patch('/api/v1/configuracion/seguridad').set(H(admin)).send(cuerpo)).status).toBe(422);
    }
    expect((await api().get('/api/v1/configuracion/seguridad').set(H(admin))).body).toMatchObject({ login_max_intentos: 5, login_bloqueo_min: 15 });
  });

  test('el cambio queda en auditoría con el valor anterior y el nuevo', async () => {
    const r = await api().patch('/api/v1/configuracion/seguridad').set(H(admin)).send({ login_max_intentos: 3, login_bloqueo_min: 2 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ login_max_intentos: 3, login_bloqueo_min: 2 });
    expect(r.body.actualizado_por).toBeTruthy();
    const a = await s.db.query<{ accion: string; detalle: unknown }>(`SELECT accion, detalle FROM log_auditoria WHERE entidad = 'configuracion' ORDER BY id_log`);
    expect(a.rows).toHaveLength(1);
    expect(a.rows[0]).toMatchObject({
      accion: 'editar_configuracion',
      detalle: { anterior: { login_max_intentos: 5, login_bloqueo_min: 15 }, nuevo: { login_max_intentos: 3, login_bloqueo_min: 2 } },
    });
  });

  test('el login aplica el nuevo límite: bloquea al 3.er intento durante 2 minutos', async () => {
    const email = 'encargado@aquaplants.cl';
    expect((await intentar(email, 'incorrecta-1')).status).toBe(401);
    expect((await intentar(email, 'incorrecta-2')).status).toBe(401);
    const tercero = await intentar(email, 'incorrecta-3');
    expect(tercero.status).toBe(423);
    expect(tercero.body.mensaje).toContain('2 minutos');
    const u = await s.db.query<{ min: number }>(
      `SELECT round(extract(epoch FROM bloqueado_hasta - now()) / 60)::int AS min FROM usuario WHERE lower(email) = $1`,
      [email],
    );
    expect(u.rows[0].min).toBe(2);
    // Aun con la contraseña correcta sigue bloqueada.
    expect((await intentar(email, semilla.passwords.encargado)).status).toBe(423);
  });

  test('la base de datos impide valores fuera de rango aunque se salte la API', async () => {
    await expect(s.db.query(`UPDATE configuracion SET valor = 1 WHERE clave = 'login_max_intentos'`)).rejects.toThrow();
  });
});
