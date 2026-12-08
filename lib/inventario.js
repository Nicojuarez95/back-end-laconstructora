import crypto from 'crypto';
import { query, withTx } from '../db/pool.js';
import { bad, notFound, forbidden } from './http.js';
import { cleanItems, toId } from './validate.js';

export const nuevoToken = () => crypto.randomBytes(24).toString('base64url');

/**
 * Suma (cantidad > 0) o resta (cantidad < 0) stock de un material en una ubicación
 * y deja registro en movimientos. Debe llamarse dentro de una transacción (client).
 */
export async function mover(c, { ubicacion_id, material_id, cantidad, tipo, remito_id = null, compra_id = null, usuario = null, nota = null }) {
  if (!cantidad) return;
  if (cantidad < 0) {
    const r = await c.query(
      `UPDATE stock SET cantidad = cantidad + $3 WHERE ubicacion_id = $1 AND material_id = $2 AND cantidad + $3 >= 0 RETURNING cantidad`,
      [ubicacion_id, material_id, cantidad]
    );
    if (!r.rowCount) {
      const info = await c.query(
        `SELECT m.nombre, m.unidad, u.nombre AS ubicacion, COALESCE(s.cantidad,0) AS disponible
           FROM materiales m CROSS JOIN ubicaciones u
           LEFT JOIN stock s ON s.material_id = m.id AND s.ubicacion_id = u.id
          WHERE m.id = $1 AND u.id = $2`,
        [material_id, ubicacion_id]
      );
      const i = info.rows[0];
      throw bad(
        i
          ? `Stock insuficiente de "${i.nombre}" en ${i.ubicacion}: hay ${i.disponible} ${i.unidad} y se necesitan ${-cantidad}.`
          : 'Material o ubicación inexistente.'
      );
    }
  } else {
    await c.query(
      `INSERT INTO stock (ubicacion_id, material_id, cantidad) VALUES ($1,$2,$3)
       ON CONFLICT (ubicacion_id, material_id) DO UPDATE SET cantidad = stock.cantidad + EXCLUDED.cantidad`,
      [ubicacion_id, material_id, cantidad]
    );
  }
  await c.query(
    `INSERT INTO movimientos (ubicacion_id, material_id, cantidad, tipo, remito_id, compra_id, usuario, nota)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [ubicacion_id, material_id, cantidad, tipo, remito_id, compra_id, usuario, nota]
  );
}

/** Devuelve (o crea) la ubicación "stock en proveedor" de un proveedor. */
export async function ubicacionDeProveedor(c, proveedor_id) {
  const ex = await c.query(`SELECT id FROM ubicaciones WHERE proveedor_id = $1`, [proveedor_id]);
  if (ex.rows[0]) return ex.rows[0].id;
  const p = await c.query(`SELECT nombre FROM proveedores WHERE id = $1`, [proveedor_id]);
  if (!p.rows[0]) throw bad('El proveedor no existe.');
  const ins = await c.query(
    `INSERT INTO ubicaciones (tipo, nombre, proveedor_id) VALUES ('proveedor', $1, $2) RETURNING id`,
    [p.rows[0].nombre, proveedor_id]
  );
  return ins.rows[0].id;
}

// ===================== REMITOS =====================

const REMITO_SELECT = `
  SELECT r.*, 'R-' || LPAD(r.id::text, 6, '0') AS numero,
         uo.nombre AS origen_nombre, uo.tipo AS origen_tipo,
         ud.nombre AS destino_nombre, ud.tipo AS destino_tipo, ud.direccion AS destino_direccion,
         (SELECT COUNT(*)::int FROM remito_items ri WHERE ri.remito_id = r.id) AS cantidad_items
    FROM remitos r
    JOIN ubicaciones uo ON uo.id = r.origen_id
    JOIN ubicaciones ud ON ud.id = r.destino_id`;

export async function getRemito(id, db = { query }) {
  const { rows } = await db.query(`${REMITO_SELECT} WHERE r.id = $1`, [id]);
  if (!rows[0]) throw notFound('Remito no encontrado.');
  const items = await db.query(
    `SELECT ri.*, m.nombre AS material_nombre, m.unidad, m.tipo AS material_tipo, m.codigo
       FROM remito_items ri JOIN materiales m ON m.id = ri.material_id
      WHERE ri.remito_id = $1 ORDER BY m.nombre`,
    [id]
  );
  return { ...rows[0], items: items.rows };
}

/**
 * Lista remitos. filtros: ubicacion_id (origen o destino), origen_id, destino_id, estado, limit
 */
export async function listRemitos(f = {}) {
  const where = [];
  const p = [];
  const add = (sql, v) => { p.push(v); where.push(sql.replaceAll('?', `$${p.length}`)); };
  if (f.ubicacion_id) add('(r.origen_id = ? OR r.destino_id = ?)', Number(f.ubicacion_id));
  if (f.origen_id) add('r.origen_id = ?', Number(f.origen_id));
  if (f.destino_id) add('r.destino_id = ?', Number(f.destino_id));
  if (f.estado) add('r.estado = ?', f.estado);
  if (f.destino_tipo) add('ud.tipo = ?', f.destino_tipo);
  const limit = Math.min(Number(f.limit) || 300, 1000);
  const { rows } = await query(
    `${REMITO_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.fecha_envio DESC LIMIT ${limit}`,
    p
  );
  return rows;
}

/** Crea un remito y descuenta el stock del origen. */
export async function crearRemito({ origen_id, destino_id, items, observaciones, transportista, creado_por, usuario_id = null, soloDestinoDeposito = false }) {
  origen_id = toId(origen_id, 'Origen');
  destino_id = toId(destino_id, 'Destino');
  if (origen_id === destino_id) throw bad('El origen y el destino no pueden ser iguales.');
  const lista = cleanItems(items);

  return withTx(async (c) => {
    const u = await c.query(`SELECT id, tipo, estado, nombre FROM ubicaciones WHERE id = ANY($1)`, [[origen_id, destino_id]]);
    const origen = u.rows.find((x) => x.id === origen_id);
    const destino = u.rows.find((x) => x.id === destino_id);
    if (!origen) throw bad('El origen no existe.');
    if (!destino) throw bad('El destino no existe.');
    if (destino.tipo === 'proveedor') throw bad('No se puede enviar un remito a un proveedor.');
    if (soloDestinoDeposito && destino.tipo !== 'deposito') throw bad('Desde la obra solo se puede enviar a un depósito.');
    if (destino.estado !== 'activa') throw bad(`${destino.nombre} está finalizada; no puede recibir remitos.`);

    const ins = await c.query(
      `INSERT INTO remitos (origen_id, destino_id, creado_por, usuario_id, transportista, observaciones)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [origen_id, destino_id, creado_por, usuario_id, transportista || null, observaciones || null]
    );
    const remito_id = ins.rows[0].id;
    for (const it of lista) {
      await c.query(`INSERT INTO remito_items (remito_id, material_id, cantidad) VALUES ($1,$2,$3)`, [remito_id, it.material_id, it.cantidad]);
      await mover(c, { ubicacion_id: origen_id, material_id: it.material_id, cantidad: -it.cantidad, tipo: 'remito_salida', remito_id, usuario: creado_por });
    }
    return getRemito(remito_id, c);
  });
}

