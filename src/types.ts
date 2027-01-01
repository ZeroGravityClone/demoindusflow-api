/*
  Tipos del contrato HTTP (espejo exacto de docs/referencias/api-contract.md)
  y forma de las filas de D1.
*/

/** Bindings del Worker: D1 + secretos/vars de OpenRouter. */
export type Env = {
  DB: D1Database;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_MODEL_FAST?: string;
  OPENROUTER_MODEL_FULL?: string;
  /** Timeout de la llamada a IA en ms (var AI_TIMEOUT_MS). */
  AI_TIMEOUT_MS?: string;
  /** Cadena de respaldo de modelos (separada por comas). */
  OPENROUTER_MODEL_FALLBACKS?: string;
  ALLOWED_ORIGINS?: string;
};

/** Píldora de estado de stock (idéntica a stockStatus del Frontend). */
export type StockStatus = {
  tone: 'ok' | 'warn' | 'crit';
  label: string; // 'EN STOCK' | 'STOCK BAJO' | 'FALTA STOCK'
  icon: string; // '✓' | '◷' | '⚠'
};

/** Fila cruda de `inventory`. */
export type InventoryRow = {
  id: string;
  part_number: string;
  name: string;
  brand: string;
  family: string;
  category: string;
  serie: string;
  stock: number;
  seed_stock: number;
  stock_min: number;
  unit: string;
  lead_time_days: number;
  rows_json: string;
};

/** Ítem de catálogo tal como lo consume la UI (GET /api/catalog). */
export type CatalogItem = {
  id: string;
  partNumber: string;
  name: string;
  brand: string;
  family: string;
  category: string;
  serie: string;
  stock: number;
  stockMin: number;
  unit: string;
  leadTimeDays: number;
  status: StockStatus;
};

/** Ítem del flujo Ventas (catálogo + cantidad pedida + ficha). */
export type FlowItem = CatalogItem & {
  requested: number;
  rows: [string, string][];
};

/** Paso de la Traza del Agente. */
export type Step = {
  label: string;
  detail: string;
  status: 'ok' | 'warn' | 'idle';
};

/** Línea de ticket (respuesta de POST/GET /api/tickets). */
export type TicketLine = {
  id: string;
  partNumber: string;
  name: string;
  requested: number;
  applied: number;
  gap: number;
  unit: string;
};

export type Ticket = {
  folio: string;
  ts: string;
  totalLines: number;
  mode: string;
  lines: TicketLine[];
};

export type PreOrder = {
  id: string;
  partNumber: string;
  name: string;
  requested: number;
  fromFolio: string;
  ts: string;
  status: string;
};

/** Cuerpo de error que el Frontend traduce al toast (`detail` | `error` | `message`). */
export type ErrorBody = { detail?: string; error?: string; message?: string };
