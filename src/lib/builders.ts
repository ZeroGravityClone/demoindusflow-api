/*
  Constructores de respuesta — espejos exactos de la lógica local del
  Frontend (src/lib/api.js) para que el JSON salga idéntico esté la IA
  o no: mismos labels, mismos detalles, mismo payload ERP.
*/

import { stockStatus } from './catalog.ts';
import type { FlowItem, Step } from '../types.ts';

/** Traza del Agente — Ventas (3 pasos en fast, 4 en full). */
export function buildSalesSteps(items: FlowItem[], mode: string, warnings: string[]): Step[] {
  const steps: Step[] = [
    { label: 'Parseo de solicitud', detail: `${items.length} ítem(s) detectado(s) en la entrada`, status: 'ok' },
    {
      label: 'Matching en catálogo SQL',
      detail: `${items.length} SKU(s) coinciden con el catálogo industrial ISO`,
      status: 'ok',
    },
    {
      label: 'Cotejo de stock (D1)',
      detail: warnings.length
        ? `${warnings.length} alerta(s): ${warnings[0]}`
        : 'Todo el requerimiento cubierto por stock disponible',
      status: warnings.length ? 'warn' : 'ok',
    },
  ];
  if (mode === 'full') {
    steps.push({
      label: 'Validación de reglas comerciales',
      detail: 'Moneda USD · margen y lead time dentro de política',
      status: 'ok',
    });
  }
  steps.push({
    label: 'Armado de configuración',
    detail: 'Ficha técnica + Stock & Compras + JSON ERP listos',
    status: 'ok',
  });
  return steps;
}

/** Traza del Agente — Soporte (4 pasos). */
export function buildDiagnoseSteps(area: string, priority: string, hasImage: boolean): Step[] {
  return [
    { label: 'Triaje de la falla', detail: 'Solicitud normalizada y clasificada', status: 'ok' },
    { label: 'Consulta a base de conocimiento', detail: `Regla First-Out aplicada · ${area}`, status: 'ok' },
    {
      label: 'Cruce con inventario',
      detail: hasImage ? 'Imagen adjunta procesada (visión)' : 'Sin imagen adjunta',
      status: hasImage ? 'ok' : 'warn',
    },
    {
      label: 'Asignación y checklist',
      detail: `Área ${area.split('·')[0].trim()} · ${priority}`,
      status: 'ok',
    },
  ];
}

/** Payload ERP (json) — idéntico al del Frontend. */
export function buildJsonErp({
  items,
  source,
  model,
  folio = null,
  version = '0.1.0',
}: {
  items: FlowItem[];
  source: string;
  model: string;
  folio?: string | null;
  version?: string;
}) {
  return {
    doc_type: 'SALES_QUOTE_REQUEST',
    folio,
    partner: {
      sector: 'automatización industrial',
      standards: 'ISO 1219 · ISO 15552 · ISO 8573-1',
      currency: 'USD',
    },
    origin: 'indusflow-agent-web',
    model_mode: model,
    source_excerpt: (source || '').slice(0, 160),
    lines: items.map((it) => ({
      sku: it.partNumber,
      qty_requested: it.requested,
      qty_stock: it.stock,
      qty_missing: Math.max(0, it.requested - it.stock),
      unit: it.unit,
      lead_time_days: it.leadTimeDays,
      status: stockStatus(it.stock, it.stockMin).label,
    })),
    totals: {
      skus: items.length,
      missing_skus: items.filter((it) => it.requested > it.stock).length,
    },
    agent: { pipeline: ['parse', 'catalog_match', 'stock_check', 'config_builder'], version },
    ts: new Date().toISOString(),
  };
}

/** Avisos de stock: `IND-XXX: 2 disp. / 4 sol.` */
export function buildWarnings(items: FlowItem[]): string[] {
  return items
    .filter((it) => it.stock < it.requested)
    .map((it) => `${it.partNumber}: ${it.stock} disp. / ${it.requested} sol.`);
}
