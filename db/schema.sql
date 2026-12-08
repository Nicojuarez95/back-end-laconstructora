-- =====================================================================
-- La Constructora - Esquema PostgreSQL (Neon)
-- Idempotente: se puede correr varias veces (npm run migrate)
-- =====================================================================

-- ---------- Usuarios ----------
CREATE TABLE IF NOT EXISTS usuarios (
  id            SERIAL PRIMARY KEY,
  nombre        TEXT NOT NULL UNIQUE,
  nombre_completo TEXT,
  password_hash TEXT NOT NULL,
  -- admin: ve todo | administracion: contabilidad | deposito: inventario
  -- (más adelante: arquitecto)
  rol           TEXT NOT NULL CHECK (rol IN ('admin','administracion','deposito','arquitecto')),
  activo        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =====================================================================
-- ADMINISTRACIÓN (contabilidad)
-- =====================================================================
CREATE TABLE IF NOT EXISTS obras (
  id           SERIAL PRIMARY KEY,
  nombre       TEXT NOT NULL,
  ubicacion    TEXT,
  cuit         TEXT,
  descripcion  TEXT,
  fecha_inicio DATE NOT NULL DEFAULT CURRENT_DATE,
  estado       TEXT NOT NULL DEFAULT 'En progreso' CHECK (estado IN ('En progreso','Finalizada','Pausada')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS proveedores (
  id         SERIAL PRIMARY KEY,
  nombre     TEXT NOT NULL,
  cuit       TEXT UNIQUE,
  telefono   TEXT,
  email      TEXT,
  localidad  TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ingresos (
  id             SERIAL PRIMARY KEY,
  monto          NUMERIC(14,2) NOT NULL CHECK (monto > 0),
  fecha          DATE NOT NULL DEFAULT CURRENT_DATE,
  descripcion    TEXT,
  obra_id        INT REFERENCES obras(id) ON DELETE SET NULL,
  forma_pago     TEXT NOT NULL CHECK (forma_pago IN ('transferencia','cheque','efectivo')),
  cheque_numero  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS gastos (
  id           SERIAL PRIMARY KEY,
  monto        NUMERIC(14,2) NOT NULL CHECK (monto > 0),
  fecha        DATE NOT NULL DEFAULT CURRENT_DATE,
  descripcion  TEXT,
  obra_id      INT REFERENCES obras(id) ON DELETE SET NULL,
  proveedor_id INT REFERENCES proveedores(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Cheques que la empresa RECIBE (de clientes) -> suman como ingreso
CREATE TABLE IF NOT EXISTS cheques_recibidos (
  id            SERIAL PRIMARY KEY,
  numero        TEXT NOT NULL,
  banco         TEXT NOT NULL,
  monto         NUMERIC(14,2) NOT NULL CHECK (monto > 0),
  fecha_emision DATE NOT NULL DEFAULT CURRENT_DATE,
  fecha_cobro   DATE NOT NULL,
  estado        TEXT NOT NULL DEFAULT 'en cartera'
                CHECK (estado IN ('en cartera','depositado','cobrado','rechazado','endosado')),
  obra_id       INT REFERENCES obras(id) ON DELETE SET NULL,
  proveedor_id  INT REFERENCES proveedores(id) ON DELETE SET NULL, -- a quién se endosó
  descripcion   TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (banco, numero)
);

-- Cheques que la empresa ENTREGA (a proveedores) -> suman como gasto
CREATE TABLE IF NOT EXISTS cheques_entregados (
  id                 SERIAL PRIMARY KEY,
  numero             TEXT NOT NULL,
  banco              TEXT NOT NULL,
  monto              NUMERIC(14,2) NOT NULL CHECK (monto > 0),
  fecha_emision      DATE NOT NULL DEFAULT CURRENT_DATE,
  fecha_vencimiento  DATE NOT NULL,
  estado             TEXT NOT NULL DEFAULT 'entregado' CHECK (estado IN ('entregado','cobrado','anulado')),
  proveedor_id       INT NOT NULL REFERENCES proveedores(id) ON DELETE RESTRICT,
  obra_id            INT REFERENCES obras(id) ON DELETE SET NULL,
  cheque_recibido_id INT REFERENCES cheques_recibidos(id) ON DELETE SET NULL, -- si es un endoso
  descripcion        TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (banco, numero)
);

-- =====================================================================
-- DEPÓSITO (inventario) - independiente de las obras contables
-- =====================================================================
CREATE TABLE IF NOT EXISTS materiales (
  id           SERIAL PRIMARY KEY,
  nombre       TEXT NOT NULL,
  tipo         TEXT NOT NULL DEFAULT 'material' CHECK (tipo IN ('material','herramienta')),
  unidad       TEXT NOT NULL DEFAULT 'unidad',
  codigo       TEXT UNIQUE,
  descripcion  TEXT,
  stock_minimo NUMERIC(14,3) NOT NULL DEFAULT 0,
  activo       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Lugares donde puede haber stock: depósitos, obras de inventario y proveedores
CREATE TABLE IF NOT EXISTS ubicaciones (
  id                 SERIAL PRIMARY KEY,
  tipo               TEXT NOT NULL CHECK (tipo IN ('deposito','obra','proveedor')),
  nombre             TEXT NOT NULL,
  direccion          TEXT,
  descripcion        TEXT,
  encargado_nombre   TEXT,
  encargado_telefono TEXT,
  proveedor_id       INT UNIQUE REFERENCES proveedores(id) ON DELETE CASCADE,
  token              TEXT UNIQUE,            -- link de acceso del encargado (solo obras)
  estado             TEXT NOT NULL DEFAULT 'activa' CHECK (estado IN ('activa','finalizada')),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS stock (
  ubicacion_id INT NOT NULL REFERENCES ubicaciones(id) ON DELETE CASCADE,
  material_id  INT NOT NULL REFERENCES materiales(id) ON DELETE CASCADE,
  cantidad     NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (cantidad >= 0),
  PRIMARY KEY (ubicacion_id, material_id)
);

CREATE TABLE IF NOT EXISTS compras (
  id                 SERIAL PRIMARY KEY,
  proveedor_id       INT NOT NULL REFERENCES proveedores(id) ON DELETE RESTRICT,
  fecha              DATE NOT NULL DEFAULT CURRENT_DATE,
  numero_comprobante TEXT,
  observaciones      TEXT,
  total              NUMERIC(14,2) NOT NULL DEFAULT 0,
  usuario_id         INT REFERENCES usuarios(id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS compra_items (
  id              SERIAL PRIMARY KEY,
  compra_id       INT NOT NULL REFERENCES compras(id) ON DELETE CASCADE,
  material_id     INT NOT NULL REFERENCES materiales(id) ON DELETE RESTRICT,
  cantidad        NUMERIC(14,3) NOT NULL CHECK (cantidad > 0),
  precio_unitario NUMERIC(14,2) NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS remitos (
  id                      SERIAL PRIMARY KEY,
  origen_id               INT NOT NULL REFERENCES ubicaciones(id) ON DELETE RESTRICT,
  destino_id              INT NOT NULL REFERENCES ubicaciones(id) ON DELETE RESTRICT,
  estado                  TEXT NOT NULL DEFAULT 'pendiente'
                          CHECK (estado IN ('pendiente','recibido','recibido_con_diferencias','rechazado','anulado')),
  fecha_envio             TIMESTAMPTZ NOT NULL DEFAULT now(),
  fecha_recepcion         TIMESTAMPTZ,
  creado_por              TEXT NOT NULL,     -- nombre del usuario o "Encargado: X"
  usuario_id              INT REFERENCES usuarios(id) ON DELETE SET NULL,
  transportista           TEXT,
  observaciones           TEXT,
  recibido_por            TEXT,
  observaciones_recepcion TEXT,
  CHECK (origen_id <> destino_id)
);

CREATE TABLE IF NOT EXISTS remito_items (
  id                SERIAL PRIMARY KEY,
  remito_id         INT NOT NULL REFERENCES remitos(id) ON DELETE CASCADE,
  material_id       INT NOT NULL REFERENCES materiales(id) ON DELETE RESTRICT,
  cantidad          NUMERIC(14,3) NOT NULL CHECK (cantidad > 0),
  cantidad_recibida NUMERIC(14,3) CHECK (cantidad_recibida >= 0)
);

-- Historial de todos los movimientos de stock (auditoría)
CREATE TABLE IF NOT EXISTS movimientos (
  id           SERIAL PRIMARY KEY,
  fecha        TIMESTAMPTZ NOT NULL DEFAULT now(),
  ubicacion_id INT NOT NULL REFERENCES ubicaciones(id) ON DELETE CASCADE,
  material_id  INT NOT NULL REFERENCES materiales(id) ON DELETE CASCADE,
  cantidad     NUMERIC(14,3) NOT NULL,   -- positivo entra, negativo sale
  tipo         TEXT NOT NULL CHECK (tipo IN ('compra','remito_salida','remito_entrada','devolucion','ajuste')),
  remito_id    INT REFERENCES remitos(id) ON DELETE SET NULL,
  compra_id    INT REFERENCES compras(id) ON DELETE SET NULL,
  usuario      TEXT,
  nota         TEXT
);

CREATE INDEX IF NOT EXISTS idx_ingresos_fecha ON ingresos(fecha);
CREATE INDEX IF NOT EXISTS idx_gastos_fecha ON gastos(fecha);
CREATE INDEX IF NOT EXISTS idx_chr_fecha ON cheques_recibidos(fecha_emision);
CREATE INDEX IF NOT EXISTS idx_che_fecha ON cheques_entregados(fecha_emision);
CREATE INDEX IF NOT EXISTS idx_remitos_destino ON remitos(destino_id, estado);
CREATE INDEX IF NOT EXISTS idx_remitos_origen ON remitos(origen_id, estado);
CREATE INDEX IF NOT EXISTS idx_mov_material ON movimientos(material_id, fecha);
