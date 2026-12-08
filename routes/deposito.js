import { Router } from 'express';
import { query, withTx } from '../db/pool.js';
import { crudRouter } from '../lib/crud.js';
import { ah, bad, notFound } from '../lib/http.js';
import { clean, cleanItems, toId } from '../lib/validate.js';
import {
  mover, nuevoToken, ubicacionDeProveedor, getRemito, listRemitos,
  crearRemito, recibirRemito, anularRemito, stockDeUbicacion,
} from '../lib/inventario.js';

const quien = (req) => req.user.nombre_completo || req.user.nombre;

// ---------------- Materiales y herramientas ----------------
export const materiales = crudRouter({
  table: 'materiales',
  label: 'Material',
  schema: {
    nombre: { type: 'text', required: true, label: 'Nombre' },
    tipo: { type: 'enum', values: ['material', 'herramienta'], default: 'material' },
    unidad: { type: 'text', default: 'unidad' },
    codigo: { type: 'text' },
    descripcion: { type: 'text' },
    stock_minimo: { type: 'number', min: 0, default: 0, label: 'Stock mínimo' },
    activo: { type: 'bool', default: true },
  },
  select: `SELECT t.*, COALESCE((SELECT SUM(cantidad) FROM stock s WHERE s.material_id = t.id),0) AS stock_total,
                  COALESCE((SELECT SUM(s.cantidad) FROM stock s JOIN ubicaciones u ON u.id = s.ubicacion_id
                             WHERE s.material_id = t.id AND u.tipo = 'deposito'),0) AS stock_deposito
           FROM materiales t`,
  filters: { tipo: 't.tipo' },
  orderBy: 't.nombre',
});

// ---------------- Ubicaciones: depósitos y obras de inventario ----------------
export const ubicaciones = Router();

const ubicSchema = {
  tipo: { type: 'enum', values: ['deposito', 'obra'], required: true, label: 'Tipo' },
  nombre: { type: 'text', required: true, label: 'Nombre' },
  direccion: { type: 'text' },
  descripcion: { type: 'text' },
  encargado_nombre: { type: 'text' },
  encargado_telefono: { type: 'text' },
  estado: { type: 'enum', values: ['activa', 'finalizada'], default: 'activa' },
};

const UBIC_SELECT = `
  SELECT u.*, p.nombre AS proveedor_nombre,
    COALESCE((SELECT COUNT(*) FROM stock s WHERE s.ubicacion_id = u.id AND s.cantidad > 0),0)::int AS items_en_stock,
    COALESCE((SELECT COUNT(*) FROM remitos r WHERE r.destino_id = u.id AND r.estado = 'pendiente'),0)::int AS remitos_por_recibir
  FROM ubicaciones u LEFT JOIN proveedores p ON p.id = u.proveedor_id`;

ubicaciones.get('/', ah(async (req, res) => {
  const p = [];
  let where = '';
  if (req.query.tipo) { p.push(req.query.tipo); where = 'WHERE u.tipo = $1'; }
  const { rows } = await query(`${UBIC_SELECT} ${where} ORDER BY u.tipo, u.estado, u.nombre`, p);
  res.json(rows);
}));

ubicaciones.get('/:id', ah(async (req, res) => {
  const id = toId(req.params.id);
  const { rows } = await query(`${UBIC_SELECT} WHERE u.id = $1`, [id]);
  if (!rows[0]) throw notFound('Ubicación no encontrada.');
  res.json({ ...rows[0], stock: await stockDeUbicacion(id) });
}));

