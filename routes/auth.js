import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { query } from '../db/pool.js';
import { ah, bad, HttpError } from '../lib/http.js';
import { authenticate } from '../middlewares/auth.js';

const router = Router();

router.post(
  '/login',
  ah(async (req, res) => {
    const nombre = String(req.body?.nombre || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!nombre || !password) throw bad('Ingresá usuario y contraseña.');

    const { rows } = await query('SELECT * FROM usuarios WHERE nombre = $1', [nombre]);
    const user = rows[0];
    const ok = user && user.activo && (await bcrypt.compare(password, user.password_hash));
    if (!ok) throw new HttpError(401, 'Usuario o contraseña incorrectos.');

    const token = jwt.sign({ id: user.id, rol: user.rol }, process.env.JWT_SECRET, { expiresIn: '12h' });
    res.json({
      token,
      user: { id: user.id, nombre: user.nombre, nombre_completo: user.nombre_completo, rol: user.rol },
    });
  })
);

router.get('/me', authenticate, (req, res) => res.json(req.user));

export default router;
