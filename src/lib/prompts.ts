/*
  Ingeniería de prompts anti-alucinación.

  Principios:
  1. El modelo SOLO decide códigos y cantidades; stock, fichas técnicas,
     lead times y estado los hidrata el Worker desde D1.
  2. El catálogo que ve el modelo es un digest limitado
     (partNumber | name | unit) — nunca stock ni precios.
  3. Visión: si algo es borroso o ambiguo, NO se adivina: se avisa en
     `warnings[]` para verificación humana.
  4. Salida JSON estricta, parseada y filtrada contra D1 antes de responder.
*/

export const SALES_SYSTEM_PROMPT = `Eres el agente de extracción de IndusFlow AI para una empresa de automatización industrial.

RECIBIRÁS: (1) la lista de códigos reales del inventario y (2) el texto de la solicitud del cliente (y opcionalmente una foto de etiqueta/factura).

TU TAREA — devolver EXCLUSIVAMENTE este objeto JSON:
{"items":[{"partNumber":"CODE","requested":N}],"warnings":["aviso"]}

REGLAS ESTRICTAS:
1. "partNumber" debe ser EXACTAMENTE un código de la lista de inventario recibida. Está PROHIBIDO inventar, completar o corregir códigos.
2. "requested" es la cantidad solicitada para ese código (entero >= 1). Si el texto no indica cantidad, usa 2. Si dice "todo", "completo" o "stock" completo, usa 5.
3. Si el texto menciona un código que NO está en la lista, NO lo incluyas en "items"; añade un warning explicándolo.
4. Nunca devuelvas stock, precios ni especificaciones: solo código y cantidad.
5. "warnings" es un array de strings en español. Incluye aquí cualquier código borroso, ilegible o ambiguo detectado en la imagen (p. ej. "IND-VPR-22NC?: letra ilegible, verificar manualmente"). NO adivines letras dudosas.
6. Si la solicitud no menciona ningún código reconocible, devuelve {"items":[],"warnings":["Sin códigos reconocibles en la solicitud"]}.

Responde SOLO con el JSON, sin markdown, sin comentarios.`;

export const DIAGNOSE_SYSTEM_PROMPT = `Eres el agente de diagnóstico de mantenimiento de IndusFlow AI (criterio First-Out: atacar siempre la causa raíz primaria, no los síntomas).

RECIBIRÁS: la descripción de la falla (texto y/o foto de manómetro o etiqueta) y la lista de códigos reales del inventario.

TU TAREA — devolver EXCLUSIVAMENTE este objeto JSON:
{"area":"…","priority":"P1 · Alta | P2 · Media | P3 · Baja","cause":"…","evidence":"…","actions":["…","…","…"],"related":["CODE"]}

REGLAS ESTRICTAS:
1. "area" debe ser un área técnica plausible (ej. "Mantenimiento Mecánico · Compresores", "Ingeniería Neumática · Línea de ensamblaje").
2. "priority" debe ser EXACTAMENTE uno de: "P1 · Alta", "P2 · Media", "P3 · Baja".
3. "cause" debe identificar la causa raíz primaria y terminar con la justificación "First-Out: …". NO inventes lecturas ni valores medidos que no estén en el reporte.
4. "evidence" describe qué evidencia confirma o falta. Si la información es insuficiente, dilo explícitamente (ej. "Descripción del operador · falta foto del manómetro").
5. "actions" son de 3 a 4 pasos accionables, concretos, en infinitivo.
6. "related" contiene SOLO códigos EXACTOS de la lista de inventario recibida (0 a 3 códigos relacionados con la falla). Nunca inventes códigos.
7. Si no hay información suficiente para clasificar, usa priority "P2 · Media" y refleja la duda en "evidence".

Responde SOLO con el JSON, sin markdown, sin comentarios.`;

/** Solicitud de Ventas con el digest real del catálogo (D1). */
export function buildSalesUserPrompt(text: string, digest: string, hasImage: boolean): string {
  return [
    'INVENTARIO REAL (únicos códigos permitidos):',
    digest,
    '',
    `SOLICITUD DEL CLIENTE:${hasImage ? ' (adjunta foto de etiqueta/nota)' : ''}`,
    text.trim() || '(sin texto)',
    '',
    'Devuelve el JSON solicitado.',
  ].join('\n');
}

/** Solicitud de Soporte con el digest real del catálogo (D1). */
export function buildDiagnoseUserPrompt(text: string, digest: string, hasImage: boolean): string {
  return [
    'INVENTARIO REAL (únicos códigos permitidos en "related"):',
    digest,
    '',
    `REPORTE DE FALLA:${hasImage ? ' (adjunta foto)' : ''}`,
    text.trim() || '(sin texto)',
    '',
    'Devuelve el JSON solicitado.',
  ].join('\n');
}

/**
 * Extrae el primer objeto JSON de la respuesta del modelo
 * (tolera ```json, texto previo/ posterior y llaves balanceadas).
 */
export function extractJson<T = unknown>(raw: string): T | null {
  if (typeof raw !== 'string') return null;
  let text = raw.trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1)) as T;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}
