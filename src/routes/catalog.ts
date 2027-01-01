/*
  GET /api/catalog  → array de SKUs con stock vivo + status
  GET /api/metrics  → { totalSkus, low, critical, units }
*/

import { Hono } from 'hono';
import { buildMetrics, loadInventory, toCatalogItem } from '../lib/catalog.ts';
import type { Env } from '../types.ts';

export const catalog = new Hono<{ Bindings: Env }>();

catalog.get('/catalog', async (c) => {
  const rows = await loadInventory(c.env.DB);
  return c.json(rows.map(toCatalogItem));
});

catalog.get('/metrics', async (c) => {
  const rows = await loadInventory(c.env.DB);
  return c.json(buildMetrics(rows));
});
