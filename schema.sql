-- ============================================================
--  IndusFlow AI · Backend (Cloudflare Workers + Hono + D1)
--  Esquema de base de datos — revisado contra la app real.
--
--  Fuentes de verdad:
--    · docs/referencias/api-contract.md  → JSON que debe salir
--    · ../demoindusflow/src/data/mockData.js → seed y fichas
--
--  Notas de revisión (maquetación corregida):
--    · Nada de users / workers / documents / B2 / JWT (se ignoró
--      el schema de SAD-TH: fuera login, roles y expedientes).
--    · `inventory` lleva `seed_stock` aparte de `stock` para que
--      POST /api/reset restaure el stock semilla sin re-seedear.
--    · Fichas técnicas en `rows_json` (JSON array de [clave, valor])
--      = SPEC_SHEETS del Frontend → GET /api/catalog las devuelve
--      como `rows` sin procesar.
--    · Nombres snake_case en SQL; el contrato usa camelCase en los
--      JSON (el mapeo vive en src/lib/catalog.ts).
--    · Folios IND-AAAA-NNNN con contador por año en `counters`
--      (correlativo del Frontend: IND-2026-0001, 0002, …).
-- ============================================================

PRAGMA foreign_keys = ON;

-- ------------------------------------------------------------
-- Contador de folios por año (correlativo IND-AAAA-NNNN)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS counters (
    year     INTEGER PRIMARY KEY,
    last_seq INTEGER NOT NULL DEFAULT 0
);

-- ------------------------------------------------------------
-- Inventario (los 12 SKUs IND-*)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS inventory (
    id             TEXT PRIMARY KEY,          -- id lógico del SKU ('vpr-01', …)
    part_number    TEXT NOT NULL UNIQUE,      -- 'IND-VPR-22NC'
    name           TEXT NOT NULL,
    brand          TEXT NOT NULL,             -- 'IND Series' | 'IND Industrial'
    family         TEXT NOT NULL,             -- 'neumatica' | 'aire' | 'mantenimiento'
    category       TEXT NOT NULL,             -- 'Válvulas' | 'Cilindros' | …
    serie          TEXT NOT NULL,             -- 'VPR-22'
    stock          INTEGER NOT NULL,          -- stock vivo (lo descuenta POST /api/tickets)
    seed_stock     INTEGER NOT NULL,          -- stock semilla (lo restaura POST /api/reset)
    stock_min      INTEGER NOT NULL,
    unit           TEXT NOT NULL,             -- 'pza' | 'paq' | 'kit' | 'L'
    lead_time_days INTEGER NOT NULL,
    rows_json      TEXT NOT NULL              -- ficha técnica: [["clave","valor"], …]
);

CREATE INDEX IF NOT EXISTS idx_inventory_family ON inventory (family);

-- ------------------------------------------------------------
-- Tickets emitidos (folio correlativo + cabecera)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tickets (
    folio       TEXT PRIMARY KEY,             -- 'IND-2026-0001'
    ts          TEXT NOT NULL,                -- ISO 8601 UTC
    mode        TEXT NOT NULL CHECK (mode IN ('fast', 'full')),
    total_lines INTEGER NOT NULL DEFAULT 0,
    total_units INTEGER NOT NULL DEFAULT 0,
    queued      INTEGER NOT NULL DEFAULT 0    -- 1 = llegó por syncQueue (modo offline)
);

CREATE INDEX IF NOT EXISTS idx_tickets_ts ON tickets (ts DESC);

-- ------------------------------------------------------------
-- Líneas del ticket (requested / applied / gap)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ticket_lines (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    folio       TEXT NOT NULL REFERENCES tickets (folio) ON DELETE CASCADE,
    sku_id      TEXT NOT NULL,                -- id lógico del SKU ('cyl-01')
    part_number TEXT NOT NULL,
    name        TEXT NOT NULL,
    unit        TEXT NOT NULL,
    requested   INTEGER NOT NULL,             -- solicitado por la IA
    applied     INTEGER NOT NULL,             -- descontado: min(requested, stock)
    gap         INTEGER NOT NULL DEFAULT 0    -- faltante: requested - applied
);

CREATE INDEX IF NOT EXISTS idx_ticket_lines_folio ON ticket_lines (folio);

-- ------------------------------------------------------------
-- Pre-órdenes de reposición (una por gap > 0)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pre_orders (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id   TEXT NOT NULL UNIQUE,         -- 'po-1-0' (id que consume la UI)
    part_number TEXT NOT NULL,
    name        TEXT NOT NULL,
    unit        TEXT NOT NULL,
    requested   INTEGER NOT NULL,             -- cantidad faltante (gap)
    from_folio  TEXT NOT NULL,                -- ticket que originó la falta
    ts          TEXT NOT NULL,                -- ISO 8601 UTC
    status      TEXT NOT NULL DEFAULT 'PENDIENTE'
                CHECK (status IN ('PENDIENTE', 'APROBADA', 'CANCELADA'))
);

CREATE INDEX IF NOT EXISTS idx_pre_orders_ts ON pre_orders (ts DESC);

-- ------------------------------------------------------------
-- Auditoría de diagnósticos de Soporte (opcional)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS support_logs (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    ts        TEXT NOT NULL,
    mode      TEXT NOT NULL,
    area      TEXT NOT NULL,
    priority  TEXT NOT NULL,
    cause     TEXT NOT NULL,
    has_image INTEGER NOT NULL DEFAULT 0,
    source    TEXT NOT NULL DEFAULT 'ai'      -- 'ai' | 'fallback'
);
