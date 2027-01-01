/*
  Cliente de OpenRouter — nunca lanza: si falta la clave, falla el timeout o
  la respuesta no sirve, el llamador cae al respaldo determinístico (matcher
  sobre D1) y la demo sigue funcionando.

  Tres defensas para los modelos GRATUITOS (:free), que se saturan rotando:
    1. reasoning desactivado → sin él, los modelos razonadores se comen
       max_tokens y devuelven content: null (lo vimos en producción).
    2. cadena de respaldo → si el principal devuelve 429/contenido vacío,
       se intenta el siguiente modelo dentro del mismo presupuesto de tiempo.
    3. timeout global configurable por AI_TIMEOUT_MS (14 s por defecto),
       siempre por debajo del timeout del Frontend (15 s), para que la PWA
       alcance a recibir la respuesta antes de abortar.
*/

import type { Env } from '../types.ts';

/** Timeout por defecto (ms); se sobreescribe con la var AI_TIMEOUT_MS. */
export const AI_TIMEOUT_MS = 14000;

/** Timeout efectivo: AI_TIMEOUT_MS si es un entero > 0, si no el defecto. */
export function aiTimeoutMs(env: Env): number {
  const n = Number(env.AI_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : AI_TIMEOUT_MS;
}

/**
 * Cadena por defecto de respaldo (todos con visión, gratuitos).
 * Estado en vivo: node scripts/check-ai.mjs --probe-free
 */
export const DEFAULT_MODEL_CHAIN = [
  'particle-ai/particle-1:free',
  'nvidia/nemotron-3.5-super-vl:free',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
  'google/gemma-4-26b-a4b-it:free',
  'google/gemma-4-31b-it:free',
];

export type ChatInput = {
  system: string;
  user: string;
  /** dataURL de la imagen (data:image/…;base64,…) si hay visión. */
  image?: string | null;
  /** Modelo a usar (fast por defecto). */
  model?: string;
  maxTokens?: number;
};

export type ChatResult = { ok: true; content: string; model: string } | { ok: false; reason: string };

/** ¿Hay clave configurada? */
export function aiConfigured(env: Env): boolean {
  return Boolean(env.OPENROUTER_API_KEY && env.OPENROUTER_API_KEY.trim());
}

/** Modelo efectivo para el modo actual. */
export function pickModel(env: Env, mode: string): string {
  const full = mode === 'full';
  // Despliegue: modelos GRATUITOS (:free) con visión — obligatorio, porque
  // /api/analyze y /api/diagnose pueden recibir foto.
  //   fast → particle-1 (244 ms en el sondeo)   full → nemotron-3.5-super-vl
  // Ver con: node scripts/check-ai.mjs --probe-free
  //   (gemma-4:*free responden 429 upstream; Gemini de pago sigue como opción)
  const fallback = full ? 'nvidia/nemotron-3.5-super-vl:free' : 'particle-ai/particle-1:free';
  const configured = full ? env.OPENROUTER_MODEL_FULL : env.OPENROUTER_MODEL_FAST;
  return (configured || fallback).trim();
}

/**
 * Modelos a intentar, en orden: el principal + la cadena de respaldo,
 * sin duplicados. Los :free se saturan rotando (429 upstream), así que
 * el siguiente candidato salva la petición dentro del mismo presupuesto.
 */
export function candidateModels(env: Env, primary: string): string[] {
  const extra = (env.OPENROUTER_MODEL_FALLBACKS || DEFAULT_MODEL_CHAIN.join(','))
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return [primary, ...extra].filter((m, i, all) => all.indexOf(m) === i);
}

/** Intenta UN modelo con su propio tope de tiempo. Nunca lanza. */
async function tryModel(env: Env, input: ChatInput, model: string, timeoutMs: number): Promise<ChatResult> {
  const userContent: unknown = input.image
    ? [
        { type: 'text', text: input.user },
        { type: 'image_url', image_url: { url: input.image } },
      ]
    : input.user;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json',
        'X-Title': 'IndusFlow AI',
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        max_tokens: input.maxTokens ?? 2000,
        // Sin reasoning: con él activo los modelos razonadores agotan
        // max_tokens y devuelven content:null (visto en producción).
        reasoning: { enabled: false },
        messages: [
          { role: 'system', content: input.system },
          { role: 'user', content: userContent },
        ],
      }),
      signal: controller.signal,
    });

    if (!res.ok) return { ok: false, reason: `http-${res.status}` };

    const data = (await res.json()) as {
      choices?: { message?: { content?: unknown } }[];
      error?: { message?: string };
    };
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      return { ok: false, reason: data?.error?.message || 'empty-content' };
    }
    return { ok: true, content, model };
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError';
    return { ok: false, reason: aborted ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Llama a OpenRouter con la cadena de modelos y devuelve el texto del
 * asistente. Respeta el presupuesto global AI_TIMEOUT_MS: cada intento
 * recibe como máximo 7 s y el total nunca lo supera.
 */
export async function chat(env: Env, input: ChatInput): Promise<ChatResult> {
  if (!aiConfigured(env)) return { ok: false, reason: 'no-key' };

  const primary = (input.model || pickModel(env, 'fast')).trim();
  const deadline = Date.now() + aiTimeoutMs(env);
  let last = 'no-attempt';

  for (const model of candidateModels(env, primary)) {
    const remaining = deadline - Date.now();
    if (remaining < 800) break; // sin tiempo suficiente para un intento útil
    const result = await tryModel(env, input, model, Math.min(remaining, 7000));
    if (result.ok) return result;
    last = result.reason;
  }
  return { ok: false, reason: last };
}