ubicaciones.post('/', ah(async (req, res) => {
  const d = clean(req.body, ubicSchema);
  const token = d.tipo === 'obra' ? nuevoToken() : null;
  const { rows } = await query(
    `INSERT INTO ubicaciones (tipo, nombre, direccion, descripcion, encargado_nombre, encargado_telefono, estado, token)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [d.tipo, d.nombre, d.direccion, d.descripcion, d.encargado_nombre, d.encargado_telefono, d.estado, token]
  );
  const out = await query(`${UBIC_SELECT} WHERE u.id = $1`, [rows[0].id]);
  res.status(201).json(out.rows[0]);
}));

ubicaciones.put('/:id', ah(async (req, res) => {
  const id = toId(req.params.id);
  const d = clean(req.body, ubicSchema, { partial: true });
  delete d.tipo; // el tipo no se cambia
  const cols = Object.keys(d);
  if (cols.length) {
    const r = await query(
      `UPDATE ubicaciones SET ${cols.map((c, i) => `${c} = $${i + 1}`).join(', ')} WHERE id = $${cols.length + 1} AND tipo <> 'proveedor'`,
      [...cols.map((c) => d[c]), id]
    );
    if (!r.rowCount) throw notFound('Ubicación no encontrada.');
  }
  const out = await query(`${UBIC_SELECT} WHERE u.id = $1`, [id]);
  res.json(out.rows[0]);
}));

// Genera un nuevo link para el encargado (el anterior deja de funcionar)
ubicaciones.post('/:id/regenerar-link', ah(async (req, res) => {
  const { rows } = await query(
    `UPDATE ubicaciones SET token = $1 WHERE id = $2 AND tipo = 'obra' RETURNING id, token`,
    [nuevoToken(), toId(req.params.id)]
  );
  if (!rows[0]) throw notFound('Obra no encontrada.');
  res.json(rows[0]);
}));

ubicaciones.delete('/:id', ah(async (req, res) => {
  const id = toId(req.params.id);
  const s = await query(`SELECT 1 FROM stock WHERE ubicacion_id = $1 AND cantidad > 0 LIMIT 1`, [id]);
  if (s.rowCount) throw bad('No se puede eliminar: todavía tiene stock. Movelo o ajustalo primero.');
  const r = await query(`SELECT 1 FROM remitos WHERE origen_id = $1 OR destino_id = $1 LIMIT 1`, [id]);
  if (r.rowCount) throw bad('No se puede eliminar porque tiene remitos. Podés marcarla como "finalizada".');
  const del = await query(`DELETE FROM ubicaciones WHERE id = $1`, [id]);
  if (!del.rowCount) throw notFound('Ubicación no encontrada.');
  res.json({ message: 'Ubicación eliminada.' });
}));

// ---------------- Stock ----------------
export const stock = Router();

// GET /api/stock?ubicacion_id=&material_id=&tipo_ubicacion=
stock.get('/', ah(async (req, res) => {
  const where = ['s.cantidad > 0'];
  const p = [];
  for (const [q, col] of [['ubicacion_id', 's.ubicacion_id'], ['material_id', 's.material_id'], ['tipo_ubicacion', 'u.tipo']]) {
    if (req.query[q]) { p.push(req.query[q]); where.push(`${col} = $${p.length}`); }
  }
  const { rows } = await query(
    `SELECT s.ubicacion_id, s.material_id, s.cantidad, m.nombre AS material_nombre, m.unidad, m.tipo AS material_tipo, m.codigo,
            m.stock_minimo, u.nombre AS ubicacion_nombre, u.tipo AS ubicacion_tipo
       FROM stock s JOIN materiales m ON m.id = s.material_id JOIN ubicaciones u ON u.id = s.ubicacion_id
      WHERE ${where.join(' AND ')} ORDER BY m.nombre, u.tipo, u.nombre`,
    p
  );
  res.json(rows);
}));

// Ajuste manual (inventario inicial, roturas, conteo): fija la cantidad exacta
stock.post('/ajuste', ah(async (req, res) => {
  const d = clean(req.body, {
    ubicacion_id: { type: 'int', required: true, label: 'Ubicación' },
    material_id: { type: 'int', required: true, label: 'Material' },
    cantidad: { type: 'number', min: 0, required: true, label: 'Cantidad' },
    nota: { type: 'text' },
  });
  await withTx(async (c) => {
    const u = await c.query(`SELECT tipo FROM ubicaciones WHERE id = $1`, [d.ubicacion_id]);
    if (!u.rows[0]) throw bad('La ubicación no existe.');
    const cur = await c.query(`SELECT cantidad FROM stock WHERE ubicacion_id = $1 AND material_id = $2 FOR UPDATE`, [d.ubicacion_id, d.material_id]);
    const actual = cur.rows[0]?.cantidad || 0;
    await mover(c, { ...d, cantidad: d.cantidad - actual, tipo: 'ajuste', usuario: quien(req), nota: d.nota || 'Ajuste manual' });
  });
  res.json({ message: 'Stock ajustado.' });
}));

// Movimientos (historial)
stock.get('/movimientos', ah(async (req, res) => {
  const where = [];
  const p = [];
  for (const [q, col] of [['ubicacion_id', 'mv.ubicacion_id'], ['material_id', 'mv.material_id'], ['tipo', 'mv.tipo']]) {
    if (req.query[q]) { p.push(req.query[q]); where.push(`${col} = $${p.length}`); }
  }
  const { rows } = await query(
    `SELECT mv.*, m.nombre AS material_nombre, m.unidad, u.nombre AS ubicacion_nombre, u.tipo AS ubicacion_tipo
       FROM movimientos mv JOIN materiales m ON m.id = mv.material_id JOIN ubicaciones u ON u.id = mv.ubicacion_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY mv.fecha DESC, mv.id DESC LIMIT 500`,
    p
  );
  res.json(rows);
}));

// ---------------- Compras a proveedores ----------------
// Los materiales comprados quedan en "stock en proveedor" hasta que se retiran con un remito.
export const compras = Router();

const COMPRA_SELECT = `
  SELECT c.*, p.nombre AS proveedor_nombre, u.nombre AS usuario_nombre,
         (SELECT COUNT(*)::int FROM compra_items ci WHERE ci.compra_id = c.id) AS cantidad_items
    FROM compras c JOIN proveedores p ON p.id = c.proveedor_id LEFT JOIN usuarios u ON u.id = c.usuario_id`;

async function getCompra(id, db = { query }) {
  const { rows } = await db.query(`${COMPRA_SELECT} WHERE c.id = $1`, [id]);
  if (!rows[0]) throw notFound('Compra no encontrada.');
  const items = await db.query(
    `SELECT ci.*, m.nombre AS material_nombre, m.unidad FROM compra_items ci JOIN materiales m ON m.id = ci.material_id
      WHERE ci.compra_id = $1 ORDER BY m.nombre`,
    [id]
  );
  return { ...rows[0], items: items.rows };
}

compras.get('/', ah(async (req, res) => {
  const p = [];
  let where = '';
  if (req.query.proveedor_id) { p.push(req.query.proveedor_id); where = 'WHERE c.proveedor_id = $1'; }
  const { rows } = await query(`${COMPRA_SELECT} ${where} ORDER BY c.fecha DESC, c.id DESC`, p);
  res.json(rows);
}));

compras.get('/:id', ah(async (req, res) => res.json(await getCompra(toId(req.params.id)))));

compras.post('/', ah(async (req, res) => {
  const d = clean(req.body, {
    proveedor_id: { type: 'int', required: true, label: 'Proveedor' },
    fecha: { type: 'date', label: 'Fecha' },
    numero_comprobante: { type: 'text' },
    observaciones: { type: 'text' },
  });
  const items = cleanItems(req.body.items, { withPrice: true });
  const total = items.reduce((a, i) => a + i.cantidad * i.precio_unitario, 0);

  const compra = await withTx(async (c) => {
    const ubic = await ubicacionDeProveedor(c, d.proveedor_id);
    const ins = await c.query(
      `INSERT INTO compras (proveedor_id, fecha, numero_comprobante, observaciones, total, usuario_id)
       VALUES ($1, COALESCE($2::date, CURRENT_DATE), $3, $4, $5, $6) RETURNING id`,
      [d.proveedor_id, d.fecha, d.numero_comprobante, d.observaciones, Math.round(total * 100) / 100, req.user.id]
    );
    const compra_id = ins.rows[0].id;
    for (const it of items) {
      await c.query(`INSERT INTO compra_items (compra_id, material_id, cantidad, precio_unitario) VALUES ($1,$2,$3,$4)`,
        [compra_id, it.material_id, it.cantidad, it.precio_unitario]);
      await mover(c, { ubicacion_id: ubic, material_id: it.material_id, cantidad: it.cantidad, tipo: 'compra', compra_id, usuario: quien(req) });
    }
    return getCompra(compra_id, c);
  });
  res.status(201).json(compra);
}));

// Eliminar compra: revierte el stock en proveedor (solo si todavía está ahí)
compras.delete('/:id', ah(async (req, res) => {
  const id = toId(req.params.id);
  await withTx(async (c) => {
    const { rows } = await c.query(`SELECT * FROM compras WHERE id = $1 FOR UPDATE`, [id]);
    if (!rows[0]) throw notFound('Compra no encontrada.');
    const ubic = await ubicacionDeProveedor(c, rows[0].proveedor_id);
    const its = (await c.query(`SELECT * FROM compra_items WHERE compra_id = $1`, [id])).rows;
    for (const it of its) {
      await mover(c, { ubicacion_id: ubic, material_id: it.material_id, cantidad: -it.cantidad, tipo: 'ajuste', usuario: quien(req), nota: `Compra #${id} eliminada` });
    }
    await c.query(`DELETE FROM compras WHERE id = $1`, [id]);
  });
  res.json({ message: 'Compra eliminada y stock revertido.' });
}));