/**
 * Recibe (acepta) o rechaza un remito pendiente.
 * - aceptar: items [{id, cantidad_recibida}] opcional (por defecto todo lo enviado)
 *   Lo recibido suma al destino. Si falta algo queda como "recibido_con_diferencias".
 * - rechazar: todo vuelve al origen.
 * soloDestinoId: si se indica, el remito debe tener ese destino (portal del encargado).
 */
export async function recibirRemito(id, { rechazar = false, items = [], recibido_por, observaciones_recepcion }, { usuario, soloDestinoId = null }) {
  id = toId(id, 'Remito');
  if (!recibido_por || !String(recibido_por).trim()) throw bad('Indicá quién recibe.');
  return withTx(async (c) => {
    const { rows } = await c.query(`SELECT * FROM remitos WHERE id = $1 FOR UPDATE`, [id]);
    const r = rows[0];
    if (!r) throw notFound('Remito no encontrado.');
    if (soloDestinoId && r.destino_id !== soloDestinoId) throw forbidden('Este remito no está dirigido a esta obra.');
    if (r.estado !== 'pendiente') throw bad('Este remito ya fue procesado.');

    const its = (await c.query(`SELECT * FROM remito_items WHERE remito_id = $1`, [id])).rows;
    let estado = 'recibido';

    if (rechazar) {
      estado = 'rechazado';
      for (const it of its) {
        await mover(c, { ubicacion_id: r.origen_id, material_id: it.material_id, cantidad: it.cantidad, tipo: 'devolucion', remito_id: id, usuario, nota: 'Remito rechazado' });
      }
    } else {
      const recibidas = new Map((items || []).map((x) => [Number(x.id), x.cantidad_recibida]));
      for (const it of its) {
        let cant = recibidas.has(it.id) ? Number(recibidas.get(it.id)) : it.cantidad;
        if (!Number.isFinite(cant) || cant < 0) throw bad('Cantidad recibida inválida.');
        if (cant > it.cantidad) throw bad('No se puede recibir más de lo enviado.');
        if (cant !== it.cantidad) estado = 'recibido_con_diferencias';
        await c.query(`UPDATE remito_items SET cantidad_recibida = $1 WHERE id = $2`, [cant, it.id]);
        await mover(c, { ubicacion_id: r.destino_id, material_id: it.material_id, cantidad: cant, tipo: 'remito_entrada', remito_id: id, usuario });
      }
    }
    await c.query(
      `UPDATE remitos SET estado = $1, fecha_recepcion = now(), recibido_por = $2, observaciones_recepcion = $3 WHERE id = $4`,
      [estado, String(recibido_por).trim(), observaciones_recepcion || null, id]
    );
    return getRemito(id, c);
  });
}

