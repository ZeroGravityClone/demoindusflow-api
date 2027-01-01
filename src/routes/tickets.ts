/*
  POST /api/tickets — emisión de ticket (transacción D1 atómica).
  POST /api/reset   — reinicio de la demo (stock semilla + limpieza).
*/

import { Hono } from 'hono';
import { HttpError, badRequest, readBody } from '../lib/http.ts';
import { emitTicket, resetDatabase } from '../lib/tickets.ts';
import type { Env } from '../types.ts';

export const tickets = new Hono<{ Bindings: Env }>();

tickets.post('/tickets', async (c) => {
  const body = await readBody(c);
  const items = Array.isArray(body.items) ? body.items : null;
  if (!items || items.length === 0) throw badRequest('Falta "items" con al menos una línea');
  if (typeof body.mode !== 'undefined' && body.mode !== 'fast' && body.mode !== 'full') {
    throw badRequest('"mode" debe ser "fast" o "full"');
  }

  try {
    const result = await emitTicket(c.env, {
      items: items as never,
      mode: typeof body.mode === 'string' ? body.mode : 'fast',
    });
    // El contrato exige 200 (no 201): el Frontend solo chequea res.ok.
    return c.json(result, 200);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    console.error('emitTicket', err);
    throw new HttpError(500, 'No se pudo emitir el ticket en D1');
  }
});

tickets.post('/reset', async (c) => {
  try {
    await resetDatabase(c.env.DB);
  } catch (err) {
    console.error('reset', err);
    throw new HttpError(500, 'No se pudo reiniciar la base de datos');
  }
  return c.json({ ok: true });
});
