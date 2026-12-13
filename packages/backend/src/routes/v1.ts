import { Router, type Request, type Response } from 'express';
import express from 'express';
import { z } from 'zod';
import {
  AsignacionSchema,
  AvisosSchema,
  BajaSchema,
  CambiarPasswordSchema,
  CerrarIncidenciaSchema,
  ConfiguracionSeguridadSchema,
  ClienteSchema,
  EditarClienteSchema,
  EditarEspecieSchema,
  EspecieSchema,
  FiltroIncidenciasSchema,
  InformeGestionSchema,
  ConfirmarRegistroSchema,
  InvitacionSchema,
  RegistroSchema,
  TokenInvitacionSchema,
  OlvidePasswordSchema,
  RestablecerPasswordSchema,
  CerrarCultivoSchema,
  CompararSchema,
  CultivoSchema,
  DispositivoSchema,
  EditarCultivoSchema,
  EditarDispositivoSchema,
  EditarTorreSchema,
  EditarUmbralSchema,
  EditarUsuarioSchema,
  EventoDispositivoSchema,
  ExportarSchema,
  FiltroAlertasSchema,
  FiltroAuditoriaSchema,
  FiltroEventosSchema,
  HistoricoSchema,
  LoginSchema,
  LoteSchema,
  ResolverAlertaSchema,
  SensorSchema,
  TorreSchema,
  UmbralSchema,
  UsuarioSchema,
  autorizado,
} from '@aquaplants/shared';
import type { Servicios } from '../contenedor.js';
import type { Config } from '../config.js';
import { ErrorApp } from '../errores.js';
import { authDispositivo, authJWT, ctx, h, idParam, ipDe, limitarTasa, permitir, q, validar } from '../middleware/index.js';
import { ESCENARIOS_DEMO, type CodigoEscenario } from '../services/demoService.js';
import { openapi } from './openapi.js';