// ---------------- Remitos ----------------
export const remitos = Router();

remitos.get('/', ah(async (req, res) => res.json(await listRemitos(req.query))));
remitos.get('/:id', ah(async (req, res) => res.json(await getRemito(toId(req.params.id)))));

remitos.post('/', ah(async (req, res) => {
  const r = await crearRemito({ ...req.body, creado_por: quien(req), usuario_id: req.user.id });
  res.status(201).json(r);
}));

remitos.post('/:id/recibir', ah(async (req, res) => {
  res.json(await recibirRemito(req.params.id, req.body, { usuario: quien(req) }));
}));

remitos.post('/:id/anular', ah(async (req, res) => {
  res.json(await anularRemito(req.params.id, { usuario: quien(req) }));
}));

// ---------------- Resumen para el panel ----------------
export const resumenDeposito = Router();
resumenDeposito.get('/', ah(async (_req, res) => {
  const [a, b, c] = await Promise.all([
    query(`SELECT
        (SELECT COUNT(*) FROM materiales WHERE activo)::int AS materiales,
        (SELECT COUNT(*) FROM ubicaciones WHERE tipo = 'deposito')::int AS depositos,
        (SELECT COUNT(*) FROM ubicaciones WHERE tipo = 'obra' AND estado = 'activa')::int AS obras_activas,
        (SELECT COUNT(*) FROM remitos WHERE estado = 'pendiente')::int AS remitos_pendientes,
        (SELECT COUNT(*) FROM remitos r JOIN ubicaciones u ON u.id = r.destino_id WHERE r.estado = 'pendiente' AND u.tipo = 'deposito')::int AS por_aprobar_en_deposito`),
    query(`SELECT m.id, m.nombre, m.unidad, m.stock_minimo,
             COALESCE(SUM(s.cantidad) FILTER (WHERE u.tipo = 'deposito'),0) AS stock_deposito
           FROM materiales m LEFT JOIN stock s ON s.material_id = m.id LEFT JOIN ubicaciones u ON u.id = s.ubicacion_id
           WHERE m.activo AND m.stock_minimo > 0
           GROUP BY m.id HAVING COALESCE(SUM(s.cantidad) FILTER (WHERE u.tipo = 'deposito'),0) < m.stock_minimo
           ORDER BY m.nombre LIMIT 20`),
    listRemitos({ limit: 8 }),
  ]);
  res.json({ ...a.rows[0], bajo_minimo: b.rows, ultimos_remitos: c });
}));
