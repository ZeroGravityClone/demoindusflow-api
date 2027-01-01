/*
  Base de conocimiento de Soporte (criterio First-Out) — respaldo
  determinístico cuando no hay OPENROUTER_API_KEY o OpenRouter falla.

  Espejo de DIAGNOSIS_RULES / FALLBACK_DIAGNOSIS del Frontend
  (src/data/mockData.js) para que el resultado sea el mismo.
*/

export type DiagnosisRule = {
  match: string[];
  area: string;
  priority: string;
  cause: string;
  evidence: string;
  actions: string[];
};

export const DIAGNOSIS_RULES: DiagnosisRule[] = [
  {
    match: ['temperatura alta', '22 kw', '7.800', '7800', 'descarga'],
    area: 'Mantenimiento Mecánico · Compresores',
    priority: 'P1 · Alta',
    cause:
      'Sobrecarga térmica del compresor de 22 kW: elemento separador saturado y aceite por debajo del nivel operativo a 7.800 h. First-Out: fallo de enfriamiento previo a la caída de presión.',
    evidence: 'Registro de horas + tendencia de temperatura de descarga',
    actions: [
      'Verificar nivel y color del lubricante sintético IND-LUB-8000',
      'Inspeccionar kit filtro separador IND-FLT-SEP (cambio preventivo a 4.000 h)',
      'Limpiar intercambiador y confirmar ventilador de refrigeración',
      'Medir presión de descarga y comparar contra curva nominal 8 bar',
    ],
  },
  {
    match: ['4 bar', '4bar', 'línea neumática', 'linea neumatica', 'caída', 'cayó', 'presión baja'],
    area: 'Ingeniería Neumática · Línea de ensamblaje',
    priority: 'P1 · Alta',
    cause:
      'Regulador de la unidad FRL fuera de rango o filtro de coalescencia saturado: la red cae por debajo de 5 bar en horas pico. First-Out: restricción de caudal aguas arriba del consumo.',
    evidence: 'Manómetro en cabecera de línea + historial de purga',
    actions: [
      'Chequear ajuste del regulador IND-FRL-G12 (mín. 6 bar en cabecera)',
      'Purgar y revisar elemento del filtro de coalescencia',
      'Detectar fugas en racores IND-FIT-08G14 de la rama afectada',
      'Verificar que el compresor 22 kW mantenga la consigna de 8 bar',
    ],
  },
  {
    match: ['válvula', 'valvula', 'no acciona', 'atasc'],
    area: 'Ingeniería Neumática · Automatismos',
    priority: 'P2 · Media',
    cause:
      'Electroválvula 5/2 sin piloto o bobina fuera de especificación: el actuador no completa el ciclo. First-Out: señal eléctrica ausente antes que desgaste mecánico.',
    evidence: 'Multímetro en bobina 24 V DC + prueba manual de pilotaje',
    actions: [
      'Verificar 24 V DC en la bobina de la IND-SOL-52G14',
      'Probar pilotaje manual y limpiar puerto de escape',
      'Revisar conexión del sensor de fin de carrera',
    ],
  },
];

export const FALLBACK_DIAGNOSIS: Omit<DiagnosisRule, 'match'> = {
  area: 'Soporte Técnico de Planta · Triaje',
  priority: 'P2 · Media',
  cause:
    'Sin correlación exacta en la base de conocimiento. Se propone inspección de la red de aire y del tren de tratamiento (First-Out: regulador y filtro antes que el compresor).',
  evidence: 'Descripción del operador + foto adjunta',
  actions: [
    'Confirmar presión de cabecera con manómetro portátil',
    'Revisar purga automática y nivel del compresor',
    'Adjuntar foto de manómetro y etiqueta de la unidad',
  ],
};

/** Primera regla que coincida (criterio First-Out) o el respaldo genérico. */
export function matchRule(text: string): DiagnosisRule {
  const upper = (text || '').toUpperCase();
  const rule = DIAGNOSIS_RULES.find((r) => r.match.some((m) => upper.includes(m.toUpperCase())));
  return rule ?? { match: [], ...FALLBACK_DIAGNOSIS };
}

/**
 * Extractor determinístico de cantidades — espejo del Frontend:
 * "PARTNUM xN" → N; "todo/completo/stock" → 5; si no → 2.
 */
export function parseRequested(text: string, partNumber: string): number {
  const escaped = partNumber.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
  const m = (text || '').match(new RegExp(`${escaped}\\s*[x×]\\s*(\\d+)`, 'i'));
  if (m) return parseInt(m[1], 10);
  return /todo|completo|stock/i.test((text || '').toUpperCase()) ? 5 : 2;
}

/** Extractor semántico cuando el texto no trae códigos exactos. */
export function semanticMatch(text: string, rows: { id: string }[]): string[] {
  const upper = (text || '').toUpperCase();
  const known = new Set(rows.map((r) => r.id));
  const semantic: string[] = [];
  if (/v[áa]lvula|proporcional|ind-vpr/i.test(upper)) semantic.push('vpr-01');
  if (/cilindro|iso 15552|ind-cyl-15552/i.test(upper)) semantic.push('cyl-01');
  if (/iso 6432|ind-cyl-6432/i.test(upper)) semantic.push('cyl-02');
  if (/electrov[áa]lvula|5\/2/i.test(upper)) semantic.push('sol-01');
  if (/frl|regulador|g1\/2/i.test(upper)) semantic.push('frl-01');
  if (/racor|conector|8 ?mm/i.test(upper)) semantic.push('fit-01');
  if (/compresor|tornillo|22 ?kw|15 ?kw/i.test(upper)) semantic.push('cmp-02');
  if (/secador|punto de roc/i.test(upper)) semantic.push('dry-01');
  if (/kit|separador|coalescente/i.test(upper)) semantic.push('flt-01');
  if (/lubricante|8\.?000 h/i.test(upper)) semantic.push('lub-01');
  if (/4\.?000 h|semisint/i.test(upper)) semantic.push('lub-02');
  return [...new Set(semantic)].filter((id) => known.has(id));
}
