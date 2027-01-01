/*
  POST /api/analyze  — orquestación de Ventas  (IA + hidratación D1)
  POST /api/diagnose — orquestación de Soporte (IA + conocimiento D1)

  Flujo anti-alucinación (ver src/lib/prompts.ts):
    1. Digest real del inventario (partNumber | name | unit) → modelo.
    2. El modelo devuelve SOLO códigos/cantidades (o el diagnóstico).
    3. El Worker filtra contra D1 y hidrata stock, fichas y lead times.
    4. Si falta la clave, falla el timeout o la respuesta no sirve →
       respaldo determinístico sobre D1 (nunca un 500 que rompa la demo).
*/

import { Hono } from 'hono';
import { chat, pickModel } from '../lib/ai.ts';
import { buildDiagnoseSteps, buildJsonErp, buildSalesSteps, buildWarnings } from '../lib/builders.ts';
import {
  byPartNumber,
  catalogDigest,
  loadInventory,
  parseSpecRows,
  sanitizeCodes,
  toCatalogItem,
} from '../lib/catalog.ts';
import { badRequest, extractDataUrl, readBody } from '../lib/http.ts';
import {
  DIAGNOSE_SYSTEM_PROMPT,
  SALES_SYSTEM_PROMPT,
  buildDiagnoseUserPrompt,
  buildSalesUserPrompt,
  extractJson,
} from '../lib/prompts.ts';
import { matchRule, parseRequested, semanticMatch } from '../lib/rules.ts';
import type { Env, FlowItem, InventoryRow, Step } from '../types.ts';

export const ai = new Hono<{ Bindings: Env }>();

type Pick = { partNumber: string; requested: number };

/** Coincidencia determinística (espejo del Frontend: códigos exactos → semántica → primer SKU). */
function matchDeterministic(text: string, rows: InventoryRow[]): InventoryRow[] {
  const upper = (text || '').toUpperCase();
  let found = rows.filter((r) => upper.includes(r.part_number.toUpperCase()));
  if (found.length === 0) {
    const ids = semanticMatch(text, rows);
    found = ids.map((id) => rows.find((r) => r.id === id)).filter((r): r is InventoryRow => Boolean(r));
  }
  if (found.length === 0) found = [rows[0]];
  return found;
}

/** Cantidad pedida: la de la IA si es válida, si no la regla local. */
function requestedOf(map: Map<string, number>, partNumber: string, text: string): number {
  const ai = map.get(partNumber.toUpperCase());
  if (typeof ai === 'number') return ai;
  return parseRequested(text, partNumber);
}

/* ------------------------------------------------------------------
   POST /api/analyze
------------------------------------------------------------------ */
ai.post('/analyze', async (c) => {
  const body = await readBody(c);
  const text = typeof body.text === 'string' ? body.text : '';
  const image = extractDataUrl(body.image);
  const mode = body.mode === 'full' ? 'full' : 'fast';
  if (!text.trim() && !image) throw badRequest('Texto de solicitud vacío');

  const rows = await loadInventory(c.env.DB);
  const map = byPartNumber(rows);
  if (map.size === 0) throw badRequest('Inventario vacío: ejecuta schema.sql + seed.sql');

  const warnings: string[] = [];
  let picks: Pick[] = [];
  let source: InventoryRow[] = [];
  let usedAi = false;

  // 1) Intento con IA (siempre con tope de 4,5 s dentro del timeout de 6 s)
  const res = await chat(c.env, {
    system: SALES_SYSTEM_PROMPT,
    user: buildSalesUserPrompt(text, catalogDigest(rows), Boolean(image)),
    image,
    model: pickModel(c.env, mode),
  });

  if (res.ok) {
    const parsed = extractJson<{ items?: unknown; warnings?: unknown }>(res.content);
    const rawItems = Array.isArray(parsed?.items) ? parsed.items : [];

    const qty = new Map<string, number>();
    for (const it of rawItems) {
      if (!it || typeof it !== 'object') continue;
      const rec = it as { partNumber?: unknown; requested?: unknown };
      if (typeof rec.partNumber !== 'string') continue;
      const n = Math.trunc(Number(rec.requested));
      qty.set(rec.partNumber.trim().toUpperCase(), Number.isFinite(n) && n >= 1 ? n : 2);
    }

    const { valid, dropped } = sanitizeCodes([...qty.keys()], map);
    for (const code of dropped) warnings.push(`${code}: código no encontrado en el catálogo (no se cotiza)`);
    if (Array.isArray(parsed?.warnings)) {
      for (const w of parsed.warnings) if (typeof w === 'string' && w.trim()) warnings.push(w.trim());
    }

    if (valid.length > 0) {
      usedAi = true;
      picks = valid.map((partNumber) => ({ partNumber, requested: qty.get(partNumber.toUpperCase()) ?? 2 }));
      source = picks.map((p) => map.get(p.partNumber.toUpperCase())!);
    }
  }

  // 2) Respaldo determinístico (sin clave, timeout, JSON inválido o 0 códigos)
  if (!usedAi) {
    source = matchDeterministic(text, rows);
    picks = source.map((r) => ({
      partNumber: r.part_number,
      requested: parseRequested(text, r.part_number),
    }));
  }

  const qtyMap = new Map(picks.map((p) => [p.partNumber.toUpperCase(), p.requested]));
  const items: FlowItem[] = source.map((row) => ({
    ...toCatalogItem(row),
    requested: requestedOf(qtyMap, row.part_number, text),
    rows: parseSpecRows(row.rows_json),
  }));

  const stockWarnings = buildWarnings(items);
  const allWarnings = [...stockWarnings, ...warnings.filter((w) => !stockWarnings.includes(w))];

  const steps: Step[] = buildSalesSteps(items, mode, allWarnings);

  return c.json({
    id: `flow-${Date.now()}`,
    ts: new Date().toISOString(),
    model: mode,
    hasImage: Boolean(image),
    items,
    warnings: allWarnings,
    steps,
    json: buildJsonErp({ items, source: text, model: mode, version: '0.1.0' }),
  });
});

