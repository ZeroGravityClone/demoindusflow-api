/*
  Test unitario de la lógica pura (sin D1 ni red).

  Uso:  npm run test:unit

  Cubre lo que el E2E no puede: parseo de la respuesta de la IA,
  filtro anti-alucinación, matcher First-Out, construcción de la traza
  y del payload ERP, prompts y clasificación del cliente OpenRouter.

  Node ≥ 22 importa los .ts directamente (type stripping).
*/

import {
  DIAGNOSE_SYSTEM_PROMPT,
  SALES_SYSTEM_PROMPT,
  buildDiagnoseUserPrompt,
  buildSalesUserPrompt,
  extractJson,
} from '../src/lib/prompts.ts';
import { matchRule, parseRequested, semanticMatch } from '../src/lib/rules.ts';
import { buildDiagnoseSteps, buildJsonErp, buildSalesSteps, buildWarnings } from '../src/lib/builders.ts';
import { parseSpecRows, sanitizeCodes, stockStatus } from '../src/lib/catalog.ts';
import { aiConfigured, aiTimeoutMs, candidateModels, chat, DEFAULT_MODEL_CHAIN, pickModel } from '../src/lib/ai.ts';

let passed = 0;
let failed = 0;
const assert = (cond, msg) => {
  if (cond) {
    passed += 1;
    console.log(`✓ ${msg}`);
  } else {
    failed += 1;
    console.error(`✗ ${msg}`);
  }
};

/* ── 1) extractJson (respuesta del modelo) ─────────────────────── */
console.log('\n── extractJson ──');
assert(extractJson('{"a":1}')?.a === 1, 'JSON plano');
assert(extractJson('```json\n{"a":1}\n```')?.a === 1, 'JSON en bloque markdown');
assert(extractJson('Claro, aquí está:\n{"items":[]}\nEspero que ayude.')?.items?.length === 0, 'JSON con texto alrededor');
assert(extractJson('{"msg":"tiene } llave } dentro"}')?.msg === 'tiene } llave } dentro', 'llaves dentro de strings');
assert(extractJson('{"a":1') === null, 'JSON truncado → null');
assert(extractJson('sin json aquí') === null, 'sin JSON → null');
assert(extractJson(null) === null, 'entrada no string → null');

/* ── 2) Filtro anti-alucinación ────────────────────────────────── */
console.log('\n── sanitizeCodes ──');
const catalog = new Map([
  ['IND-VPR-22NC', { part_number: 'IND-VPR-22NC' }],
  ['IND-CYL-15552', { part_number: 'IND-CYL-15552' }],
]);
const san = sanitizeCodes(['ind-vpr-22nc', 'IND-NOEXISTE', 'IND-VPR-22NC', 42, ''], catalog);
assert(san.valid.join(',') === 'IND-VPR-22NC', 'códigos válidos (normalizados + sin duplicados)');
assert(san.dropped.join(',') === 'IND-NOEXISTE', 'código inventado descartado');
assert(!san.valid.includes('IND-NOEXISTE') && !san.valid.includes(''), 'nunca pasa un código no catálogo');

/* ── 3) Cantidades (espejo del Frontend) ───────────────────────── */
console.log('\n── parseRequested ──');
assert(parseRequested('Llevar IND-VPR-22NC x4 por favor', 'IND-VPR-22NC') === 4, 'PARTNUM x4 → 4');
assert(parseRequested('IND-CYL-15552 × 7', 'IND-CYL-15552') === 7, 'separador × → 7');
assert(parseRequested('Mandar todo el stock de IND-FIT-08G14', 'IND-FIT-08G14') === 5, '"todo" → 5');
assert(parseRequested('Necesito IND-SOL-52G14', 'IND-SOL-52G14') === 2, 'sin cantidad → 2 (default)');

/* ── 4) Matcher First-Out ──────────────────────────────────────── */
console.log('\n── matchRule ──');
const r1 = matchRule('Temperatura alta en compresor 22 kW con 7.800 horas');
assert(r1.priority === 'P1 · Alta' && r1.area.includes('Compresores'), 'regla térmica → P1 · Alta');
const r2 = matchRule('La electroválvula no acciona el actuador');
assert(r2.priority === 'P2 · Media' && r2.area.includes('Automatismos'), 'regla válvula → P2 · Media');
const r3 = matchRule('algo totalmente desconocido sin indicios');
assert(r3.area === 'Soporte Técnico de Planta · Triaje' && r3.actions.length === 3, 'sin regla → respaldo First-Out');
assert(r1.cause.includes('First-Out:') && r3.cause.includes('First-Out:'), 'causa siempre justifica First-Out');

