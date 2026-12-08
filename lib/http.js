export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const bad = (msg) => new HttpError(400, msg);
export const notFound = (msg = 'No encontrado.') => new HttpError(404, msg);
export const forbidden = (msg = 'No tenés permiso para esta acción.') => new HttpError(403, msg);

/** Envuelve handlers async para que los errores lleguen al middleware de errores. */
export const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** Middleware final de errores: traduce errores de Postgres a mensajes claros. */
export function errorHandler(err, req, res, _next) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ message: err.message });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'El cuerpo de la solicitud no es JSON válido.' });
  }
  switch (err.code) {
    case '23505':
      return res.status(409).json({ message: 'Ya existe un registro con esos datos (duplicado).', detalle: err.detail });
    case '23503':
      return res.status(409).json({
        message: 'No se puede completar: el registro está relacionado con otros datos o la referencia no existe.',
      });
    case '23514':
    case '23502':
    case '22P02':
    case '22007':
    case '22008':
      return res.status(400).json({ message: 'Datos inválidos. Revisá los campos ingresados.' });
  }
  console.error(err);
  res.status(500).json({ message: 'Error interno del servidor.' });
}
