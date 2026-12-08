import jwt from 'jsonwebtoken';
import { query } from '../db/pool.js';
import { ah, HttpError } from '../lib/http.js';

export const ROLES = ['admin', 'administracion', 'deposito', 'arquitecto'];

/** Verifica el JWT y que el usuario siga activo. */
export const authenticate = ah(async (req, _res, next) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) throw new HttpError(401, 'Tenés que iniciar sesión.');

  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    throw new HttpError(401, 'Tu sesión expiró. Volvé a iniciar sesión.');
  }

  const { rows } = await query('SELECT id, nombre, nombre_completo, rol, activo FROM usuarios WHERE id = $1', [payload.id]);
  const user = rows[0];
  if (!user || !user.activo) throw new HttpError(401, 'Usuario inexistente o deshabilitado.');

  req.user = user;
  next();
});

/** Permite el paso solo a los roles indicados. 'admin' siempre pasa. */
export const allow = (...roles) => (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, 'Tenés que iniciar sesión.'));
  if (req.user.rol === 'admin' || roles.includes(req.user.rol)) return next();
  next(new HttpError(403, 'No tenés permiso para acceder a esta sección.'));
};