export function rutasV1(s: Servicios, cfg: Config): Router {
  const r = Router();
  const auth = authJWT(s.auth);

  // ------------------------------------------------------------ Salud (RF-14) y contrato
  r.get(
    '/health',
    h(async (_req, res) => {
      const salud = await s.continuidad.salud();
      res.status(salud.estado === 'ok' ? 200 : 503).json(salud);
    }),
  );
  r.get('/openapi.json', (_req, res) => res.json(openapi));

  // ------------------------------------------------------------ CU-01 Telemetría (solo dispositivos)
  const json64k = express.json({ limit: '64kb' });
  const tasaDispositivo = limitarTasa(cfg.DEVICE_RATE_LIMIT_PER_MIN, (req) => (req.dispositivo ? `d${req.dispositivo.id_dispositivo}` : null));
  r.post(
    '/telemetria',
    authDispositivo(s.auth), // identidad verificada ANTES de leer el cuerpo o aplicar límites
    tasaDispositivo,
    json64k,
    validar(LoteSchema),
    h(async (req, res) => {
      const out = await s.ingesta.registrarLote(req.dispositivo!, req.body, ipDe(req));
      res.status(out.duplicado ? 200 : 201).json(out);
    }),
  );
  r.get(
    '/telemetria/configuracion', // D-35
    authDispositivo(s.auth),
    tasaDispositivo,
    h(async (req, res) => void res.json(await s.ingesta.configuracionDispositivo(req.dispositivo!))),
  );
  r.post(
    '/telemetria/eventos',
    authDispositivo(s.auth),
    tasaDispositivo,
    json64k,
    validar(EventoDispositivoSchema),
    h(async (req, res) => {
      const out = await s.ingesta.registrarEventoDispositivo(req.dispositivo!, req.body);
      res.status(out.registrado ? 201 : 200).json(out);
    }),
  );

  r.use(express.json({ limit: '64kb' }));

  // ------------------------------------------------------------ CU-02 Sesión
  const tasaLogin = limitarTasa(cfg.LOGIN_RATE_LIMIT_PER_MIN, (req) => `ip${ipDe(req)}`);
  // D-31: el token de sesión viaja solo en una cookie httpOnly (JavaScript no la lee),
  // SameSite=Strict (no se envía desde otros sitios) y limitada a /api/v1/auth.
  const COOKIE_SESION = 'aq_sesion';
  const RUTA_COOKIE = '/api/v1/auth';
  const esHttps = (req: Request) => req.secure || (cfg.TRUST_PROXY > 0 && /https/i.test(req.get('x-forwarded-proto') ?? ''));
  const leerSesion = (req: Request) =>
    (req.get('cookie') ?? '')
      .split(';')
      .map((c) => c.trim().split('='))
      .find(([k]) => k === COOKIE_SESION)?.[1];
  const ponerSesion = (req: Request, res: Response, ses: { token: string; expira: Date }) =>
    res.cookie(COOKIE_SESION, ses.token, { httpOnly: true, secure: esHttps(req), sameSite: 'strict', path: RUTA_COOKIE, expires: ses.expira });
  const borrarSesion = (req: Request, res: Response) =>
    res.clearCookie(COOKIE_SESION, { httpOnly: true, secure: esHttps(req), sameSite: 'strict', path: RUTA_COOKIE });
  r.post(
    '/auth/login',
    tasaLogin,
    validar(LoginSchema),
    h(async (req, res) => {
      const i = await s.auth.login(req.body.email, req.body.password, ipDe(req));
      ponerSesion(req, res, i.sesion);
      res.json(i.respuesta);
    }),
  );
  // D-31: reanudar la sesión al refrescar la página (cookie → JWT nuevo, sin contraseña).
  const tasaSesion = limitarTasa(60, (req) => `ses${ipDe(req)}`);
  r.post(
    '/auth/sesion',
    tasaSesion,
    h(async (req, res) => {
      try {
        const i = await s.auth.reanudar(leerSesion(req));
        res.json(i.respuesta);
      } catch (e) {
        borrarSesion(req, res);
        throw e;
      }
    }),
  );
  // «¿Olvidaste tu contraseña?» (públicas, con el mismo límite por IP que el login).
  r.post(
    '/auth/olvide-password',
    tasaLogin,
    validar(OlvidePasswordSchema),
    h(async (req, res) => {
      await s.auth.solicitarRestablecimiento(req.body.email, ipDe(req));
      // Misma respuesta exista o no la cuenta (no permite descubrir emails registrados).
      res.status(202).json({ mensaje: 'Si el email corresponde a una cuenta activa, enviamos un enlace para restablecer la contraseña.' });
    }),
  );
  r.post(
    '/auth/restablecer-password',
    tasaLogin,
    validar(RestablecerPasswordSchema),
    h(async (req, res) => void res.json(await s.auth.restablecerPassword(req.body.token, req.body.nueva, ipDe(req)))),
  );
  // D-28: registro con enlace de invitación (públicas, mismo límite por IP que el login).
  r.post('/auth/invitacion', tasaLogin, validar(TokenInvitacionSchema), h(async (req, res) => void res.json(await s.invitaciones.consultar(req.body.token))));
  r.post(
    '/auth/registro',
    tasaLogin,
    validar(RegistroSchema),
    h(async (req, res) => {
      await s.invitaciones.registrar(req.body.token, req.body, ipDe(req));
      // Misma respuesta exista o no una cuenta con ese email.
      res.status(202).json({ mensaje: 'Revise su correo: le enviamos un enlace para confirmar su email y activar la cuenta.' });
    }),
  );
  r.post('/auth/registro/confirmar', tasaLogin, validar(ConfirmarRegistroSchema), h(async (req, res) => void res.status(201).json(await s.invitaciones.confirmar(req.body.token, ipDe(req)))));
  r.post(
    '/auth/logout',
    auth,
    h(async (req, res) => {
      await s.auth.logout(req.usuario!, ipDe(req), leerSesion(req));
      borrarSesion(req, res);
      res.status(204).end();
    }),
  );
  r.get(
    '/auth/me',
    auth,
    h(async (req, res) => {
      res.json(await s.auth.me(req.usuario!.id_usuario));
    }),
  );
  // D-32: preferencia propia de correos de alerta crítica.
  r.patch(
    '/auth/avisos',
    auth,
    validar(AvisosSchema),
    h(async (req, res) => void res.json(await s.auth.cambiarAvisos(req.usuario!, req.body.aviso_alertas, ipDe(req)))),
  );
  r.post(
    '/auth/cambiar-password',
    auth,
    validar(CambiarPasswordSchema),
    h(async (req, res) => {
      res.json(await s.auth.cambiarPassword(req.usuario!.id_usuario, req.body.actual, req.body.nueva, ipDe(req)));
    }),
  );

  // ------------------------------------------------------------ CU-03 Estado actual
  r.get(
    '/torres/estado',
    auth,
    permitir('estado.ver'),
    h(async (req, res) => {
      res.json(await s.estado.estado(ctx(req)));
    }),
  );
  r.get(
    '/torres/:id/estado',
    auth,
    permitir('estado.ver'),
    h(async (req, res) => {
      res.json(await s.estado.estado(ctx(req), idParam(req)));
    }),
  );

  // ------------------------------------------------------------ CU-04 Alertas
  r.get(
    '/alertas',
    auth,
    permitir('alertas.ver'),
    validar(FiltroAlertasSchema, 'query'),
    h(async (req, res) => {
      res.json(await s.alertas.listar(ctx(req), q(req)));
    }),
  );
  const resolver = h(async (req, res) => {
    const body = ResolverAlertaSchema.parse(req.body ?? {});
    res.json(await s.alertas.resolver(ctx(req), idParam(req), body.comentario));
  });
  // La severidad se comprueba en el servicio (advertencia vs crítica, Tabla 48).
  r.patch('/alertas/:id/resolver', auth, permitir('alertas.resolver_advertencia'), resolver);
  r.patch('/alertas/:id', auth, permitir('alertas.resolver_advertencia'), resolver); // alias usado en NEG-01

  // ------------------------------------------------------------ CU-05 / CU-06 Históricos
  const historico = [
    auth,
    permitir('historicos.consultar', 'leer'),
    validar(HistoricoSchema, 'query'),
    h(async (req: Request, res) => {
      const f = q<z.infer<typeof HistoricoSchema>>(req);
      res.json(await s.historico.historico(ctx(req), f.sensor, new Date(f.desde), new Date(f.hasta)));
    }),
  ];
  r.get('/mediciones/historico', ...historico);
  r.get('/historicos', ...historico); // alias indicado en el prompt maestro
  r.get(
    '/mediciones/comparar',
    auth,
    permitir('historicos.comparar_exportar'),
    validar(CompararSchema, 'query'),
    h(async (req, res) => {
      const f = q<z.infer<typeof CompararSchema>>(req);
      res.json(await s.historico.comparar(ctx(req), f.tipo_variable, f.torres, new Date(f.desde), new Date(f.hasta)));
    }),
  );
  const exportar = [
    auth,
    permitir('historicos.comparar_exportar'),
    validar(ExportarSchema, 'query'),
    h(async (req: Request, res) => {
      const f = q<z.infer<typeof ExportarSchema>>(req);
      const desde = new Date(f.desde);
      const hasta = new Date(f.hasta);
      let inicio = false;
      await s.historico.exportar(ctx(req), { torres: f.torres, tipo_variable: f.tipo_variable, desde, hasta }, async (chunk) => {
        if (!inicio) {
          inicio = true;
          const nombre = `aquaplants_torres-${f.torres.join('-')}_${f.desde.slice(0, 10)}_${f.hasta.slice(0, 10)}.csv`;
          res.setHeader('Content-Type', 'text/csv; charset=utf-8');
          res.setHeader('Content-Disposition', `attachment; filename="${nombre}"`);
        }
        if (!res.write(chunk)) await new Promise((ok) => res.once('drain', ok));
      });
      res.end();
    }),
  ];
  r.get('/historicos/export', ...exportar);
  r.get('/mediciones/export', ...exportar);

  // ------------------------------------------------------------ CU-07 Umbrales
  r.get(
    '/sensores/:id/umbrales',
    auth,
    permitir('umbrales.gestionar', 'leer'),
    h(async (req, res) => {
      res.json(await s.umbrales.listar(ctx(req), idParam(req), req.query.inactivos === 'true'));
    }),
  );
  r.put(
    '/sensores/:id/umbrales',
    auth,
    permitir('umbrales.gestionar'),
    validar(UmbralSchema),
    h(async (req, res) => {
      res.json(await s.umbrales.definir(ctx(req), idParam(req), req.body));
    }),
  );
  r.put(
    '/umbrales/:id',
    auth,
    permitir('umbrales.gestionar'),
    validar(EditarUmbralSchema),
    h(async (req, res) => {
      res.json(await s.umbrales.editar(ctx(req), idParam(req), req.body));
    }),
  );
  r.patch(
    '/umbrales/:id/desactivar',
    auth,
    permitir('umbrales.gestionar'),
    h(async (req, res) => {
      res.json(await s.umbrales.desactivar(ctx(req), idParam(req)));
    }),
  );

  // ------------------------------------------------------------ CU-08 Torres, dispositivos, sensores
  const leerInfra = permitir('infraestructura.gestionar', 'leer');
  const escribirInfra = permitir('infraestructura.gestionar');
  r.get('/catalogos', auth, h(async (_req, res) => void res.json(await s.infra.catalogos())));
  r.get('/torres', auth, leerInfra, h(async (req, res) => void res.json(await s.infra.listarTorres(ctx(req)))));
  r.post('/torres', auth, escribirInfra, validar(TorreSchema), h(async (req, res) => void res.status(201).json(await s.infra.crearTorre(ctx(req), req.body))));
  r.patch('/torres/:id', auth, escribirInfra, validar(EditarTorreSchema), h(async (req, res) => void res.json(await s.infra.editarTorre(ctx(req), idParam(req), req.body))));
  r.patch('/torres/:id/baja', auth, escribirInfra, validar(BajaSchema), h(async (req, res) => void res.json(await s.infra.bajaTorre(ctx(req), idParam(req), req.body.motivo))));
  r.put(
    '/torres/:id/usuarios',
    auth,
    escribirInfra,
    validar(AsignacionSchema),
    h(async (req, res) => void res.json(await s.infra.asignarUsuarios(ctx(req), idParam(req), req.body.usuarios))),
  );
  r.get('/dispositivos', auth, leerInfra, h(async (req, res) => void res.json(await s.infra.listarDispositivos(ctx(req)))));
  r.post('/dispositivos', auth, escribirInfra, validar(DispositivoSchema), h(async (req, res) => void res.status(201).json(await s.infra.crearDispositivo(ctx(req), req.body))));
  r.patch(
    '/dispositivos/:id',
    auth,
    escribirInfra,
    validar(EditarDispositivoSchema),
    h(async (req, res) => void res.json(await s.infra.editarDispositivo(ctx(req), idParam(req), req.body))),
  );
  r.patch('/dispositivos/:id/baja', auth, escribirInfra, validar(BajaSchema), h(async (req, res) => void res.json(await s.infra.bajaDispositivo(ctx(req), idParam(req), req.body.motivo))));
  r.post('/dispositivos/:id/credencial', auth, escribirInfra, h(async (req, res) => void res.json(await s.infra.regenerarCredencial(ctx(req), idParam(req)))));
  r.post('/sensores', auth, escribirInfra, validar(SensorSchema), h(async (req, res) => void res.status(201).json(await s.infra.crearSensor(ctx(req), req.body))));
  r.patch('/sensores/:id/baja', auth, escribirInfra, validar(BajaSchema), h(async (req, res) => void res.json(await s.infra.bajaSensor(ctx(req), idParam(req), req.body.motivo))));

  // ------------------------------------------------------------ CU-09 Usuarios y auditoría
  const adminUsuarios = permitir('usuarios.gestionar');
  // Anexo C: el Supervisor también entra, pero el servicio lo limita a los Encargados de su cliente (RN-12).
  r.get('/roles', auth, adminUsuarios, h(async (req, res) => void res.json(await s.usuarios.roles(ctx(req)))));
  r.get('/usuarios', auth, adminUsuarios, h(async (req, res) => void res.json(await s.usuarios.listar(ctx(req)))));
  r.post('/usuarios', auth, adminUsuarios, validar(UsuarioSchema), h(async (req, res) => void res.status(201).json(await s.usuarios.crear(ctx(req), req.body))));
  r.patch('/usuarios/:id', auth, adminUsuarios, validar(EditarUsuarioSchema), h(async (req, res) => void res.json(await s.usuarios.editar(ctx(req), idParam(req), req.body))));
  r.post('/usuarios/:id/restablecer-password', auth, adminUsuarios, h(async (req, res) => void res.json(await s.usuarios.restablecerPassword(ctx(req), idParam(req)))));
  r.get('/invitaciones', auth, adminUsuarios, h(async (req, res) => void res.json(await s.invitaciones.listar(ctx(req)))));
  r.post('/invitaciones', auth, adminUsuarios, validar(InvitacionSchema), h(async (req, res) => void res.status(201).json(await s.invitaciones.crear(ctx(req), req.body))));
  r.patch('/invitaciones/:id/anular', auth, adminUsuarios, h(async (req, res) => void res.json(await s.invitaciones.anular(ctx(req), idParam(req)))));
  r.get(
    '/auditoria',
    auth,
    permitir('auditoria.consultar', 'leer'),
    validar(FiltroAuditoriaSchema, 'query'),
    h(async (req, res) => void res.json(await s.usuarios.auditoria(q(req)))),
  );
  // ------------------------------------------------------------ D-37 Clientes (RN-11, solo Administradores)
  r.get('/clientes', auth, permitir('clientes.gestionar', 'leer'), h(async (_req, res) => void res.json(await s.clientes.listar())));
  r.post('/clientes', auth, permitir('clientes.gestionar'), validar(ClienteSchema), h(async (req, res) => void res.status(201).json(await s.clientes.crear(ctx(req), req.body))));
  r.patch(
    '/clientes/:id',
    auth,
    permitir('clientes.gestionar'),
    validar(EditarClienteSchema),
    h(async (req, res) => void res.json(await s.clientes.editar(ctx(req), idParam(req), req.body))),
  );

  // ------------------------------------------------------------ Catálogo de especies (CRUD)
  // ------------------------------------------------------------ Informe de gestión (Evaluación 3)
  r.get(
    '/informes/gestion',
    auth,
    permitir('informes.gestion'),
    validar(InformeGestionSchema, 'query'),
    h(async (req, res) => {
      const u = ctx(req);
      res.json(await s.informes.gestion(u, q<z.infer<typeof InformeGestionSchema>>(req), autorizado(u.rol, 'auditoria.consultar', 'leer')));
    }),
  );
  r.get('/especies', auth, permitir('especies.gestionar', 'leer'), h(async (_req, res) => void res.json(await s.especies.listar())));
  r.post('/especies', auth, permitir('especies.gestionar'), validar(EspecieSchema), h(async (req, res) => void res.status(201).json(await s.especies.crear(ctx(req), req.body))));
  r.patch(
    '/especies/:id',
    auth,
    permitir('especies.gestionar'),
    validar(EditarEspecieSchema),
    h(async (req, res) => void res.json(await s.especies.editar(ctx(req), idParam(req), req.body))),
  );

  // ------------------------------------------------------------ Parámetros de seguridad (Administrador)
  r.get('/configuracion/seguridad', auth, permitir('seguridad.configurar', 'leer'), h(async (_req, res) => void res.json(await s.configuracion.seguridad())));
  r.patch(
    '/configuracion/seguridad',
    auth,
    permitir('seguridad.configurar'),
    validar(ConfiguracionSeguridadSchema),
    h(async (req, res) => void res.json(await s.configuracion.editarSeguridad(ctx(req), req.body))),
  );

  // ------------------------------------------------------------ D-37 Incidencias de equipos (RN-13)
  r.get(
    '/incidencias',
    auth,
    permitir('incidencias.atender', 'leer'),
    validar(FiltroIncidenciasSchema, 'query'),
    h(async (req, res) => void res.json(await s.incidencias.listar(ctx(req), q(req)))),
  );
  r.patch('/incidencias/:id/atender', auth, permitir('incidencias.atender'), h(async (req, res) => void res.json(await s.incidencias.atender(ctx(req), idParam(req)))));
  r.patch(
    '/incidencias/:id/cerrar',
    auth,
    permitir('incidencias.atender'),
    validar(CerrarIncidenciaSchema),
    h(async (req, res) => void res.json(await s.incidencias.cerrar(ctx(req), idParam(req), req.body.comentario))),
  );

  // RN-07: nadie edita ni elimina la auditoría → 405 (NEG-09, CP-17).
  r.all('/auditoria/:id', auth, (req, _res, next) => {
    if (req.method === 'GET') return next();
    next(new ErrorApp(405, 'METODO_NO_PERMITIDO', 'La auditoría es de solo inserción: no se puede modificar ni eliminar'));
  });

  // ------------------------------------------------------------ CU-10 Cultivos
  r.get(
    '/cultivos',
    auth,
    permitir('cultivos.gestionar', 'leer'),
    h(async (req, res) => void res.json(await s.cultivos.listar(ctx(req), req.query.torre ? Number(req.query.torre) : undefined))),
  );
  r.post('/cultivos', auth, permitir('cultivos.gestionar'), validar(CultivoSchema), h(async (req, res) => void res.status(201).json(await s.cultivos.crear(ctx(req), req.body))));
  r.patch(
    '/cultivos/:id',
    auth,
    permitir('cultivos.gestionar'),
    validar(EditarCultivoSchema),
    h(async (req, res) => void res.json(await s.cultivos.editar(ctx(req), idParam(req), req.body))),
  );
  r.patch(
    '/cultivos/:id/cerrar',
    auth,
    permitir('cultivos.gestionar'),
    validar(CerrarCultivoSchema),
    h(async (req, res) => void res.json(await s.cultivos.cerrar(ctx(req), idParam(req), req.body.fecha_fin))),
  );

  // ------------------------------------------------------------ Eventos y continuidad operativa
  r.get('/eventos', auth, permitir('estado.ver'), validar(FiltroEventosSchema, 'query'), h(async (req, res) => void res.json(await s.continuidad.eventos(ctx(req), q(req)))));
  r.get('/continuidad', auth, permitir('estado.ver'), h(async (req, res) => void res.json(await s.continuidad.resumen(ctx(req)))));

  // ------------------------------------------------------------ Modo demostración (aislado)
  if (cfg.DEMO_MODE) {
    // Solo Administradores (usuarios.gestionar ahora incluye al Supervisor; clientes.gestionar no).
    const soloAdmin = permitir('clientes.gestionar');
    r.get('/demo/estado', auth, soloAdmin, h(async (_req, res) => void res.json(await s.demo.estado())));
    r.post(
      '/demo/escenarios/:codigo',
      auth,
      soloAdmin,
      h(async (req, res) => {
        const codigo = String(req.params.codigo).toUpperCase();
        if (!(codigo in ESCENARIOS_DEMO)) throw new ErrorApp(404, 'ESCENARIO_DESCONOCIDO', 'Escenario inexistente');
        const id = req.body?.id_dispositivo ? Number(req.body.id_dispositivo) : undefined;
        const resultado = await s.demo.ejecutar(codigo as CodigoEscenario, id);
        await s.db.transaccion((tx) =>
          import('../services/auditoria.js').then((m) => m.auditar(tx, ctx(req), 'demo_escenario', 'demo', codigo, { id_dispositivo: id ?? null })),
        );
        res.json(resultado);
      }),
    );
  }

  r.use((_req, _res, next) => next(new ErrorApp(404, 'NO_ENCONTRADO', 'Ruta no encontrada')));
  return r;
}
