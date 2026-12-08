import { Router } from 'express';
import { query, withTx } from '../db/pool.js';
import { crudRouter } from '../lib/crud.js';
import { ah, bad, notFound } from '../lib/http.js';
import { clean, toId } from '../lib/validate.js';

// ---------------- Obras (contables) ----------------
export const obras = crudRouter({
  table: 'obras',
  label: 'Obra',
  schema: {
    nombre: { type: 'text', required: true, label: 'Nombre' },
    ubicacion: { type: 'text' },
    cuit: { type: 'text' },
    descripcion: { type: 'text' },
    fecha_inicio: { type: 'date', label: 'Fecha de inicio' },
    estado: { type: 'enum', values: ['En progreso', 'Finalizada', 'Pausada'], default: 'En progreso' },
  },
  filters: { estado: 't.estado' },
  orderBy: 't.fecha_inicio DESC, t.id DESC',
});

// ---------------- Proveedores (compartido con depósito) ----------------
export const proveedores = crudRouter({
  table: 'proveedores',
  label: 'Proveedor',
  schema: {
    nombre: { type: 'text', required: true, label: 'Nombre' },
    cuit: { type: 'text' },
    telefono: { type: 'text' },
    email: { type: 'text' },
    localidad: { type: 'text' },
  },
  orderBy: 't.nombre',
});

// ---------------- Ingresos ----------------
export const ingresos = crudRouter({
  table: 'ingresos',
  label: 'Ingreso',
  schema: {
    monto: { type: 'number', positive: true, required: true, label: 'Monto' },
    fecha: { type: 'date', required: true, label: 'Fecha' },
    descripcion: { type: 'text' },
    obra_id: { type: 'int' },
    forma_pago: { type: 'enum', values: ['transferencia', 'cheque', 'efectivo'], required: true, label: 'Forma de pago' },
    cheque_numero: { type: 'text' },
  },
  select: `SELECT t.*, o.nombre AS obra_nombre FROM ingresos t LEFT JOIN obras o ON o.id = t.obra_id`,
  filters: { obra_id: 't.obra_id' },
  orderBy: 't.fecha DESC, t.id DESC',
  check: (d) => {
    if (d.forma_pago && d.forma_pago !== 'cheque') d.cheque_numero = null;
  },
});

// ---------------- Gastos ----------------
export const gastos = crudRouter({
  table: 'gastos',
  label: 'Gasto',
  schema: {
    monto: { type: 'number', positive: true, required: true, label: 'Monto' },
    fecha: { type: 'date', required: true, label: 'Fecha' },
    descripcion: { type: 'text' },
    obra_id: { type: 'int' },
    proveedor_id: { type: 'int' },
  },
  select: `SELECT t.*, o.nombre AS obra_nombre, p.nombre AS proveedor_nombre
           FROM gastos t LEFT JOIN obras o ON o.id = t.obra_id LEFT JOIN proveedores p ON p.id = t.proveedor_id`,
  filters: { obra_id: 't.obra_id', proveedor_id: 't.proveedor_id' },
  orderBy: 't.fecha DESC, t.id DESC',
  check: (d, { id }) => {
    if (!id && !d.obra_id && !d.proveedor_id) throw bad('El gasto debe tener una obra o un proveedor.');
  },
});

// ---------------- Cheques recibidos ----------------
const chequesRecibidosBase = crudRouter({
  table: 'cheques_recibidos',
  label: 'Cheque',
  schema: {
    numero: { type: 'text', required: true, label: 'Número' },
    banco: { type: 'text', required: true, label: 'Banco' },
    monto: { type: 'number', positive: true, required: true, label: 'Monto' },
    fecha_emision: { type: 'date', label: 'Fecha de emisión' },
    fecha_cobro: { type: 'date', required: true, label: 'Fecha de cobro' },
    estado: { type: 'enum', values: ['en cartera', 'depositado', 'cobrado', 'rechazado', 'endosado'], default: 'en cartera' },
    obra_id: { type: 'int' },
    proveedor_id: { type: 'int' },
    descripcion: { type: 'text' },
  },
  select: `SELECT t.*, o.nombre AS obra_nombre, p.nombre AS proveedor_nombre
           FROM cheques_recibidos t LEFT JOIN obras o ON o.id = t.obra_id LEFT JOIN proveedores p ON p.id = t.proveedor_id`,
  filters: { estado: 't.estado', obra_id: 't.obra_id' },
  orderBy: 't.fecha_cobro DESC, t.id DESC',
});

