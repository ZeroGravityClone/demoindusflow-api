/*
  IndusFlow AI — Backend (Cloudflare Workers + Hono + D1 + OpenRouter)

  Contrato estricto: docs/referencias/api-contract.md (9 endpoints).
  · CORS para el Frontend (localhost:5173, 127.0.0.1:5173, *.pages.dev
    y la lista ALLOWED_ORIGINS).
  · Errores siempre en JSON con `detail` (el Frontend los muestra en toast).
  · Sin auth/JWT/roles: demo abierta (decisión de la Fase 1).
*/

import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { cors } from 'hono/cors';
import { ai } from './routes/ai.ts';
import { catalog } from './routes/catalog.ts';
import { health } from './routes/health.ts';
import { orders } from './routes/orders.ts';
import { tickets } from './routes/tickets.ts';
import type { Env } from './types.ts';

const app = new Hono<{ Bindings: Env }>();

/** Orígenes permitidos: fijos de dev + *.pages.dev + ALLOWED_ORIGINS. */
function isAllowedOrigin(origin: string, allowed: string): boolean {
  if (!origin) return false;
  const exact = ['http://localhost:5173', 'http://127.0.0.1:5173'];
  if (exact.includes(origin)) return true;
  if (/^https:\/\/[\w-]+\.pages\.dev$/.test(origin)) return true;
  return allowed
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean)
    .includes(origin);
}

app.use(
  '*',
  cors({
    origin: (origin, c) => {
      const allowed = c.env.ALLOWED_ORIGINS ?? '';
      return isAllowedOrigin(origin, allowed) ? origin : '';
    },
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    allowHeaders: ['Content-Type'],
    maxAge: 86400,
  }),
);

// Todas las rutas del contrato viven bajo /api
app.route('/api', health);
app.route('/api', catalog);
app.route('/api', orders);
app.route('/api', tickets);
app.route('/api', ai);

// Raíz: identificación mínima (sin HTML, la UI es el Frontend)
app.get('/', (c) =>
  c.json({ name: 'indusflow-api', version: '0.1.0', contract: 'docs/referencias/api-contract.md' }),
);

// 404 en JSON con detalle (el Frontend lo lee como cualquier otro error)
app.notFound((c) => c.json({ detail: `Ruta no encontrada: ${c.req.method} ${c.req.path}` }, 404));

// Errores: HttpError → su status + detail; el resto → 500 con detalle legible
app.onError((err, c) => {
  const status = (err as { status?: number }).status;
  const detail = (err as { detail?: string }).detail;
  if (typeof status === 'number' && typeof detail === 'string') {
    return c.json({ detail }, status as ContentfulStatusCode);
  }
  console.error('unhandled', err);
  return c.json({ error: 'Error interno del Backend' }, 500);
});

export default app;