/* ------------------------------------------------------------------
   POST /api/diagnose
------------------------------------------------------------------ */
const DEFAULT_RELATED = ['IND-FLT-SEP', 'IND-LUB-8000', 'IND-FRL-G12'];
const VALID_PRIORITIES = new Set(['P1 · Alta', 'P2 · Media', 'P3 · Baja']);

ai.post('/diagnose', async (c) => {
  const body = await readBody(c);
  const text = typeof body.text === 'string' ? body.text : '';
  const image = extractDataUrl(body.image);
  const mode = body.mode === 'full' ? 'full' : 'fast';
  if (!text.trim() && !image) throw badRequest('Falta la descripción de la falla');

  const rows = await loadInventory(c.env.DB);
  const map = byPartNumber(rows);
  if (map.size === 0) throw badRequest('Inventario vacío: ejecuta schema.sql + seed.sql');

  const rule = matchRule(text); // respaldo determinístico (First-Out)
  let area = rule.area;
  let priority = rule.priority;
  let cause = rule.cause;
  let evidence = rule.evidence;
  let actions = [...rule.actions];
  let related = [...DEFAULT_RELATED];
  let source: 'ai' | 'fallback' = 'fallback';

  const res = await chat(c.env, {
    system: DIAGNOSE_SYSTEM_PROMPT,
    user: buildDiagnoseUserPrompt(text, catalogDigest(rows), Boolean(image)),
    image,
    model: pickModel(c.env, mode),
  });

  if (res.ok) {
    const parsed = extractJson<{
      area?: unknown;
      priority?: unknown;
      cause?: unknown;
      evidence?: unknown;
      actions?: unknown;
      related?: unknown;
    }>(res.content);

    const str = (v: unknown, fb: string) => (typeof v === 'string' && v.trim() ? v.trim() : fb);
    const acts = Array.isArray(parsed?.actions)
      ? parsed.actions.filter((a): a is string => typeof a === 'string' && a.trim() !== '').slice(0, 4)
      : [];

    if (parsed && typeof parsed === 'object' && acts.length >= 3) {
      source = 'ai';
      area = str(parsed.area, area);
      priority = VALID_PRIORITIES.has(str(parsed.priority, '')) ? str(parsed.priority, '') : priority;
      cause = str(parsed.cause, cause);
      evidence = str(parsed.evidence, evidence);
      actions = acts.map((a) => a.trim());
      const { valid, dropped } = sanitizeCodes(
        Array.isArray(parsed.related) ? parsed.related : [],
        map,
      );
      related = valid.slice(0, 3);
      // Códigos inexistentes: se ignoran (nunca se muestran al usuario)
      if (dropped.length > 0) evidence = `${evidence} · códigos ignorados: ${dropped.join(', ')}`;
    }
  }

  const steps = buildDiagnoseSteps(area, priority, Boolean(image));
  const ts = new Date().toISOString();

  // Auditoría ligera (nunca rompe la respuesta)
  try {
    await c.env.DB.prepare(
      'INSERT INTO support_logs (ts, mode, area, priority, cause, has_image, source) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
      .bind(ts, mode, area, priority, cause, image ? 1 : 0, source)
      .run();
  } catch (err) {
    console.error('support_logs', err);
  }

  return c.json({
    id: 'dx-current', // clave de persistencia del checklist en el Frontend
    ts,
    model: mode,
    hasImage: Boolean(image),
    area,
    priority,
    cause,
    evidence,
    actions,
    checklist: actions.map(() => false),
    steps,
    related,
  });
});
