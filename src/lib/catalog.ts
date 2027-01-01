/*
  Utilidades de catálogo: mapeo D1 → JSON del contrato y derivados
  (status, métricas, digest para el prompt).

  Regla anti-alucinación: la IA solo puede elegir entre los partNumber
  que existen en D1; aquí se filtra todo lo que no esté en el inventario.
*/

import type { CatalogItem, InventoryRow, StockStatus } from '../types.ts';

/** Espejo exacto de stockStatus del Frontend (src/data/mockData.js). */
export function stockStatus(stock: number, stockMin: number): StockStatus {
  if (stock <= 0) return { tone: 'crit', label: 'FALTA STOCK', icon: '⚠' };
  if (stock <= stockMin) return { tone: 'warn', label: 'STOCK BAJO', icon: '◷' };
  return { tone: 'ok', label: 'EN STOCK', icon: '✓' };
}

/** Fila D1 → objeto camelCase del contrato. */
export function toCatalogItem(row: InventoryRow): CatalogItem {
  return {
    id: row.id,
    partNumber: row.part_number,
    name: row.name,
    brand: row.brand,
    family: row.family,
    category: row.category,
    serie: row.serie,
    stock: row.stock,
    stockMin: row.stock_min,
    unit: row.unit,
    leadTimeDays: row.lead_time_days,
    status: stockStatus(row.stock, row.stock_min),
  };
}

/** `rows_json` (TEXT) → pares [clave, valor]; tolera JSON inválido. */
export function parseSpecRows(rowsJson: string): [string, string][] {
  try {
    const parsed = JSON.parse(rowsJson);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (pair): pair is [string, string] =>
        Array.isArray(pair) && pair.length >= 2 && pair.every((v) => typeof v === 'string'),
    );
  } catch {
    return [];
  }
}

/** Inventario completo en el orden del seed (rowid = orden de inserción). */
export async function loadInventory(db: D1Database): Promise<InventoryRow[]> {
  // ORDER BY rowid ⇒ mismo orden que CATALOG en la demo local del Frontend
  const res = await db.prepare('SELECT * FROM inventory ORDER BY rowid ASC').all<InventoryRow>();
  return res.results ?? [];
}

/** GET /api/metrics — { totalSkus, low, critical, units }. */
export function buildMetrics(rows: InventoryRow[]) {
  return {
    totalSkus: rows.length,
    low: rows.filter((r) => r.stock > 0 && r.stock <= r.stock_min).length,
    critical: rows.filter((r) => r.stock <= 0).length,
    units: rows.reduce((sum, r) => sum + r.stock, 0),
  };
}

/**
 * Catálogo resumido que se le pasa al modelo: SOLO partNumber, name y unit.
 * Nunca stock ni precios (evita que el modelo invente cifras).
 */
export function catalogDigest(rows: InventoryRow[]): string {
  return rows.map((r) => `- ${r.part_number} | ${r.name} | ${r.unit}`).join('\n');
}

/** Mapa partNumber → fila (para hidratar lo que devuelva la IA). */
export function byPartNumber(rows: InventoryRow[]): Map<string, InventoryRow> {
  return new Map(rows.map((r) => [r.part_number.toUpperCase(), r]));
}

/**
 * Filtra y normaliza los códigos que devolvió la IA contra D1.
 * Devuelve `[válidos, descartados]`: los descartados se avisan en `warnings[]`.
 */
export function sanitizeCodes(
  codes: unknown,
  catalog: Map<string, InventoryRow>,
): { valid: string[]; dropped: string[] } {
  const raw = Array.isArray(codes) ? codes : [];
  const valid: string[] = [];
  const dropped: string[] = [];
  const seen = new Set<string>();
  for (const c of raw) {
    if (typeof c !== 'string') continue;
    const trimmed = c.trim();
    if (!trimmed) continue;
    const key = trimmed.toUpperCase();
    if (catalog.has(key) && !seen.has(key)) {
      seen.add(key);
      valid.push(catalog.get(key)!.part_number);
    } else if (!catalog.has(key)) {
      dropped.push(trimmed);
    }
  }
  return { valid, dropped };
}
