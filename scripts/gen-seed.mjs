/*
  Genera seed.sql a partir del seed real del Frontend
  (fuente de verdad: ../demoindusflow/src/data/mockData.js).

  Uso:  node scripts/gen-seed.mjs

  Mantiene D1 en perfecta consonancia con la demo local:
  mismos 12 SKUs, mismos stocks, mismas fichas técnicas (rows_json).
  Se puede re-ejecutar cuando el Frontend cambie su seed.
*/

import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { CATALOG, SPEC_SHEETS } from '../../demoindusflow/src/data/mockData.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, '..', 'seed.sql');

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const n = (v) => (Number.isFinite(Number(v)) ? String(Math.trunc(Number(v))) : '0');

const missing = CATALOG.filter((p) => !SPEC_SHEETS[p.partNumber]);
if (missing.length) {
  console.error('✗ SKUs sin ficha técnica:', missing.map((p) => p.partNumber).join(', '));
  process.exit(1);
}

const lines = [];
lines.push('-- ============================================================');
lines.push('--  seed.sql — 12 SKUs IND-* con ficha técnica (rows_json)');
lines.push('--');
lines.push('--  GENERADO desde el seed del Frontend:');
lines.push('--    demoindusflow/src/data/mockData.js  (CATALOG + SPEC_SHEETS)');
lines.push('--  Regenerar con:  node scripts/gen-seed.mjs');
lines.push('--');
lines.push('--  Idempotente: se puede re-ejecutar en cualquier momento.');
lines.push('--  `seed_stock` = stock inicial; `stock` arranca igual y es el');
lines.push('--  que descuenta POST /api/reset al valor de `seed_stock`.');
lines.push('-- ============================================================');
lines.push('');
lines.push('BEGIN TRANSACTION;');
lines.push('');
lines.push('-- Limpieza (sembrar de cero) ────────────────────────────────');
lines.push('DELETE FROM pre_orders;');
lines.push('DELETE FROM ticket_lines;');
lines.push('DELETE FROM tickets;');
lines.push('DELETE FROM support_logs;');
lines.push('DELETE FROM counters;');
lines.push('DELETE FROM inventory;');
lines.push('');
lines.push('-- Inventario ───────────────────────────────────────────────');

for (const p of CATALOG) {
  const rows = SPEC_SHEETS[p.partNumber];
  lines.push(
    `INSERT INTO inventory (id, part_number, name, brand, family, category, serie, stock, seed_stock, stock_min, unit, lead_time_days, rows_json) VALUES (` +
      `${q(p.id)}, ${q(p.partNumber)}, ${q(p.name)}, ${q(p.brand)}, ${q(p.family)}, ${q(p.category)}, ${q(p.serie)}, ` +
      `${n(p.stock)}, ${n(p.stock)}, ${n(p.stockMin)}, ${q(p.unit)}, ${n(p.leadTimeDays)}, ${q(JSON.stringify(rows))});`,
  );
}

lines.push('');
lines.push('-- Contador de folios (arranca en IND-AAAA-0001) ─────────────');
lines.push(`INSERT INTO counters (year, last_seq) VALUES (${new Date().getUTCFullYear()}, 0);`);
lines.push('');
lines.push('COMMIT;');
lines.push('');

await writeFile(out, lines.join('\n'), 'utf8');
console.log(`✓ seed.sql escrito: ${CATALOG.length} SKUs → ${out}`);
