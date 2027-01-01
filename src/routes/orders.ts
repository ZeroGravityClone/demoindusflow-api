/*
  GET /api/pre-orders — bandeja de reposición (más reciente primero).
  GET /api/tickets    — historial de tickets con sus líneas.
*/

import { Hono } from 'hono';
import type { Env, PreOrder, Ticket, TicketLine } from '../types.ts';

export const orders = new Hono<{ Bindings: Env }>();

orders.get('/pre-orders', async (c) => {
  const res = await c.env.DB.prepare(
    `SELECT public_id, part_number, name, requested, from_folio, ts, status
       FROM pre_orders ORDER BY id DESC`,
  ).all<{
    public_id: string;
    part_number: string;
    name: string;
    requested: number;
    from_folio: string;
    ts: string;
    status: string;
  }>();

  const rows: PreOrder[] = (res.results ?? []).map((r) => ({
    id: r.public_id,
    partNumber: r.part_number,
    name: r.name,
    requested: r.requested,
    fromFolio: r.from_folio,
    ts: r.ts,
    status: r.status,
  }));
  return c.json(rows);
});

orders.get('/tickets', async (c) => {
  const res = await c.env.DB.prepare(
    `SELECT t.folio AS folio, t.ts AS ts, t.mode AS mode, t.total_lines AS total_lines,
            l.sku_id AS sku_id, l.part_number AS part_number, l.name AS name,
            l.requested AS requested, l.applied AS applied, l.gap AS gap, l.unit AS unit
       FROM tickets t
       LEFT JOIN ticket_lines l ON l.folio = t.folio
      ORDER BY t.ts DESC, t.folio DESC, l.id ASC`,
  ).all<{
    folio: string;
    ts: string;
    mode: string;
    total_lines: number;
    sku_id: string | null;
    part_number: string | null;
    name: string | null;
    requested: number | null;
    applied: number | null;
    gap: number | null;
    unit: string | null;
  }>();

  const byFolio = new Map<string, Ticket>();
  for (const r of res.results ?? []) {
    if (!byFolio.has(r.folio)) {
      byFolio.set(r.folio, { folio: r.folio, ts: r.ts, totalLines: r.total_lines, mode: r.mode, lines: [] });
    }
    if (r.part_number !== null) {
      const line: TicketLine = {
        id: r.sku_id ?? r.part_number,
        partNumber: r.part_number,
        name: r.name ?? '',
        requested: r.requested ?? 0,
        applied: r.applied ?? 0,
        gap: r.gap ?? 0,
        unit: r.unit ?? 'pza',
      };
      byFolio.get(r.folio)!.lines.push(line);
    }
  }
  return c.json([...byFolio.values()]);
});