const sem = semanticMatch('necesito un kit separador para el compresor', [{ id: 'flt-01' }, { id: 'vpr-01' }]);
assert(sem.includes('flt-01'), 'matching semántico cuando no hay código exacto');

/* ── 5) Traza (contrato: Fast = 4, Full = 5) ───────────────────── */
console.log('\n── buildSalesSteps / buildDiagnoseSteps ──');
const items = [
  { partNumber: 'IND-VPR-22NC', requested: 4, stock: 2, stockMin: 4, unit: 'pza', leadTimeDays: 12, id: 'vpr-01' },
];
const fast = buildSalesSteps(items, 'fast', ['IND-VPR-22NC: 2 disp. / 4 sol.']);
const full = buildSalesSteps(items, 'full', []);
assert(fast.length === 4, `Fast → ${fast.length}/4 pasos`);
assert(full.length === 5, `Full → ${full.length}/5 pasos`);
assert(
  full[3].label === 'Validación de reglas comerciales' && fast[3].label === 'Armado de configuración',
  'la validación comercial solo aparece en Full (antes del último paso)',
);
assert(fast[2].status === 'warn' && fast[2].detail.includes('1 alerta(s)'), 'paso de stock en warn con detalle');
assert(buildSalesSteps(items, 'fast', [])[2].status === 'ok', 'sin alertas → paso en ok');
assert(buildDiagnoseSteps('A · B', 'P2 · Media', false).length === 4, 'diagnose → 4 pasos');
assert(buildDiagnoseSteps('A · B', 'P2 · Media', true)[2].status === 'ok', 'con imagen → cruce de inventario en ok');

/* ── 6) Payload ERP + warnings ─────────────────────────────────── */
console.log('\n── buildJsonErp / buildWarnings ──');
const json = buildJsonErp({ items, source: 'IND-VPR-22NC x4', model: 'fast' });
assert(json.doc_type === 'SALES_QUOTE_REQUEST' && json.folio === null, 'doc_type + folio null');
assert(json.lines[0].sku === 'IND-VPR-22NC' && json.lines[0].qty_requested === 4, 'línea ERP con sku y cantidad');
assert(json.lines[0].qty_missing === 2 && json.lines[0].qty_stock === 2, 'faltante = pedidos − stock');
assert(json.lines[0].status === 'STOCK BAJO', 'status ERP con etiqueta stockStatus');
assert(json.totals.skus === 1 && json.totals.missing_skus === 1, 'totales coherentes');
assert(json.source_excerpt.length <= 160, 'source_excerpt truncado a 160');
assert(json.agent.pipeline.join(',') === 'parse,catalog_match,stock_check,config_builder', 'pipeline del agente');
assert(buildWarnings(items).join('') === 'IND-VPR-22NC: 2 disp. / 4 sol.', 'formato de warning');
assert(buildWarnings([{ ...items[0], stock: 10, requested: 2 }]).length === 0, 'sin faltante → sin warnings');

/* ── 7) stockStatus + rows ─────────────────────────────────────── */
console.log('\n── stockStatus / parseSpecRows ──');
assert(stockStatus(0, 4).label === 'FALTA STOCK' && stockStatus(0, 4).icon === '⚠', '0 → FALTA STOCK ⚠');
assert(stockStatus(2, 4).label === 'STOCK BAJO' && stockStatus(2, 4).icon === '◷', '2 ≤ 4 → STOCK BAJO ◷');
assert(stockStatus(140, 50).label === 'EN STOCK' && stockStatus(140, 50).icon === '✓', '140 > 50 → EN STOCK ✓');
assert(parseSpecRows('[["a","b"],["c","d"]]').length === 2, 'rows_json válido → pares');
assert(parseSpecRows('esto no es json').length === 0, 'rows_json roto → [] (no rompe)');
assert(parseSpecRows('[{"k":"v"}]').length === 0, 'rows_json con forma rara → []');

