import type { IBaseDatos } from '../ports/index.js';
import type { Config } from '../config.js';
import { auditar } from './auditoria.js';
import type { UsuarioCtx } from './acceso.js';

export interface ConfiguracionSeguridad {
  /** Intentos fallidos seguidos antes de bloquear la cuenta. */
  login_max_intentos: number;
  /** Minutos que la cuenta queda bloqueada. */
  login_bloqueo_min: number;
  actualizado_en: string | null;
  actualizado_por: string | null;
}

type Clave = 'login_max_intentos' | 'login_bloqueo_min';
const CLAVES: Clave[] = ['login_max_intentos', 'login_bloqueo_min'];

/**
 * Parámetros de seguridad editables por el Administrador (migración 014):
 * intentos fallidos y minutos de bloqueo del inicio de sesión. Antes eran fijos
 * (variables de entorno, que ahora solo son el respaldo si falta la fila).
 * Caché de 30 s; el propio proceso la invalida al guardar.
 */
export class ConfiguracionService {
  private cache: { valor: ConfiguracionSeguridad; hasta: number } | null = null;

  constructor(
    private readonly db: IBaseDatos,
    private readonly cfg: Config,
  ) {}

  async seguridad(): Promise<ConfiguracionSeguridad> {
    if (this.cache && this.cache.hasta > Date.now()) return this.cache.valor;
    type Fila = { clave: Clave; valor: number; actualizado_en: Date; actualizado_por: string | null; id_usuario: number | null };
    let r: { rows: Fila[] };
    try {
      r = await this.db.query<Fila>(
        `SELECT c.clave, c.valor, c.actualizado_en, c.id_usuario, u.nombre AS actualizado_por
           FROM configuracion c LEFT JOIN usuario u ON u.id_usuario = c.id_usuario`,
      );
    } catch (e) {
      // Sin la migración 014 aplicada (42P01 = tabla inexistente) el login sigue funcionando con las variables de entorno.
      if ((e as { code?: string }).code !== '42P01') throw e;
      r = { rows: [] };
    }
    const fila = (k: Clave) => r.rows.find((x) => x.clave === k);
    // La fila editada más recientemente dice quién y cuándo (solo si alguien la cambió).
    const editadas = r.rows.filter((x) => x.id_usuario !== null).sort((a, b) => b.actualizado_en.getTime() - a.actualizado_en.getTime());
    const valor: ConfiguracionSeguridad = {
      login_max_intentos: fila('login_max_intentos')?.valor ?? this.cfg.LOGIN_MAX_INTENTOS,
      login_bloqueo_min: fila('login_bloqueo_min')?.valor ?? this.cfg.LOGIN_BLOQUEO_MIN,
      actualizado_en: editadas[0]?.actualizado_en.toISOString() ?? null,
      actualizado_por: editadas[0]?.actualizado_por ?? null,
    };
    this.cache = { valor, hasta: Date.now() + 30_000 };
    return valor;
  }

  async editarSeguridad(u: UsuarioCtx, d: Partial<Pick<ConfiguracionSeguridad, Clave>>): Promise<ConfiguracionSeguridad> {
    const anterior = await this.seguridadSinCache();
    const cambios = CLAVES.filter((k) => d[k] !== undefined && d[k] !== anterior[k]);
    if (cambios.length) {
      await this.db.transaccion(async (tx) => {
        for (const k of cambios) {
          await tx.query(
            `INSERT INTO configuracion (clave, valor, actualizado_en, id_usuario) VALUES ($1, $2, now(), $3)
             ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_en = now(), id_usuario = EXCLUDED.id_usuario`,
            [k, d[k], u.id_usuario],
          );
        }
        await auditar(tx, u, 'editar_configuracion', 'configuracion', 'seguridad', {
          anterior: Object.fromEntries(cambios.map((k) => [k, anterior[k]])),
          nuevo: Object.fromEntries(cambios.map((k) => [k, d[k]])),
        });
      });
    }
    this.cache = null;
    return this.seguridad();
  }

  private async seguridadSinCache() {
    this.cache = null;
    return this.seguridad();
  }
}