export const chequesRecibidos = Router();
// Endosar: el cheque recibido pasa a "endosado" y se genera el cheque entregado al proveedor
chequesRecibidos.post(
  '/:id/endosar',
  ah(async (req, res) => {
    const id = toId(req.params.id);
    const d = clean(req.body, {
      proveedor_id: { type: 'int', required: true, label: 'Proveedor' },
      fecha_vencimiento: { type: 'date', label: 'Fecha de vencimiento' },
      obra_id: { type: 'int' },
      descripcion: { type: 'text' },
    });
    const result = await withTx(async (c) => {
      const { rows } = await c.query('SELECT * FROM cheques_recibidos WHERE id = $1 FOR UPDATE', [id]);
      const ch = rows[0];
      if (!ch) throw notFound('Cheque no encontrado.');
      if (ch.estado !== 'en cartera') throw bad('Solo se pueden endosar cheques "en cartera".');
      await c.query(`UPDATE cheques_recibidos SET estado = 'endosado', proveedor_id = $1 WHERE id = $2`, [d.proveedor_id, id]);
      const ins = await c.query(
        `INSERT INTO cheques_entregados (numero, banco, monto, fecha_emision, fecha_vencimiento, proveedor_id, obra_id, cheque_recibido_id, descripcion)
         VALUES ($1,$2,$3,CURRENT_DATE,$4,$5,$6,$7,$8) RETURNING *`,
        [ch.numero, ch.banco, ch.monto, d.fecha_vencimiento || ch.fecha_cobro, d.proveedor_id, d.obra_id ?? ch.obra_id, id,
         d.descripcion || `Endoso del cheque recibido #${ch.numero}`]
      );
      return ins.rows[0];
    });
    res.status(201).json(result);
  })
);
chequesRecibidos.use(chequesRecibidosBase);

// ---------------- Cheques entregados ----------------
export const chequesEntregados = crudRouter({
  table: 'cheques_entregados',
  label: 'Cheque',
  schema: {
    numero: { type: 'text', required: true, label: 'Número' },
    banco: { type: 'text', required: true, label: 'Banco' },
    monto: { type: 'number', positive: true, required: true, label: 'Monto' },
    fecha_emision: { type: 'date', label: 'Fecha de emisión' },
    fecha_vencimiento: { type: 'date', required: true, label: 'Fecha de vencimiento' },
    estado: { type: 'enum', values: ['entregado', 'cobrado', 'anulado'], default: 'entregado' },
    proveedor_id: { type: 'int', required: true, label: 'Proveedor' },
    obra_id: { type: 'int' },
    descripcion: { type: 'text' },
  },
  select: `SELECT t.*, o.nombre AS obra_nombre, p.nombre AS proveedor_nombre
           FROM cheques_entregados t LEFT JOIN obras o ON o.id = t.obra_id LEFT JOIN proveedores p ON p.id = t.proveedor_id`,
  filters: { estado: 't.estado', proveedor_id: 't.proveedor_id' },
  orderBy: 't.fecha_vencimiento DESC, t.id DESC',
});

// ---------------- Próximos vencimientos (30 días) ----------------
export const vencimientos = Router();
vencimientos.get(
  '/',
  ah(async (req, res) => {
    const dias = Math.min(Math.max(Number(req.query.dias) || 30, 1), 365);
    const { rows } = await query(
      `SELECT 'recibido' AS tipo, t.id, t.numero, t.banco, t.monto, t.fecha_cobro AS fecha, t.estado, o.nombre AS obra_nombre, NULL AS proveedor_nombre
         FROM cheques_recibidos t LEFT JOIN obras o ON o.id = t.obra_id
        WHERE t.estado IN ('en cartera','depositado') AND t.fecha_cobro BETWEEN CURRENT_DATE AND CURRENT_DATE + $1::int
       UNION ALL
       SELECT 'entregado', t.id, t.numero, t.banco, t.monto, t.fecha_vencimiento, t.estado, o.nombre, p.nombre
         FROM cheques_entregados t LEFT JOIN obras o ON o.id = t.obra_id LEFT JOIN proveedores p ON p.id = t.proveedor_id
        WHERE t.estado = 'entregado' AND t.fecha_vencimiento BETWEEN CURRENT_DATE AND CURRENT_DATE + $1::int
       ORDER BY fecha`,
      [dias]
    );
    res.json(rows);
  })
);

