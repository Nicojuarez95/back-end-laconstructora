import pg from 'pg';
import 'dotenv/config';

// NUMERIC -> number (por defecto pg lo devuelve como string)
pg.types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));
// DATE -> 'YYYY-MM-DD' tal cual (evita corrimientos de zona horaria)
pg.types.setTypeParser(1082, (v) => v);

if (!process.env.DATABASE_URL) {
  console.error('Falta la variable de entorno DATABASE_URL');
}

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL?.includes('localhost') ? false : { rejectUnauthorized: false },
  max: process.env.VERCEL ? 3 : 10,
  idleTimeoutMillis: 10_000,
});

pool.on('error', (err) => console.error('Error en el pool de Postgres:', err.message));

export const query = (text, params) => pool.query(text, params);

/** Ejecuta fn dentro de una transacción. Si fn lanza, hace ROLLBACK. */
export async function withTx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export default pool;
