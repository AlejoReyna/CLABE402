-- Errores de la API, para ver qué falla y cuánto, sin guardar nada de lo que la gente escribe.
-- Sin cuenta, sin IP, sin texto: solo la ruta, el código HTTP, el código de error y el modelo.
CREATE TABLE IF NOT EXISTS request_errors (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  route text NOT NULL,
  status integer NOT NULL,
  code text,
  model_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS request_errors_created ON request_errors (created_at DESC);
