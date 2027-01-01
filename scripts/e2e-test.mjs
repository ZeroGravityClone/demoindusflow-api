/*
  Prueba end-to-end de los 9 endpoints contra `wrangler dev` (D1 local).

  Uso:  npm run test

  Secuencia:
    1. Aplica schema.sql + seed.sql a D1 local (siempre desde cero).
    2. Arranca wrangler dev en :8787 y espera a /api/health.
    3. Recorre el contrato (docs/referencias/api-contract.md) endpoint por
       endpoint y valida forma, contenido y coherencia entre sí.
    4. Detiene el servidor y resume los resultados.

  Sin OPENROUTER_API_KEY opera el respaldo determinístico (ai: "fallback"):
  es el camino por defecto de la demo y el que valida este test.
  Si defines OPENROUTER_API_KEY en el entorno se añaden los casos de IA.
*/

import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE = 'http://127.0.0.1:8787';
const YEAR = new Date().getUTCFullYear();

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

const req = async (path, opts = {}) => {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* respuesta sin JSON */
  }
  return { status: res.status, body, headers: res.headers };
};

const sh = (cmd, args) =>
  spawnSync(cmd, args, {
    shell: true,
    stdio: 'inherit',
    env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' },
    cwd: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
  });

/* ── 1) Migración + seed de D1 local ───────────────────────────── */
console.log('\n── D1 local: schema + seed ──');
sh('npx', ['wrangler', 'd1', 'execute', 'indusflow-db', '--local', '--file=./schema.sql']);
sh('npx', ['wrangler', 'd1', 'execute', 'indusflow-db', '--local', '--file=./seed.sql']);

/* ── 2) Servidor ───────────────────────────────────────────────── */
console.log('\n── wrangler dev :8787 ──');
const server = spawn('npx', ['wrangler', 'dev', '--port', '8787'], {
  shell: true,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' },
  cwd: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
});
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d.toString()));
server.stderr.on('data', (d) => (serverLog += d.toString()));

const stop = () => {
  try {
    if (process.platform === 'win32') spawnSync(`taskkill /pid ${server.pid} /T /F`, { shell: true });
    else server.kill('SIGTERM');
  } catch {
    /* ya detenido */
  }
};

let ready = false;
for (let i = 0; i < 120 && !ready; i++) {
  try {
    const r = await fetch(`${BASE}/api/health`);
    if (r.ok || r.status === 503) ready = true;
  } catch {
    await sleep(500);
  }
}
if (!ready) {
  console.error('✗ El servidor no arrancó en 60 s. Log:\n' + serverLog.slice(-3000));
  stop();
  process.exit(1);
}

