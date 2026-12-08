import { Router } from 'express';
import { query } from '../db/pool.js';
import { ah, notFound } from './http.js';
import { clean, toId } from './validate.js';

/**
 * Genera un router CRUD estándar.
 * - table: tabla real
 * - schema: campos editables (ver lib/validate.js)
 * - select: SELECT base con alias "t" para la tabla (puede tener JOINs)
 * - filters: { queryParam: 'columna SQL' } filtros por igualdad
 * - orderBy: ORDER BY
 * - check(data, {id}): validaciones extra antes de guardar
 */
export function crudRouter({ table, schema, select, filters = {}, orderBy = 't.id DESC', check, label = 'Registro' }) {
  const router = Router();
  const base = select || `SELECT t.* FROM ${table} t`;

  router.get(
    '/',
    ah(async (req, res) => {
      const where = [];
      const params = [];
      for (const [param, col] of Object.entries(filters)) {
        if (req.query[param] !== undefined && req.query[param] !== '') {
          params.push(req.query[param]);
          where.push(`${col} = $${params.length}`);
        }
      }
      const sql = `${base} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${orderBy}`;
      const { rows } = await query(sql, params);
      res.json(rows);
    })
  );

  const getOne = async (id) => {
    const { rows } = await query(`${base} WHERE t.id = $1`, [id]);
    return rows[0];
  };

  router.get(
    '/:id',
    ah(async (req, res) => {
      const row = await getOne(toId(req.params.id));
      if (!row) throw notFound(`${label} no encontrado.`);
      res.json(row);
    })
  );

  router.post(
    '/',
    ah(async (req, res) => {
      const data = clean(req.body, schema);
      if (check) await check(data, {});
      // Los campos vacíos no se insertan para que apliquen los DEFAULT de la base
      const cols = Object.keys(data).filter((c) => data[c] !== null);
      const { rows } = await query(
        `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')}) RETURNING id`,
        cols.map((c) => data[c])
      );
      res.status(201).json(await getOne(rows[0].id));
    })
  );

  router.put(
    '/:id',
    ah(async (req, res) => {
      const id = toId(req.params.id);
      const data = clean(req.body, schema, { partial: true });
      if (check) await check(data, { id });
      const cols = Object.keys(data);
      if (cols.length) {
        const { rowCount } = await query(
          `UPDATE ${table} SET ${cols.map((c, i) => `${c} = $${i + 1}`).join(', ')} WHERE id = $${cols.length + 1}`,
          [...cols.map((c) => data[c]), id]
        );
        if (!rowCount) throw notFound(`${label} no encontrado.`);
      }
      const row = await getOne(id);
      if (!row) throw notFound(`${label} no encontrado.`);
      res.json(row);
    })
  );

  router.delete(
    '/:id',
    ah(async (req, res) => {
      const { rowCount } = await query(`DELETE FROM ${table} WHERE id = $1`, [toId(req.params.id)]);
      if (!rowCount) throw notFound(`${label} no encontrado.`);
      res.json({ message: `${label} eliminado.` });
    })
  );

  return router;
}
