import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { query } from '../db/pool.js';
import { ah, bad, notFound } from '../lib/http.js';
import { clean, toId } from '../lib/validate.js';
import { ROLES } from '../middlewares/auth.js';

// Solo admin (se protege en routes/index.js)
const router = Router();
const COLS = 'id, nombre, nombre_completo, rol, activo, created_at';

const schema = {
  nombre: { type: 'text', required: true, label: 'Usuario' },
  nombre_completo: { type: 'text' },
  rol: { type: 'enum', values: ROLES, required: true, label: 'Rol' },
  activo: { type: 'bool', default: true },
};

router.get('/', ah(async (_req, res) => {
  const { rows } = await query(`SELECT ${COLS} FROM usuarios ORDER BY id`);
  res.json(rows);
}));

router.post('/', ah(async (req, res) => {
  const data = clean(req.body, schema);
  const password = String(req.body.password || '');
  if (password.length < 6) throw bad('La contraseña debe tener al menos 6 caracteres.');
  const hash = await bcrypt.hash(password, 10);
  const { rows } = await query(
    `INSERT INTO usuarios (nombre, nombre_completo, rol, activo, password_hash) VALUES ($1,$2,$3,$4,$5) RETURNING ${COLS}`,
    [data.nombre.toLowerCase(), data.nombre_completo, data.rol, data.activo, hash]
  );
  res.status(201).json(rows[0]);
}));

router.put('/:id', ah(async (req, res) => {
  const id = toId(req.params.id);
  const data = clean(req.body, schema, { partial: true });
  if (data.nombre) data.nombre = data.nombre.toLowerCase();
  if (id === req.user.id && (data.activo === false || (data.rol && data.rol !== 'admin'))) {
    throw bad('No podés quitarte el rol de admin ni deshabilitar tu propio usuario.');
  }
  if (req.body.password) {
    if (String(req.body.password).length < 6) throw bad('La contraseña debe tener al menos 6 caracteres.');
    data.password_hash = await bcrypt.hash(String(req.body.password), 10);
  }
  const cols = Object.keys(data);
  if (!cols.length) throw bad('No hay cambios para guardar.');
  const { rows } = await query(
    `UPDATE usuarios SET ${cols.map((c, i) => `${c} = $${i + 1}`).join(', ')} WHERE id = $${cols.length + 1} RETURNING ${COLS}`,
    [...cols.map((c) => data[c]), id]
  );
  if (!rows[0]) throw notFound('Usuario no encontrado.');
  res.json(rows[0]);
}));

router.delete('/:id', ah(async (req, res) => {
  const id = toId(req.params.id);
  if (id === req.user.id) throw bad('No podés eliminar tu propio usuario.');
  const { rowCount } = await query('DELETE FROM usuarios WHERE id = $1', [id]);
  if (!rowCount) throw notFound('Usuario no encontrado.');
  res.json({ message: 'Usuario eliminado.' });
}));

export default router;
