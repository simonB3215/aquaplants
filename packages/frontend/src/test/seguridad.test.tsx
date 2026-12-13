import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const m = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn() }));
vi.mock('../api/cliente', async (original) => {
  const real = await original<typeof import('../api/cliente')>();
  return { ...real, api: { ...real.api, get: m.get, patch: m.patch } };
});
vi.mock('../estado/sesion', () => ({
  useSesion: () => ({ usuario: { id_usuario: 1, nombre: 'Ana Administradora', rol: 'administrador' }, puede: () => true, cerrar: vi.fn() }),
}));
vi.mock('../estado/conexion', () => ({ useConexion: () => 'en_linea' }));
vi.mock('../estado/avisos', () => ({ useAvisos: () => vi.fn() }));

import { Seguridad, errorEntero } from '../paginas/Seguridad';

beforeEach(() => {
  m.get.mockReset().mockResolvedValue({ login_max_intentos: 5, login_bloqueo_min: 15, actualizado_en: null, actualizado_por: null });
  m.patch.mockReset().mockResolvedValue({});
});
afterEach(cleanup);

const pintar = () =>
  render(
    <MemoryRouter>
      <Seguridad />
    </MemoryRouter>,
  );

describe('Parámetros de seguridad (Administrador)', () => {
  test('errorEntero valida enteros dentro del rango', () => {
    expect(errorEntero('', 3, 10)).toBe('Obligatorio');
    expect(errorEntero('4.5', 3, 10)).toBe('Ingrese un número entero');
    expect(errorEntero('2', 3, 10)).toBe('Debe estar entre 3 y 10');
    expect(errorEntero('11', 3, 10)).toBe('Debe estar entre 3 y 10');
    expect(errorEntero('7', 3, 10)).toBeNull();
  });

  test('muestra los valores vigentes y guardar está desactivado sin cambios', async () => {
    pintar();
    const intentos = (await screen.findByLabelText('Intentos fallidos antes de bloquear')) as HTMLInputElement;
    await waitFor(() => expect(intentos.value).toBe('5'));
    expect((screen.getByLabelText('Minutos de bloqueo') as HTMLInputElement).value).toBe('15');
    expect((screen.getByRole('button', { name: 'Guardar cambios' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Valores iniciales del sistema/)).toBeTruthy();
  });

  test('valor fuera de rango muestra el error junto al campo y no envía', async () => {
    pintar();
    const campo = (await screen.findByLabelText('Intentos fallidos antes de bloquear')) as HTMLInputElement;
    await waitFor(() => expect(campo.value).toBe('5'));
    fireEvent.change(campo, { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText('Debe estar entre 3 y 10')).toBeTruthy();
    expect(m.patch).not.toHaveBeenCalled();
  });

  test('guarda los valores nuevos', async () => {
    pintar();
    const campo = (await screen.findByLabelText('Intentos fallidos antes de bloquear')) as HTMLInputElement;
    await waitFor(() => expect(campo.value).toBe('5'));
    fireEvent.change(campo, { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Minutos de bloqueo'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(m.patch).toHaveBeenCalledWith('/configuracion/seguridad', { login_max_intentos: 3, login_bloqueo_min: 30 }));
  });
});
