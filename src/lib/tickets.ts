/*
  Emisión de tickets (POST /api/tickets) y reinicio (POST /api/reset).

  Transacción atómica en D1 (db.batch):
    1. Contador de folio por año  IND-AAAA-NNNN  (incremento atómico)
    2. Descuento de stock  min(stock, requested)  por cada línea
    3. Insert del ticket + sus líneas
    4. Pre-órdenes (status PENDIENTE) por cada gap > 0

  El folio se deriva DENTRO de la misma transacción con una subconsulta
  sobre `counters`, así dos peticiones concurrentes no pueden repetir folio
  y un fallo parcial revierte todo (contador incluido).
*/

import { byPartNumber, loadInventory } from './catalog.ts';
import { badRequest } from './http.ts';
import type { Env, TicketLine } from '../types.ts';

export type TicketItemInput = {
  id?: string;
  partNumber?: string;
  name?: string;
  requested?: number;
  unit?: string;
};

export type EmitInput = { items: TicketItemInput[]; mode?: string };

export type EmitResult = {
  folio: string;
  ts: string;
  totalLines: number;
  mode: string;
  queued: false; // el Backend siempre confirma: la cola es cosa del Frontend
  lines: TicketLine[];
};

/** Subconsulta del folio vigente (el contador ya fue incrementado arriba). */
const FOLIO_SUB = `(SELECT 'IND-' || printf('%04d', year) || '-' || printf('%04d', last_seq) FROM counters WHERE year = ?)`;
const SEQ_SUB = `(SELECT last_seq FROM counters WHERE year = ?)`;

function normalizeMode(mode: unknown): string {
  return mode === 'full' ? 'full' : 'fast';
}

/**
 * Descuenta stock, genera folio correlativo, crea pre-órdenes por los
 * faltantes y devuelve el JSON exacto del contrato.
 */
export async function emitTicket(env: Env, input: EmitInput): Promise<EmitResult> {
  const items = Array.isArray(input.items) ? input.items : [];
  if (items.length === 0) throw badRequest('El ticket no tiene líneas para procesar');

  const rows = await loadInventory(env.DB);
  const map = byPartNumber(rows);
  if (map.size === 0) throw badRequest('Inventario vacío: ejecuta schema.sql + seed.sql');

  const mode = normalizeMode(input.mode);
  const now = new Date().toISOString();
  const year = new Date().getUTCFullYear();

  // Hidratación server-side: el inventario manda, no el cliente.
  const lines = items.map((it) => {
    const pn = typeof it.partNumber === 'string' ? it.partNumber.trim().toUpperCase() : '';
    const inv = map.get(pn);
    if (!inv) {
      throw badRequest(`Ítem fuera del catálogo: ${it.partNumber?.trim() || '(sin código)'}`);
    }
    const requested = Math.max(1, Math.trunc(Number(it.requested) || 1));
    const applied = Math.min(inv.stock, requested);
    return {
      inv,
      requested,
      applied,
      gap: requested - applied,
      line: {
        id: inv.id,
        partNumber: inv.part_number,
        name: inv.name,
        requested,
        applied,
        gap: requested - applied,
        unit: inv.unit,
      } satisfies TicketLine,
    };
  });

  const totalUnits = lines.reduce((sum, l) => sum + l.applied, 0);
  const gaps = lines.filter((l) => l.gap > 0);

  const statements: D1PreparedStatement[] = [
    // 1) Contador atómico por año
    env.DB.prepare(
      `INSERT INTO counters (year, last_seq) VALUES (?, 1)
       ON CONFLICT(year) DO UPDATE SET last_seq = last_seq + 1
       RETURNING last_seq`,
    ).bind(year),
    // 2) Cabecera del ticket (folio derivado en la misma transacción)
    env.DB.prepare(
      `INSERT INTO tickets (folio, ts, mode, total_lines, total_units, queued)
       VALUES (${FOLIO_SUB}, ?, ?, ?, ?, 0)`,
    ).bind(year, now, mode, lines.length, totalUnits),
    // 3) Stock descontado (nunca por debajo de 0)
    ...lines.map((l) =>
      env.DB.prepare('UPDATE inventory SET stock = MAX(0, stock - ?) WHERE id = ?').bind(
        l.applied,
        l.inv.id,
      ),
    ),
    // 4) Líneas del ticket
    ...lines.map((l) =>
      env.DB.prepare(
        `INSERT INTO ticket_lines (folio, sku_id, part_number, name, unit, requested, applied, gap)
         VALUES (${FOLIO_SUB}, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        year,
        l.line.id,
        l.line.partNumber,
        l.line.name,
        l.line.unit,
        l.line.requested,
        l.line.applied,
        l.line.gap,
      ),
    ),
    // 5) Pre-órdenes por faltante (gap > 0)
    ...gaps.map((l, i) =>
      env.DB.prepare(
        `INSERT INTO pre_orders (public_id, part_number, name, unit, requested, from_folio, ts, status)
         VALUES ('po-' || ${SEQ_SUB} || '-' || ?, ?, ?, ?, ?, ${FOLIO_SUB}, ?, 'PENDIENTE')`,
      ).bind(year, i, l.line.partNumber, l.line.name, l.line.unit, l.line.gap, year, now),
    ),
  ];

  const results = await env.DB.batch(statements);

  // Secuencia del folio emitido (RETURNING de la 1ª sentencia; si el
  // runtime no lo devuelve, lo leemos tras la transacción).
  const firstRows = (results?.[0]?.results ?? []) as unknown as { last_seq?: unknown }[];
  const fromReturning = firstRows[0]?.last_seq;
  let seq = typeof fromReturning === 'number' ? fromReturning : 0;
  if (!seq) {
    const row = await env.DB.prepare('SELECT last_seq FROM counters WHERE year = ?')
      .bind(year)
      .first<{ last_seq: number }>();
    seq = row?.last_seq ?? 1;
  }

  const folio = `IND-${year}-${String(seq).padStart(4, '0')}`;

  return {
    folio,
    ts: now,
    totalLines: lines.length,
    mode,
    queued: false,
    lines: lines.map((l) => l.line),
  };
}

/**
 * POST /api/reset — restaura el stock semilla y limpia tickets,
 * líneas, pre-órdenes, auditoría y el contador de folios.
 */
export async function resetDatabase(db: D1Database): Promise<void> {
  const year = new Date().getUTCFullYear();
  await db.batch([
    db.prepare('UPDATE inventory SET stock = seed_stock'),
    db.prepare('DELETE FROM ticket_lines'),
    db.prepare('DELETE FROM tickets'),
    db.prepare('DELETE FROM pre_orders'),
    db.prepare('DELETE FROM support_logs'),
    db.prepare('DELETE FROM counters'),
    db.prepare('INSERT INTO counters (year, last_seq) VALUES (?, 0)').bind(year),
  ]);
}