/* ── 8) Prompts anti-alucinación ───────────────────────────────── */
console.log('\n── prompts ──');
assert(SALES_SYSTEM_PROMPT.includes('PROHIBIDO inventar'), 'ventas: prohíbe inventar códigos');
assert(SALES_SYSTEM_PROMPT.includes('NO adivines letras dudosas'), 'ventas: visión no adivina');
assert(SALES_SYSTEM_PROMPT.includes('Nunca devuelvas stock'), 'ventas: el stock lo pone D1');
assert(SALES_SYSTEM_PROMPT.includes('Responde SOLO con el JSON'), 'ventas: salida JSON estricta');
assert(DIAGNOSE_SYSTEM_PROMPT.includes('First-Out'), 'soporte: criterio First-Out');
assert(DIAGNOSE_SYSTEM_PROMPT.includes('P1 · Alta') && DIAGNOSE_SYSTEM_PROMPT.includes('P3 · Baja'), 'soporte: 3 prioridades válidas');
assert(DIAGNOSE_SYSTEM_PROMPT.includes('Nunca inventes códigos'), 'soporte: related solo del catálogo');
assert(DIAGNOSE_SYSTEM_PROMPT.includes('Responde SOLO con el JSON'), 'soporte: salida JSON estricta');
const up = buildSalesUserPrompt('  IND-VPR-22NC x4  ', '- IND-VPR-22NC | Válvula | pza', true);
assert(up.includes('IND-VPR-22NC x4') && up.includes('(adjunta foto'), 'prompt de ventas: texto + digest + foto');
assert(!up.includes('stock'), 'el digest de ventas no lleva stock');
const ud = buildDiagnoseUserPrompt('caída a 4 bar', '- IND-FRL-G12 | FRL | pza', false);
assert(ud.includes('caída a 4 bar') && ud.includes('IND-FRL-G12'), 'prompt de soporte: reporte + digest');

/* ── 9) Cliente OpenRouter ─────────────────────────────────────── */
console.log('\n── ai.ts ──');
assert(aiConfigured({}) === false, 'sin clave → sin IA');
assert(aiConfigured({ OPENROUTER_API_KEY: '  ' }) === false, 'clave vacía → sin IA');
assert(pickModel({}, 'fast') === 'particle-ai/particle-1:free', 'modelo fast por defecto (:free con visión)');
assert(pickModel({}, 'full') === 'nvidia/nemotron-3.5-super-vl:free', 'modelo full por defecto (:free con visión)');
// Despliegue actual: los :free con visión SON el default (coste 0).
assert(
  pickModel({}, 'fast').endsWith(':free') && pickModel({}, 'full').endsWith(':free'),
  'los defaults son :free (coste 0)',
);
// Gemini (de pago) sigue disponible como alternativa por variable.
assert(
  pickModel({ OPENROUTER_MODEL_FAST: 'google/gemini-2.5-flash-lite' }, 'fast') ===
    'google/gemini-2.5-flash-lite',
  'alternativa Gemini activable por variable',
);
assert(
  pickModel({ OPENROUTER_MODEL_FAST: 'otro/modelo' }, 'fast') === 'otro/modelo',
  'variable OPENROUTER_MODEL_FAST respetada',
);
// Timeout configurable: 14 s por defecto, siempre < 15 s del Frontend.
assert(aiTimeoutMs({}) === 14000, 'timeout por defecto 14000 ms');
assert(aiTimeoutMs({ AI_TIMEOUT_MS: '8000' }) === 8000, 'AI_TIMEOUT_MS respetada');
assert(aiTimeoutMs({ AI_TIMEOUT_MS: 'basura' }) === 14000, 'AI_TIMEOUT_MS no numérica → defecto');
assert(aiTimeoutMs({ AI_TIMEOUT_MS: '-5' }) === 14000, 'AI_TIMEOUT_MS negativa → defecto');
// Cadena de respaldo anti-429 (los :free se saturan rotando).
const chain = candidateModels({}, 'particle-ai/particle-1:free');
assert(
  chain[0] === 'particle-ai/particle-1:free' && chain.length === DEFAULT_MODEL_CHAIN.length,
  'cadena por defecto: principal primero y sin duplicarlo',
);
assert(new Set(chain).size === chain.length, 'cadena sin duplicados');
assert(
  candidateModels({ OPENROUTER_MODEL_FALLBACKS: 'a/b:free, c/d:free' }, 'a/b:free').join(',') ===
    'a/b:free,c/d:free',
  'OPENROUTER_MODEL_FALLBACKS respetado (y sin duplicar el principal)',
);
assert(
  candidateModels({}, 'google/gemini-2.5-flash').length === DEFAULT_MODEL_CHAIN.length + 1,
  'principal ajeno a la cadena → 1 + todos los respaldos',
);
const noKey = await chat({}, { system: 's', user: 'u' });
assert(noKey.ok === false && noKey.reason === 'no-key', 'chat sin clave → { ok:false, reason:"no-key" } (no lanza)');

console.log(`\n${failed ? '✗' : '✓'} Unit: ${passed}/${passed + failed} aserciones`);
process.exit(failed ? 1 : 0);
