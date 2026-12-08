// Crea o actualiza un usuario desde la terminal.
// Uso: npm run crear-usuario -- <nombre> <password> <rol> ["Nombre completo"]
// Roles: admin | administracion | deposito
import bcrypt from 'bcryptjs';
import pool from './pool.js';

const [nombre, password, rol, nombreCompleto] = process.argv.slice(2);
const ROLES = ['admin', 'administracion', 'deposito', 'arquitecto'];

if (!nombre || !password || !ROLES.includes(rol)) {
  console.log('Uso: npm run crear-usuario -- <nombre> <password> <rol> ["Nombre completo"]');
  console.log('Roles válidos:', ROLES.join(', '));
  process.exit(1);
}

try {
  const hash = await bcrypt.hash(password, 10);
  await pool.query(
    `INSERT INTO usuarios (nombre, password_hash, rol, nombre_completo)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (nombre) DO UPDATE SET password_hash = EXCLUDED.password_hash,
       rol = EXCLUDED.rol, nombre_completo = COALESCE(EXCLUDED.nombre_completo, usuarios.nombre_completo), activo = TRUE`,
    [nombre.trim().toLowerCase(), hash, rol, nombreCompleto || null]
  );
  console.log(`Usuario "${nombre}" (${rol}) listo.`);
} catch (err) {
  console.error('Error:', err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
