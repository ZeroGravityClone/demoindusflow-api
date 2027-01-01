/*
  GET /api/health — ping de conectividad (nunca rompe la demo).

  Devuelve la unión de ambos formatos documentados:
    · api-contract.md §2.8 → { status, db, version }  (lo consume el toast)
    · especificación del Backend → { ok, d1, ai }
  El Frontend solo compara `status === 'ok'`; el resto es informativo.
*/

import { Hono } from 'hono';
import { aiConfigured } from '../lib/ai.ts';
import type { Env } from '../types.ts';

export const health = new Hono<{ Bindings: Env }>();

health.get('/health', async (c) => {
  let d1: 'ok' | 'error' = 'ok';
  try {
    await c.env.DB.prepare('SELECT 1 AS ok').first();
  } catch {
    d1 = 'error';
  }

  const ok = d1 === 'ok';
  return c.json(
    {
      status: ok ? 'ok' : 'degraded',
      ok,
      d1, // 'ok' | 'error'
      ai: aiConfigured(c.env) ? 'configured' : 'fallback',
      db: 'd1',
      version: '0.1.0',
    },
    ok ? 200 : 503,
  );
});
