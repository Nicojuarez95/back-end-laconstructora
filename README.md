# La Constructora · API (v2)

Express + PostgreSQL (Neon). Deploy en Vercel (`api/index.js`).

## Roles
| Rol | Ve |
|---|---|
| `admin` | Todo, incluido Usuarios |
| `administracion` | Obras contables, ingresos, gastos, cheques, balances, proveedores |
| `deposito` | Materiales, depósitos y obras de inventario, stock, compras, remitos, proveedores |

`arquitecto` ya está reservado en la base para la etapa con IA.

## Flujo de depósito
1. **Compra** a un proveedor → el material queda como *stock en proveedor*.
2. **Remito** (origen: proveedor, depósito u obra → destino: depósito u obra). Al enviarlo se descuenta del origen y queda **pendiente**.
3. **Recepción**: quien recibe controla las cantidades. Lo recibido suma al destino. Si falta algo queda *recibido con diferencias*. Si se **rechaza**, todo vuelve al origen. Un remito pendiente se puede **anular**, y entonces también vuelve al origen.
4. **Encargado de obra**: cada obra de inventario tiene un link secreto (`/obra/<token>`) para recibir remitos y enviar al depósito sin usuario. Se puede regenerar, y el link anterior deja de funcionar.
5. Todo movimiento queda en `movimientos` (historial).

## Correr local
```bash
cp .env.example .env   # completar DATABASE_URL y JWT_SECRET
npm install
npm run migrate        # crea las tablas (idempotente)
npm run crear-usuario -- juan clave123 deposito "Juan Pérez"
npm run dev            # http://localhost:8000
```

## Cambios respecto a la v1 (Mongo)
- Migrado a PostgreSQL con transacciones para todo lo que mueve stock.
- **Balance corregido**: antes los cheques recibidos sumaban como gasto y los entregados como ingreso. Además, los cheques nunca se filtraban por fecha. Ahora los cheques rechazados o anulados no cuentan, y un cheque ya cargado como ingreso no se cuenta dos veces.
- `/auth/register` nunca funcionaba (no validaba el token). Se reemplazó por `/api/usuarios`, solo para admin.
- Los errores se devuelven como mensajes claros, sin exponer detalles internos. Ya no se loguean los tokens.
- Las obras pueden compartir el CUIT del cliente (antes era único).
