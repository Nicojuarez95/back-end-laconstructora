// Portal del ENCARGADO DE OBRA: acceso sin usuario, con el link secreto de la obra.
// /api/publico/obra/:token/...
import { Router } from 'express';
import { query } from '../db/pool.js';
import { ah, notFound, bad } from '../lib/http.js';
import { getRemito, listRemitos, crearRemito, recibirRemito, anularRemito, stockDeUbicacion } from '../lib/inventario.js';

const router = Router();

// Resuelve la obra a partir del token
router.use('/obra/:token', ah(async (req, _res, next) => {
  const token = String(req.params.token || '');
  if (token.length < 20) throw notFound('Link inválido.');
  const { rows } = await query(
    `SELECT id, nombre, direccion, descripcion, encargado_nombre, encargado_telefono, estado
       FROM ubicaciones WHERE token = $1 AND tipo = 'obra'`,
    [token]
  );
  if (!rows[0]) throw notFound('Este link no es válido o fue dado de baja. Pedile uno nuevo al depósito.');
  req.obra = rows[0];
  next();
}));

const firma = (req, nombre) => `Encargado: ${String(nombre || req.obra.encargado_nombre || 'sin nombre').trim()} (${req.obra.nombre})`;

router.get('/obra/:token', ah(async (req, res) => {
  const obra = req.obra;
  const [stock, entrantes, salientes, depositos] = await Promise.all([
    stockDeUbicacion(obra.id),
    listRemitos({ destino_id: obra.id, limit: 100 }),
    listRemitos({ origen_id: obra.id, limit: 100 }),
    query(`SELECT id, nombre, direccion FROM ubicaciones WHERE tipo = 'deposito' AND estado = 'activa' ORDER BY nombre`),
  ]);
  // Los pendientes de recibir vienen con sus items para poder controlarlos
  const pendientes = await Promise.all(entrantes.filter((r) => r.estado === 'pendiente').map((r) => getRemito(r.id)));
  res.json({
    obra,
    stock,
    pendientes,
    recibidos: entrantes.filter((r) => r.estado !== 'pendiente'),
    enviados: salientes,
    depositos: depositos.rows,
  });
}));

router.get('/obra/:token/remitos/:id', ah(async (req, res) => {
  const r = await getRemito(req.params.id);
  if (r.origen_id !== req.obra.id && r.destino_id !== req.obra.id) throw notFound('Remito no encontrado.');
  res.json(r);
}));

// El encargado envía materiales/herramientas desde la obra a un depósito
router.post('/obra/:token/remitos', ah(async (req, res) => {
  if (req.obra.estado !== 'activa') throw bad('La obra está finalizada.');
  const r = await crearRemito({
    origen_id: req.obra.id,
    destino_id: req.body.destino_id,
    items: req.body.items,
    observaciones: req.body.observaciones,
    transportista: req.body.transportista,
    creado_por: firma(req, req.body.firmado_por),
    soloDestinoDeposito: true,
  });
  res.status(201).json(r);
}));

// El encargado recibe (acepta o rechaza) un remito dirigido a la obra
router.post('/obra/:token/remitos/:id/recibir', ah(async (req, res) => {
  res.json(await recibirRemito(req.params.id, req.body, { usuario: firma(req, req.body.recibido_por), soloDestinoId: req.obra.id }));
}));

router.post('/obra/:token/remitos/:id/anular', ah(async (req, res) => {
  res.json(await anularRemito(req.params.id, { usuario: firma(req), soloOrigenId: req.obra.id }));
}));

export default router;