/** Anula un remito pendiente y devuelve el stock al origen. */
export async function anularRemito(id, { usuario, soloOrigenId = null }) {
  id = toId(id, 'Remito');
  return withTx(async (c) => {
    const { rows } = await c.query(`SELECT * FROM remitos WHERE id = $1 FOR UPDATE`, [id]);
    const r = rows[0];
    if (!r) throw notFound('Remito no encontrado.');
    if (soloOrigenId && r.origen_id !== soloOrigenId) throw forbidden('Solo se pueden anular remitos enviados desde esta obra.');
    if (r.estado !== 'pendiente') throw bad('Solo se pueden anular remitos pendientes.');
    const its = (await c.query(`SELECT * FROM remito_items WHERE remito_id = $1`, [id])).rows;
    for (const it of its) {
      await mover(c, { ubicacion_id: r.origen_id, material_id: it.material_id, cantidad: it.cantidad, tipo: 'devolucion', remito_id: id, usuario, nota: 'Remito anulado' });
    }
    await c.query(`UPDATE remitos SET estado = 'anulado' WHERE id = $1`, [id]);
    return getRemito(id, c);
  });
}

/** Stock de una ubicación con datos del material. */
export async function stockDeUbicacion(ubicacion_id, db = { query }) {
  const { rows } = await db.query(
    `SELECT s.material_id, s.cantidad, m.nombre, m.unidad, m.tipo, m.codigo
       FROM stock s JOIN materiales m ON m.id = s.material_id
      WHERE s.ubicacion_id = $1 AND s.cantidad > 0 ORDER BY m.nombre`,
    [ubicacion_id]
  );
  return rows;
}
