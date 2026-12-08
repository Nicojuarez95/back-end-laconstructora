import { Router } from 'express';
import { query } from '../db/pool.js';
import { authenticate, allow } from '../middlewares/auth.js';
import authRoutes from './auth.js';
import usuarios from './usuarios.js';
import publico from './publico.js';
import * as adm from './administracion.js';
import * as dep from './deposito.js';

const router = Router();

router.get('/health', async (_req, res) => {
  try {
    await query('SELECT 1');
    res.json({ ok: true, db: true });
  } catch {
    res.status(503).json({ ok: false, db: false });
  }
});

// ---- Públicas ----
router.use('/auth', authRoutes);
router.use('/publico', publico); // portal del encargado (con link)

// ---- Desde acá, todo requiere sesión ----
router.use(authenticate);

// Admin general (ve todo: allow() siempre deja pasar a admin)
router.use('/usuarios', allow(), usuarios);

// Compartido: proveedores (administración los usa para gastos/cheques, depósito para compras)
router.use('/proveedores', allow('administracion', 'deposito'), adm.proveedores);

// ADMINISTRACIÓN: contabilidad, saldos, cheques
const administracion = allow('administracion');
router.use('/obras', administracion, adm.obras);
router.use('/ingresos', administracion, adm.ingresos);
router.use('/gastos', administracion, adm.gastos);
router.use('/cheques-recibidos', administracion, adm.chequesRecibidos);
router.use('/cheques-entregados', administracion, adm.chequesEntregados);
router.use('/vencimientos', administracion, adm.vencimientos);
router.use('/balances', administracion, adm.balances);

// DEPÓSITO: inventario, compras, remitos, obras de inventario
const deposito = allow('deposito');
router.use('/materiales', deposito, dep.materiales);
router.use('/ubicaciones', deposito, dep.ubicaciones);
router.use('/stock', deposito, dep.stock);
router.use('/compras', deposito, dep.compras);
router.use('/remitos', deposito, dep.remitos);
router.use('/resumen-deposito', deposito, dep.resumenDeposito);

export default router;
