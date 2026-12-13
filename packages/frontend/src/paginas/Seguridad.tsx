import { useEffect, useState, type FormEvent } from 'react';
import { Save, ShieldCheck } from 'lucide-react';
import { api, ApiError } from '../api/cliente';
import { useDatos } from '../hooks/useDatos';
import { useAvisos } from '../estado/avisos';
import { BarraSuperior } from '../componentes/Layout';
import { Boton, Campo, Encabezado, Esqueleto, MensajeError, Tarjeta } from '../componentes/ui';
import { fechaHora } from '../util/formato';

export interface ConfiguracionSeguridad {
  login_max_intentos: number;
  login_bloqueo_min: number;
  actualizado_en: string | null;
  actualizado_por: string | null;
}

/** Validación igual a la del backend (ConfiguracionSeguridadSchema). */
export function errorEntero(texto: string, min: number, max: number): string | null {
  const t = texto.trim();
  if (!t) return 'Obligatorio';
  if (!/^\d+$/.test(t)) return 'Ingrese un número entero';
  const n = Number(t);
  if (n < min || n > max) return `Debe estar entre ${min} y ${max}`;
  return null;
}

/**
 * Parámetros de seguridad del inicio de sesión (solo Administradores): cuántos intentos
 * fallidos seguidos bloquean la cuenta y por cuántos minutos. Antes eran fijos en el
 * servidor; ahora se cambian aquí y cada cambio queda en Auditoría.
 */
export function Seguridad() {
  const avisar = useAvisos();
  const datos = useDatos<ConfiguracionSeguridad>((s) => api.get('/configuracion/seguridad', s), []);
  const [intentos, setIntentos] = useState('');
  const [minutos, setMinutos] = useState('');
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!datos.datos) return;
    setIntentos(String(datos.datos.login_max_intentos));
    setMinutos(String(datos.datos.login_bloqueo_min));
  }, [datos.datos]);

  const sinCambios = !!datos.datos && Number(intentos) === datos.datos.login_max_intentos && Number(minutos) === datos.datos.login_bloqueo_min;

  async function guardar(e: FormEvent) {
    e.preventDefault();
    const err: Record<string, string> = {};
    const ei = errorEntero(intentos, 3, 10);
    const em = errorEntero(minutos, 1, 1440);
    if (ei) err.intentos = ei;
    if (em) err.minutos = em;
    setErrores(err);
    if (Object.keys(err).length) return;
    setEnviando(true);
    try {
      await api.patch('/configuracion/seguridad', { login_max_intentos: Number(intentos), login_bloqueo_min: Number(minutos) });
      avisar('Parámetros de seguridad guardados');
      void datos.refrescar();
    } catch (x) {
      setErrores({ general: (x as ApiError).message });
    } finally {
      setEnviando(false);
    }
  }

  return (
    <>
      <BarraSuperior />
      <Encabezado
        titulo="Seguridad"
        descripcion="Bloqueo de cuentas por intentos fallidos de inicio de sesión. Los cambios rigen desde el próximo intento y quedan registrados en Auditoría."
      />
      <MensajeError error={datos.error} reintentar={datos.refrescar} />
      <Tarjeta titulo="Inicio de sesión" descripcion="Al llegar al máximo de intentos fallidos seguidos, la cuenta queda bloqueada durante los minutos indicados.">
        {!datos.datos ? (
          <Esqueleto n={2} alto={48} />
        ) : (
          <form onSubmit={guardar} noValidate style={{ display: 'grid', gap: 'var(--space-md)', maxWidth: 420 }}>
            <Campo
              etiqueta="Intentos fallidos antes de bloquear"
              type="number"
              inputMode="numeric"
              min={3}
              max={10}
              value={intentos}
              onChange={(e) => setIntentos(e.target.value)}
              error={errores.intentos}
              ayuda="Entre 3 y 10."
            />
            <Campo
              etiqueta="Minutos de bloqueo"
              type="number"
              inputMode="numeric"
              min={1}
              max={1440}
              value={minutos}
              onChange={(e) => setMinutos(e.target.value)}
              error={errores.minutos}
              ayuda="Entre 1 y 1440 (24 horas)."
            />
            {errores.general && (
              <p className="campo-error" role="alert">
                {errores.general}
              </p>
            )}
            <div className="acciones" style={{ justifyContent: 'flex-start' }}>
              <Boton type="submit" variante="primario" icono={Save} cargando={enviando} disabled={sinCambios}>
                Guardar cambios
              </Boton>
            </div>
            <p className="muted pequeno" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <ShieldCheck size={14} aria-hidden />
              {datos.datos.actualizado_en
                ? `Último cambio: ${fechaHora(datos.datos.actualizado_en)}${datos.datos.actualizado_por ? ` por ${datos.datos.actualizado_por}` : ''}`
                : 'Valores iniciales del sistema (sin cambios registrados).'}
            </p>
          </form>
        )}
      </Tarjeta>
    </>
  );
}
