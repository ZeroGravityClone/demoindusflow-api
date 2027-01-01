/*
  Errores HTTP con `detail` legible — el Frontend los traduce en toast
  (lee `detail` → `error` → `message` del JSON, ver api-contract.md §1).
*/

import type { Context } from 'hono';
import type { Env } from '../types.ts';

export class HttpError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, detail: string) {
    super(detail);
    this.name = 'HttpError';
    this.status = status;
    this.detail = detail;
  }
}

/** 400 con detalle (validaciones de entrada). */
export const badRequest = (detail: string) => new HttpError(400, detail);

/** 500 con detalle (fallos internos controlados). */
export const serverError = (detail: string) => new HttpError(500, detail);

/** Cuerpo JSON; uno ilegible → 400 con `detail` (lo muestra el toast). */
export async function readBody(c: Context<{ Bindings: Env }>): Promise<Record<string, unknown>> {
  try {
    const body = await c.req.json<Record<string, unknown>>();
    return body && typeof body === 'object' ? body : {};
  } catch {
    throw badRequest('Cuerpo JSON inválido');
  }
}

/** Extrae el dataURL de un `{ image: { dataUrl } }` o null. */
export function extractDataUrl(image: unknown): string | null {
  if (!image || typeof image !== 'object') return null;
  const dataUrl = (image as { dataUrl?: unknown }).dataUrl;
  return typeof dataUrl === 'string' && dataUrl.startsWith('data:') ? dataUrl : null;
}
