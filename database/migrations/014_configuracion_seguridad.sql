-- =====================================================================
-- 014 — Parámetros de seguridad editables por el Administrador
--   · Antes, la cantidad máxima de intentos fallidos de inicio de sesión y
--     los minutos de bloqueo eran fijos (variables de entorno del servidor).
--   · Ahora se guardan aquí y el Administrador los cambia desde la app
--     (CRUD → Seguridad), sin tocar el código. Cada cambio queda en
--     log_auditoria (accion = 'editar_configuracion') con el valor anterior.
--   · Los límites (CHECK) evitan valores que dejen el login sin protección.
-- Compatible con el código anterior: si falta una fila, el servidor usa
-- LOGIN_MAX_INTENTOS / LOGIN_BLOQUEO_MIN como respaldo.
-- =====================================================================
CREATE TABLE configuracion (
  clave          text PRIMARY KEY CHECK (clave IN ('login_max_intentos', 'login_bloqueo_min')),
  valor          integer NOT NULL,
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  id_usuario     integer REFERENCES usuario (id_usuario),
  CONSTRAINT configuracion_valor_ck CHECK (
    (clave = 'login_max_intentos' AND valor BETWEEN 3 AND 10) OR
    (clave = 'login_bloqueo_min' AND valor BETWEEN 1 AND 1440)
  )
);

INSERT INTO configuracion (clave, valor) VALUES ('login_max_intentos', 5), ('login_bloqueo_min', 15);