// ---------------- Balances ----------------
// GET /api/balances?desde=YYYY-MM-DD&hasta=YYYY-MM-DD&obra_id=N  (todos opcionales)
// Ingresos = ingresos + cheques recibidos (salvo rechazados o ya cargados como ingreso)
// Gastos   = gastos + cheques entregados (salvo anulados)
export const balances = Router();
balances.get(
  '/',
  ah(async (req, res) => {
    const f = clean(req.query, { desde: { type: 'date' }, hasta: { type: 'date' }, obra_id: { type: 'int' } });
    const p = [f.desde, f.hasta, f.obra_id];
    const rango = (col) =>
      `($1::date IS NULL OR ${col} >= $1::date) AND ($2::date IS NULL OR ${col} <= $2::date) AND ($3::int IS NULL OR t.obra_id = $3::int)`;

    const { rows } = await query(
      `SELECT 'ingreso' AS tipo, t.id, t.fecha, t.monto, COALESCE(t.descripcion, 'Ingreso (' || t.forma_pago || ')') AS descripcion,
              o.nombre AS obra_nombre, NULL AS proveedor_nombre
         FROM ingresos t LEFT JOIN obras o ON o.id = t.obra_id WHERE ${rango('t.fecha')}
       UNION ALL
       SELECT 'cheque_recibido', t.id, t.fecha_emision, t.monto, 'Cheque recibido #' || t.numero || ' (' || t.banco || ')',
              o.nombre, NULL
         FROM cheques_recibidos t LEFT JOIN obras o ON o.id = t.obra_id
        WHERE ${rango('t.fecha_emision')} AND t.estado <> 'rechazado'
          AND NOT EXISTS (SELECT 1 FROM ingresos i WHERE i.cheque_numero = t.numero)
       UNION ALL
       SELECT 'gasto', t.id, t.fecha, t.monto, COALESCE(t.descripcion, 'Gasto'), o.nombre, p.nombre
         FROM gastos t LEFT JOIN obras o ON o.id = t.obra_id LEFT JOIN proveedores p ON p.id = t.proveedor_id
        WHERE ${rango('t.fecha')}
       UNION ALL
       SELECT 'cheque_entregado', t.id, t.fecha_emision, t.monto, 'Cheque entregado #' || t.numero || ' (' || t.banco || ')',
              o.nombre, p.nombre
         FROM cheques_entregados t LEFT JOIN obras o ON o.id = t.obra_id LEFT JOIN proveedores p ON p.id = t.proveedor_id
        WHERE ${rango('t.fecha_emision')} AND t.estado <> 'anulado'
       ORDER BY fecha, tipo`,
      p
    );

    const sum = (tipos) => rows.filter((r) => tipos.includes(r.tipo)).reduce((a, r) => a + r.monto, 0);
    const ingresosTotal = sum(['ingreso', 'cheque_recibido']);
    const gastosTotal = sum(['gasto', 'cheque_entregado']);
    res.json({
      filtros: f,
      balance: Math.round((ingresosTotal - gastosTotal) * 100) / 100,
      ingresos: {
        total: ingresosTotal,
        ingresos: sum(['ingreso']),
        cheques_recibidos: sum(['cheque_recibido']),
        detalles: rows.filter((r) => r.tipo === 'ingreso' || r.tipo === 'cheque_recibido'),
      },
      gastos: {
        total: gastosTotal,
        gastos: sum(['gasto']),
        cheques_entregados: sum(['cheque_entregado']),
        detalles: rows.filter((r) => r.tipo === 'gasto' || r.tipo === 'cheque_entregado'),
      },
    });
  })
);

// Balance por cada obra (para el resumen)
balances.get(
  '/por-obra',
  ah(async (_req, res) => {
    const { rows } = await query(`
      SELECT o.id, o.nombre, o.estado,
        COALESCE((SELECT SUM(monto) FROM ingresos WHERE obra_id = o.id),0)
        + COALESCE((SELECT SUM(monto) FROM cheques_recibidos c WHERE c.obra_id = o.id AND c.estado <> 'rechazado'
                    AND NOT EXISTS (SELECT 1 FROM ingresos i WHERE i.cheque_numero = c.numero)),0) AS ingresos,
        COALESCE((SELECT SUM(monto) FROM gastos WHERE obra_id = o.id),0)
        + COALESCE((SELECT SUM(monto) FROM cheques_entregados c WHERE c.obra_id = o.id AND c.estado <> 'anulado'),0) AS gastos
      FROM obras o ORDER BY o.fecha_inicio DESC, o.id DESC`);
    res.json(rows.map((r) => ({ ...r, balance: r.ingresos - r.gastos })));
  })
);
