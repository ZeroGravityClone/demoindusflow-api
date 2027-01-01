/*
  Prueba la clave de OpenRouter contra un modelo concreto SIN exponer la clave.

  USO:
      . .\scripts\load-env.ps1
      node scripts/check-ai.mjs                     # modelo fast por defecto
      node scripts/check-ai.mjs google/gemma-4-31b-it:free
      node scripts/check-ai.mjs --full              # modelo full de wrangler.jsonc
      node scripts/check-ai.mjs --probe-free        # prueba todos los :free con visión

  Imprime: HTTP, modelo usado, latencia y el contenido (recortado).
  Nunca imprime OPENROUTER_API_KEY.
*/

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function varFromWrangler(name) {
  const raw = readFileSync(join(root, 'wrangler.jsonc'), 'utf8');
  const m = raw.match(new RegExp(`"${name}"\\s*:\\s*"([^"]+)"`));
  return m ? m[1] : null;
}

const key = process.env.OPENROUTER_API_KEY;
if (!key) {
  console.log('✗ OPENROUTER_API_KEY vacía (carga .dev.vars primero)');
  process.exit(1);
}

const arg = process.argv[2];

// --probe-free: prueba TODOS los :free con visión y reporta cuáles responden.
if (arg === '--probe-free') {
  const listRes = await fetch('https://openrouter.ai/api/v1/models');
  const list = (await listRes.json()).data;
  const freeVision = list.filter(
    (m) => m.id.endsWith(':free') && (m.architecture?.input_modalities ?? []).includes('image'),
  );
  console.log(`Modelos :free con visión: ${freeVision.length}`);
  for (const m of freeVision) {
    const started = Date.now();
    try {
      const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-Title': 'IndusFlow AI' },
        body: JSON.stringify({
          model: m.id,
          temperature: 0.1,
          max_tokens: 60,
          messages: [{ role: 'user', content: 'Responde solo: OK' }],
        }),
        signal: AbortSignal.timeout(30000),
      });
      const ms = Date.now() - started;
      const d = await r.json().catch(() => ({}));
      const content = d?.choices?.[0]?.message?.content;
      if (r.ok && content) {
        console.log(`  ✓ ${m.id.padEnd(52)} ${String(ms).padStart(6)} ms  ${JSON.stringify(content).slice(0, 30)}`);
      } else {
        const code = d?.error?.code ?? r.status;
        const msg = String(d?.error?.message ?? '').slice(0, 60);
        console.log(`  ✗ ${m.id.padEnd(52)} ${String(ms).padStart(6)} ms  [${code}] ${msg}`);
      }
    } catch (e) {
      console.log(`  ✗ ${m.id.padEnd(52)}    err  ${e.message}`);
    }
  }
  process.exit(0);
}

const model =
  arg && arg !== '--full' && arg !== '--fast'
    ? arg
    : varFromWrangler(arg === '--full' ? 'OPENROUTER_MODEL_FULL' : 'OPENROUTER_MODEL_FAST');

if (!model) {
  console.log('✗ No se encontró el modelo en wrangler.jsonc');
  process.exit(1);
}

console.log(`Clave: presente (${key.length} chars, valor no mostrado)`);
console.log(`Modelo: ${model}`);

const started = Date.now();
const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    'X-Title': 'IndusFlow AI',
  },
  body: JSON.stringify({
    model,
    temperature: 0.1,
    max_tokens: 120,
    messages: [
      { role: 'system', content: 'Responde SOLO con JSON: {"ok":true}' },
      { role: 'user', content: 'di hola' },
    ],
  }),
  signal: AbortSignal.timeout(30000),
});
const ms = Date.now() - started;
const text = await res.text();

let data;
try {
  data = JSON.parse(text);
} catch {
  console.log(`HTTP ${res.status} (${ms} ms) · cuerpo no JSON: ${text.slice(0, 200)}`);
  process.exit(1);
}

if (!res.ok) {
  console.log(`HTTP ${res.status} (${ms} ms) · ERROR: ${JSON.stringify(data.error ?? data).slice(0, 300)}`);
  process.exit(1);
}

const content = data?.choices?.[0]?.message?.content;
console.log(`HTTP ${res.status} (${ms} ms) · modelo devuelto: ${data.model ?? '-'}`);
console.log(`contenido: ${JSON.stringify(content ?? null).slice(0, 200)}`);
console.log(typeof content === 'string' && content.trim() ? '✓ IA responde OK' : '✗ contenido vacío');
