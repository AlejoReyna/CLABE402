-- Hilos del chat web guardados por cuenta, para que el historial siga a la cuenta entre equipos y sesiones.
-- Tabla nueva: no toca ninguna existente. El id del hilo lo genera el navegador (UUID); la llave incluye la cuenta,
-- así que dos cuentas nunca comparten ni pisan un hilo. Los mensajes van sin imágenes (solo texto y su recibo).
CREATE TABLE IF NOT EXISTS chat_threads (
  account_id uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
  id uuid NOT NULL,
  title text NOT NULL,
  messages jsonb NOT NULL,
  updated_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, id)
);
CREATE INDEX IF NOT EXISTS chat_threads_account_updated_idx ON chat_threads (account_id, updated_at DESC);