try {
  /* ── 3) GET /api/health ──────────────────────────────────────── */
  console.log('\n── GET /api/health ──');
  const health = await req('/api/health');
  assert(health.status === 200, `health → 200 (recibido ${health.status})`);
  assert(health.body?.status === 'ok', `status: "${health.body?.status}"`);
  assert(health.body?.ok === true && health.body?.d1 === 'ok', 'ok:true · d1:"ok" (SELECT 1)');
  assert(
    health.body?.ai === 'configured' || health.body?.ai === 'fallback',
    `ai: "${health.body?.ai}" (configured|fallback)`,
  );
  assert(health.body?.db === 'd1' && health.body?.version === '0.1.0', 'db:"d1" · version:"0.1.0"');

  /* ── 4) GET /api/catalog ─────────────────────────────────────── */
  console.log('\n── GET /api/catalog ──');
  const cat = await req('/api/catalog');
  assert(Array.isArray(cat.body) && cat.body.length === 12, `catálogo con ${cat.body?.length}/12 SKUs`);
  const keys = [
    'id', 'partNumber', 'name', 'brand', 'family', 'category', 'serie',
    'stock', 'stockMin', 'unit', 'leadTimeDays', 'status',
  ];
  const missing = (cat.body || []).filter((it) => keys.some((k) => !(k in it)));
  assert(missing.length === 0, `cada ítem trae las ${keys.length} claves del contrato`);
  const frl = (cat.body || []).find((it) => it.partNumber === 'IND-FRL-G12');
  assert(
    frl?.stock === 0 && frl?.status.label === 'FALTA STOCK' && frl?.status.icon === '⚠',
    'stock 0 → status crit/FALTA STOCK/⚠',
  );
  const vpr = (cat.body || []).find((it) => it.partNumber === 'IND-VPR-22NC');
  assert(
    vpr?.stock === 2 && vpr?.stockMin === 4 && vpr?.status.label === 'STOCK BAJO',
    'stock 2 ≤ min 4 → STOCK BAJO (◷)',
  );
  const fit = (cat.body || []).find((it) => it.partNumber === 'IND-FIT-08G14');
  assert(fit?.stock === 140 && fit?.status.label === 'EN STOCK', 'stock 140 > min 50 → EN STOCK (✓)');
  assert(
    (cat.body || []).every((it) => ['neumatica', 'aire', 'mantenimiento'].includes(it.family)),
    'family limitada a neumatica|aire|mantenimiento',
  );
  assert(
    (cat.body || []).slice(0, 3).map((i) => i.partNumber).join(',') === 'IND-VPR-22NC,IND-CYL-15552,IND-CYL-6432',
    'orden del catálogo = orden del seed (idéntico a la demo local)',
  );

  /* ── 5) GET /api/metrics ─────────────────────────────────────── */
  console.log('\n── GET /api/metrics ──');
  const met = await req('/api/metrics');
  const items = cat.body;
  const exp = {
    totalSkus: items.length,
    low: items.filter((i) => i.stock > 0 && i.stock <= i.stockMin).length,
    critical: items.filter((i) => i.stock <= 0).length,
    units: items.reduce((s, i) => s + i.stock, 0),
  };
  assert(met.status === 200, 'metrics → 200');
  assert(
    met.body?.totalSkus === exp.totalSkus && met.body?.low === exp.low &&
      met.body?.critical === exp.critical && met.body?.units === exp.units,
    `metrics = { totalSkus:${exp.totalSkus}, low:${exp.low}, critical:${exp.critical}, units:${exp.units} }`,
  );

  /* ── 6) POST /api/analyze ────────────────────────────────────── */
  console.log('\n── POST /api/analyze ──');
  const chip =
    'Solicitud mixta: 4 válvulas proporcionales IND-VPR-22NC x4, 2 cilindros ISO 15552 IND-CYL-15552 x2 ' +
    'y 1 kit filtro separador IND-FLT-SEP x1. Validar stock y cotizar entrega inmediata.';
  const an = await req('/api/analyze', { method: 'POST', body: JSON.stringify({ text: chip, image: null, mode: 'fast' }) });
  assert(an.status === 200, `analyze fast → 200 (recibido ${an.status})`);
  assert(
    an.body && 'id' in an.body && 'ts' in an.body && 'model' in an.body && 'hasImage' in an.body &&
      'items' in an.body && 'warnings' in an.body && 'steps' in an.body && 'json' in an.body,
    'analyze: claves { id, ts, model, hasImage, items, warnings, steps, json } (sin wrapper)',
  );
  assert(an.body?.model === 'fast' && an.body?.hasImage === false, 'model:"fast" · hasImage:false');
  assert(Array.isArray(an.body?.items) && an.body.items.length === 3, `items detectados: ${an.body?.items?.length}/3`);
  const it0 = an.body?.items?.[0];
  assert(
    it0 && 'id' in it0 && 'partNumber' in it0 && 'name' in it0 && 'brand' in it0 && 'family' in it0 &&
      'category' in it0 && 'serie' in it0 && 'stock' in it0 && 'stockMin' in it0 && 'unit' in it0 &&
      'leadTimeDays' in it0 && 'requested' in it0 && 'rows' in it0,
    'items: claves del contrato (incluye requested y rows)',
  );
  assert(Array.isArray(it0?.rows) && it0.rows.length > 5 && Array.isArray(it0.rows[0]), 'rows: ficha técnica [clave, valor]');
  const vprItem = an.body?.items?.find((i) => i.partNumber === 'IND-VPR-22NC');
  assert(vprItem?.requested === 4 && vprItem?.stock === 2, 'cantidad x4 hidratada con stock real de D1 (2)');
  assert(Array.isArray(an.body?.steps) && an.body.steps.length === 4, `traza fast: 4/4 pasos`);
  assert(
    an.body.steps.every((s) => 'label' in s && 'detail' in s && ['ok', 'warn', 'idle'].includes(s.status)),
    'pasos con { label, detail, status } válidos',
  );
  assert(an.body.steps[2]?.status === 'warn', 'paso de stock en warn cuando hay faltante');
  assert(an.body?.json?.doc_type === 'SALES_QUOTE_REQUEST', 'json.doc_type = SALES_QUOTE_REQUEST');
  assert(an.body.json?.lines?.length === 3 && an.body.json?.totals?.skus === 3, 'json.lines + totals.coherentes');
  assert(an.body.json?.agent?.version === '0.1.0', 'json.agent.version = 0.1.0');
  assert(
    an.body.json?.lines?.every((l) => ['EN STOCK', 'STOCK BAJO', 'FALTA STOCK'].includes(l.status)),
    'status ERP con las etiquetas de stockStatus',
  );
  assert(
    Array.isArray(an.body?.warnings) && an.body.warnings.some((w) => w.includes('IND-VPR-22NC: 2 disp. / 4 sol.')),
    'warnings: "IND-VPR-22NC: 2 disp. / 4 sol."',
  );

  const anFull = await req('/api/analyze', { method: 'POST', body: JSON.stringify({ text: 'IND-SOL-52G14 x6', mode: 'full' }) });
  assert(anFull.body?.steps?.length === 5, `traza full: 5/5 pasos (recibido ${anFull.body?.steps?.length})`);
  assert(
    anFull.body?.steps?.[3]?.label === 'Validación de reglas comerciales',
    'full inserta "Validación de reglas comerciales"',
  );
  assert(anFull.body?.json?.model_mode === 'full', 'json.model_mode = "full"');

  const anEmpty = await req('/api/analyze', { method: 'POST', body: JSON.stringify({ text: '   ', image: null, mode: 'fast' }) });
  assert(anEmpty.status === 400 && typeof anEmpty.body?.detail === 'string', `analyze vacío → 400 detail:"${anEmpty.body?.detail}"`);

  const anUnknown = await req('/api/analyze', { method: 'POST', body: JSON.stringify({ text: 'Pedido de repuestos XYZ-9999 x5', mode: 'fast' }) });
  assert(
    anUnknown.status === 200 && Array.isArray(anUnknown.body?.items) && anUnknown.body.items.length >= 1,
    'código desconocido: no rompe (respaldo determinístico)',
  );

  /* ── 7) POST /api/tickets ────────────────────────────────────── */
  console.log('\n── POST /api/tickets ──');
  const badTicket = await req('/api/tickets', { method: 'POST', body: JSON.stringify({ mode: 'fast' }) });
  assert(badTicket.status === 400 && typeof badTicket.body?.detail === 'string', `sin items → 400 detail:"${badTicket.body?.detail}"`);

  const ticketIn = {
    items: [
      { id: 'vpr-01', partNumber: 'IND-VPR-22NC', name: 'x', requested: 4, unit: 'pza' },
      { id: 'cyl-01', partNumber: 'IND-CYL-15552', name: 'x', requested: 2, unit: 'pza' },
      { id: 'frl-01', partNumber: 'IND-FRL-G12', name: 'x', requested: 1, unit: 'pza' },
    ],
    mode: 'fast',
  };
  const tk = await req('/api/tickets', { method: 'POST', body: JSON.stringify(ticketIn) });
  assert(tk.status === 200, `tickets → 200 (recibido ${tk.status})`);
  const expectedFolio = `IND-${YEAR}-0001`;
  assert(tk.body?.folio === expectedFolio, `folio correlativo ${tk.body?.folio} (esperado ${expectedFolio})`);
  assert(tk.body?.queued === false, 'queued:false (el Backend siempre confirma)');
  assert(tk.body?.totalLines === 3 && tk.body?.mode === 'fast', 'totalLines:3 · mode:"fast"');
  const l0 = tk.body?.lines?.[0];
  assert(
    l0 && 'id' in l0 && 'partNumber' in l0 && 'name' in l0 && 'requested' in l0 && 'applied' in l0 && 'gap' in l0 && 'unit' in l0,
    'líneas con { id, partNumber, name, requested, applied, gap, unit }',
  );
  const frlLine = tk.body?.lines?.find((l) => l.partNumber === 'IND-FRL-G12');
  assert(frlLine?.applied === 0 && frlLine?.gap === 1, 'sin stock: applied:0 · gap:1');
  const vprLine = tk.body?.lines?.find((l) => l.partNumber === 'IND-VPR-22NC');
  assert(vprLine?.applied === 2 && vprLine?.gap === 2, 'stock 2 / pedidos 4 → applied:2 · gap:2');

  // El descuento se refleja en catálogo y métricas
  const cat2 = await req('/api/catalog');
  const vpr2 = cat2.body?.find((i) => i.partNumber === 'IND-VPR-22NC');
  const fit2 = cat2.body?.find((i) => i.partNumber === 'IND-FIT-08G14');
  assert(vpr2?.stock === 0 && vpr2?.status.label === 'FALTA STOCK', 'stock descontado 2 → 0 (y status recalculado)');
  assert(fit2?.stock === 140, 'SKUs no tocados permanecen intactos');
  const met2 = await req('/api/metrics');
  const appliedTotal = tk.body.lines.reduce((s, l) => s + l.applied, 0);
  assert(
    met2.body?.units === exp.units - appliedTotal,
    `units baja en lo aplicado (${appliedTotal}: ${exp.units} → ${met2.body?.units})`,
  );

  // Historial y pre-órdenes
  const hist = await req('/api/tickets');
  assert(Array.isArray(hist.body) && hist.body.length === 1, `historial con ${hist.body?.length} ticket(s)`);
  assert(hist.body?.[0]?.folio === expectedFolio && hist.body?.[0]?.lines?.length === 3, 'historial con sus 3 líneas');
  assert(hist.body?.[0]?.ts && !Number.isNaN(Date.parse(hist.body[0].ts)), 'ts ISO 8601 válido');

  const po = await req('/api/pre-orders');
  assert(Array.isArray(po.body) && po.body.length === 2, `pre-órdenes por gap: ${po.body?.length}/2`);
  const po0 = po.body?.[0];
  assert(
    po0 && 'id' in po0 && 'partNumber' in po0 && 'name' in po0 && 'requested' in po0 && 'fromFolio' in po0 && 'ts' in po0 && 'status' in po0,
    'pre-orden con { id, partNumber, name, requested, fromFolio, ts, status }',
  );
  assert(po0?.status === 'PENDIENTE' && po0?.fromFolio === expectedFolio, 'status PENDIENTE · fromFolio del ticket');
  assert(po.body?.every((p) => p.requested > 0), 'requested = gap (> 0)');

  // Segundo ticket → folio correlativo 0002
  const tk2 = await req('/api/tickets', {
    method: 'POST',
    body: JSON.stringify({ items: [{ partNumber: 'IND-FIT-08G14', requested: 5 }], mode: 'fast' }),
  });
  assert(tk2.body?.folio === `IND-${YEAR}-0002`, `segundo folio correlativo ${tk2.body?.folio}`);
  assert(tk2.body?.lines?.[0]?.applied === 5 && tk2.body?.lines?.[0]?.gap === 0, 'applied:5 · gap:0 (con stock)');
  const po2 = await req('/api/pre-orders');
  assert(po2.body?.length === 2, 'sin gap no se crea pre-orden (sigue en 2)');

  /* ── 8) POST /api/diagnose ───────────────────────────────────── */
  console.log('\n── POST /api/diagnose ──');
  const dg = await req('/api/diagnose', {
    method: 'POST',
    body: JSON.stringify({ text: 'Caída a 4 bar en línea neumática y temperatura alta en compresor 22 kW con 7.800 horas', image: null, mode: 'fast' }),
  });
  assert(dg.status === 200, `diagnose → 200 (recibido ${dg.status})`);
  assert(
    dg.body && ['id', 'ts', 'model', 'hasImage', 'area', 'priority', 'cause', 'evidence', 'actions', 'checklist', 'steps', 'related']
      .every((k) => k in dg.body),
    'diagnose: claves del contrato (sin wrapper)',
  );
  assert(['P1 · Alta', 'P2 · Media', 'P3 · Baja'].includes(dg.body?.priority), `priority válida: "${dg.body?.priority}"`);
  assert(typeof dg.body?.cause === 'string' && dg.body.cause.includes('First-Out'), 'cause con criterio First-Out');
  assert(
    Array.isArray(dg.body?.actions) && dg.body.actions.length >= 3 && dg.body.actions.length <= 4,
    `actions: ${dg.body?.actions?.length}/3-4`,
  );
  assert(
    Array.isArray(dg.body?.checklist) && dg.body.checklist.length === dg.body.actions.length &&
      dg.body.checklist.every((v) => v === false),
    'checklist = false por acción',
  );
  assert(dg.body?.steps?.length === 4, 'traza de soporte: 4/4 pasos');
  const codes = (dg.body?.related || []).filter((c) => typeof c === 'string' && c.startsWith('IND-'));
  const catalogCodes = new Set(items.map((i) => i.partNumber));
  assert(codes.length > 0 && codes.every((c) => catalogCodes.has(c)), `related solo códigos reales: ${codes.join(', ')}`);

  const dgFull = await req('/api/diagnose', { method: 'POST', body: JSON.stringify({ text: 'Electroválvula no acciona', mode: 'full' }) });
  assert(dgFull.status === 200 && dgFull.body?.priority === 'P2 · Media', 'regla de válvula → P2 · Media');

  const dgEmpty = await req('/api/diagnose', { method: 'POST', body: JSON.stringify({ text: '', mode: 'fast' }) });
  assert(dgEmpty.status === 400 && typeof dgEmpty.body?.detail === 'string', 'diagnose vacío → 400 con detail');

  /* ── 9) Salud tras las escrituras ────────────────────────────── */
  console.log('\n── salud tras las escrituras ──');
  const afterWrites = await req('/api/health');
  assert(afterWrites.status === 200 && afterWrites.body?.d1 === 'ok', 'D1 sigue respondiendo tras tickets/reset');

  /* ── 10) CORS ────────────────────────────────────────────────── */
  console.log('\n── CORS ──');
  const pre = await fetch(`${BASE}/api/catalog`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'http://localhost:5173',
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'Content-Type',
    },
  });
  assert(
    pre.headers.get('access-control-allow-origin') === 'http://localhost:5173',
    'preflight acepta http://localhost:5173',
  );
  assert(
    (pre.headers.get('access-control-allow-methods') || '').includes('GET') &&
      (pre.headers.get('access-control-allow-headers') || '').toLowerCase().includes('content-type'),
    'allowMethods GET, POST, OPTIONS · allowHeaders Content-Type',
  );
  const prePages = await fetch(`${BASE}/api/catalog`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://demo.pages.dev', 'Access-Control-Request-Method': 'GET' },
  });
  assert(prePages.headers.get('access-control-allow-origin') === 'https://demo.pages.dev', 'preflight acepta *.pages.dev');
  const preBad = await fetch(`${BASE}/api/catalog`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example.com', 'Access-Control-Request-Method': 'GET' },
  });
  assert(!preBad.headers.get('access-control-allow-origin'), 'orígenes ajenos rechazados');

  const badJson = await fetch(`${BASE}/api/tickets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{esto no es json',
  });
  const badBody = await badJson.json().catch(() => null);
  assert(badJson.status === 400 && typeof badBody?.detail === 'string', 'JSON ilegible → 400 con detail');

  /* ── 11) POST /api/reset ─────────────────────────────────────── */
  console.log('\n── POST /api/reset ──');
  const rs = await req('/api/reset', { method: 'POST', body: '{}' });
  assert(rs.status === 200 && rs.body?.ok === true, 'reset → { ok: true }');

  const cat3 = await req('/api/catalog');
  const vpr3 = cat3.body?.find((i) => i.partNumber === 'IND-VPR-22NC');
  const frl3 = cat3.body?.find((i) => i.partNumber === 'IND-FRL-G12');
  assert(vpr3?.stock === 2 && frl3?.stock === 0, 'stock restaurado al valor semilla (2 y 0)');
  assert(met3units(await req('/api/metrics')), 'métricas recalculadas tras el reset');

  const hist3 = await req('/api/tickets');
  const po3 = await req('/api/pre-orders');
  assert(Array.isArray(hist3.body) && hist3.body.length === 0, 'tickets vacíos tras reset');
  assert(Array.isArray(po3.body) && po3.body.length === 0, 'pre-órdenes vacías tras reset');

  const tk4 = await req('/api/tickets', {
    method: 'POST',
    body: JSON.stringify({ items: [{ partNumber: 'IND-FIT-08G14', requested: 1 }], mode: 'fast' }),
  });
  assert(tk4.body?.folio === `IND-${YEAR}-0001`, `contador reiniciado: folio ${tk4.body?.folio}`);

  /* ── 12) IA (opcional) ───────────────────────────────────────── */
  if (process.env.OPENROUTER_API_KEY) {
    console.log('\n── IA real (OPENROUTER_API_KEY detectada) ──');
    const aiAn = await req('/api/analyze', { method: 'POST', body: JSON.stringify({ text: 'Necesito 3 manómetros', mode: 'fast' }) });
    assert(aiAn.status === 200 && Array.isArray(aiAn.body?.items), 'analyze con IA responde 200');
  } else {
    console.log('\n(IA no probada: sin OPENROUTER_API_KEY — el contrato cubre el respaldo determinístico)');
  }
} catch (err) {
  failed += 1;
  console.error('✗ Excepción durante el test:', err);
} finally {
  stop();
}

function met3units(r) {
  return r.body && typeof r.body.units === 'number' && r.body.units >= 0 && r.body.totalSkus === 12;
}

console.log(`\n${failed ? '✗' : '✓'} E2E: ${passed}/${passed + failed} aserciones`);
process.exit(failed ? 1 : 0);
