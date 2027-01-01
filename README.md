# IndusFlow AI · Backend (`demoindusflow-api`)

API de la demo **IndusFlow AI**: orquestación de agentes de IA multi-departamento para
automatización industrial. Cloudflare Workers + Hono + D1 + OpenRouter, **100 % fiel** al
contrato que generó el Frontend.

> **Fuente de verdad:** [`docs/referencias/api-contract.md`](docs/referencias/api-contract.md)
> (9 endpoints, JSON exacto, reglas de fallback y cola offline).
> [`docs/referencias/ref_sadth_ia.md`](docs/referencias/ref_sadth_ia.md) se usa solo como
> referencia técnica de Cloudflare/OpenRouter: **sin** B2, login, JWT, usuarios ni expedientes.

---

## Stack

| Capa | Tecnología |
| --- | --- |
| Runtime | Cloudflare Workers (TypeScript, `wrangler` v4) |
| HTTP | Hono v4 + middleware CORS |
| Base de datos | Cloudflare D1 (SQLite) — binding `DB` |
| IA | OpenRouter · **main despliegue**: `particle-ai/particle-1:free` (fast) y `nvidia/nemotron-3.5-super-vl:free` (full) — gratuitos con visión · alternativa de pago Gemini en `.dev.vars.example` |
| Validación | `tsc --noEmit` + prueba E2E real contra `wrangler dev` |

---

## Arranque rápido

```bash
npm install
cp .dev.vars.example .dev.vars      # pon tu OPENROUTER_API_KEY (opcional)

npm run db:migrate:local            # schema.sql → D1 local
npm run db:seed:local               # seed.sql   → D1 local (12 SKUs)
npm run dev                         # http://127.0.0.1:8787
```

El Frontend (`../demoindusflow`) ya proxea `/api` → `127.0.0.1:8787` en `vite.config.js`,
así que en desarrollo basta con `npm run dev` aquí y `npm run dev` allá.

> Sin `OPENROUTER_API_KEY` todo funciona: los endpoints de IA caen al **respaldo
> determinístico** sobre D1 y `GET /api/health` reporta `ai: "fallback"`.

---

## Secretos y automatización (`.dev.vars`)

**Un solo archivo** para pegar todas las claves: [`.dev.vars`](.dev.vars) (git-ignored,
nunca se versiona ni se sube con `wrangler deploy`). La plantilla trackeada es
[`.dev.vars.example`](.dev.vars.example).

```bash
cp .dev.vars.example .dev.vars   # y pegas tus claves en .dev.vars
. .\scripts\load-env.ps1         # las carga en la sesión (imprime solo nombres)
```

`load-env.ps1` **nunca imprime valores**: muestra el nombre y la longitud de cada clave.

| Clave en `.dev.vars` | Qué desbloquea |
| --- | --- |
| `OPENROUTER_API_KEY` | IA real en `POST /api/analyze` y `/api/diagnose` (si está vacía → respaldo determinístico) |
| `OPENROUTER_MODEL_FAST` / `…_FULL` | modelos de OpenRouter — por defecto los `:free` con visión; Gemini (pago) queda comentado como alternativa en `wrangler.jsonc` |
| `AI_TIMEOUT_MS` | timeout de la llamada a IA en ms (default `14000`; siempre < 15 s del Frontend) |
| `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` | `wrangler deploy`, `wrangler d1 … --remote`, `wrangler secret put`, `wrangler tail` |
| `GH_TOKEN` | `gh` CLI: crear el repo, push, PRs, issues y releases |

> Cloudflare no emite “JWT” para API: usa un **API Token** (Bearer). Créalo en
> *dash.cloudflare.com/profile/api-tokens* con permisos **Cloudflare Workers Scripts: Edit**,
> **D1: Edit** y **Account Settings: Read**. Alternativa interactiva: `npx wrangler login`.
> GitHub: *fine-grained PAT* con **Contents R/W · Metadata R · Pull requests R/W · Issues R/W**.

**Seguridad:** `wrangler dev` inyecta `.dev.vars` solo en el proceso local — el Worker solo
lee `OPENROUTER_*` y `ALLOWED_ORIGINS`, y `wrangler deploy` **no** sube el archivo
(los secretos en producción van con `wrangler secret put`).

---

## Scripts

| Script | Qué hace |
| --- | --- |
| `npm run dev` | `wrangler dev --port 8787` |
| `npm run db:migrate:local` | Aplica `schema.sql` a D1 local |
| `npm run db:seed:local` | Siembra los 12 SKUs + fichas técnicas |
| `npm run db:reset:local` | Migración + seed desde cero |
| `npm run typecheck` | `tsc --noEmit` (TypeScript estricto) |
| `npm run test:unit` | 58 aserciones de lógica pura (parseo IA, filtro anti-alucinación, First-Out, traza, prompts) |
| `npm run test:e2e` | 77 aserciones: migra, arranca `wrangler dev` y recorre los 9 endpoints |
| `npm run test` | `typecheck` + `test:unit` + `test:e2e` (la batería completa) |
| `npm run seed:gen` | Regenera `seed.sql` desde el seed del Frontend |
| `npm run deploy` | `wrangler deploy` |

---

## Estructura

```
demoindusflow-api/
├── schema.sql                 # D1: inventory, tickets, ticket_lines, pre_orders,
│                              #     support_logs, counters (+ índices)
├── seed.sql                   # GENERADO: 12 SKUs IND-* + fichas (rows_json)
├── wrangler.jsonc             # binding DB, vars, compat date
├── .dev.vars.example          # OPENROUTER_API_KEY / MODELOS / ALLOWED_ORIGINS
├── docs/referencias/          # api-contract.md + ref_sadth_ia.md  (ignorado por git)
├── scripts/
│   ├── e2e-test.mjs           # 77 aserciones contra wrangler dev
│   ├── unit-test.mjs          # 58 aserciones de lógica pura (IA/prompts/matcher)
│   └── gen-seed.mjs           # seed.sql ← demoindusflow/src/data/mockData.js
└── src/
    ├── index.ts               # app Hono: CORS + rutas + errores con `detail`
    ├── types.ts               # tipos del contrato (camelCase) + Env
    ├── lib/
    │   ├── catalog.ts         # D1 → JSON, status, métricas, filtro anti-alucinación
    │   ├── builders.ts        # steps[] y json ERP (espejo exacto del Frontend)
    │   ├── rules.ts           # base de conocimiento First-Out + matcher local
    │   ├── prompts.ts         # system prompts anti-alucinación + extractJson
    │   ├── ai.ts              # cliente OpenRouter (timeout 4,5 s, nunca lanza)
    │   ├── tickets.ts         # transacción D1 (folio, stock, pre-órdenes) + reset
    │   └── http.ts            # HttpError con `detail` + lectura de cuerpo
    └── routes/
        ├── health.ts          # GET  /api/health
        ├── catalog.ts         # GET  /api/catalog · GET /api/metrics
        ├── orders.ts          # GET  /api/pre-orders · GET /api/tickets
        ├── tickets.ts         # POST /api/tickets · POST /api/reset
        └── ai.ts              # POST /api/analyze · POST /api/diagnose
```

---

## Endpoints

| Método | Ruta | Notas |
| --- | --- | --- |
| GET | `/api/health` | `SELECT 1` + `ai: configured\|fallback` → `200 {status:"ok", ok, d1, ai, db, version}` (503 `degraded` si D1 no responde) |
| GET | `/api/catalog` | 12 SKUs con stock vivo + `status` (`FALTA STOCK`/`STOCK BAJO`/`EN STOCK`) |
| GET | `/api/metrics` | `{ totalSkus, low, critical, units }` derivados del stock real |
| GET | `/api/pre-orders` | Más reciente primero · `status: PENDIENTE` |
| GET | `/api/tickets` | Historial con `lines[]` (`requested` / `applied` / `gap`) |
| POST | `/api/tickets` | **Transacción atómica**: folio `IND-AAAA-NNNN`, descuento `min(stock, requested)`, pre-órdenes por `gap > 0` |
| POST | `/api/reset` | Stock → semilla; limpia tickets, líneas, pre-órdenes, auditoría y contador |
| POST | `/api/analyze` | IA → hidratación desde D1 → `items[]`, `warnings[]`, `steps[]`, `json` ERP |
| POST | `/api/diagnose` | IA → `area`, `priority`, `cause` (First-Out), `actions[]`, `related[]` |

Errores: **siempre** JSON con `{ "detail": "…" }` (o `{ "error": … }`), que es lo que el
Frontend muestra en el toast.

---

## Ingeniería de prompts (anti-alucinación)

1. **El modelo solo elige código y cantidad.** Stock, ficha técnica (`rows_json`),
   `leadTimeDays` y `status` los hidrata el Worker desde D1.
2. **Digest limitado**: al modelo solo se le pasa `partNumber | name | unit` del inventario
   real — nunca stock ni precios.
3. **Filtro posterior**: todo `partNumber` devuelto que no exista en D1 se descarta y se
   avisa en `warnings[]` (o se omite de `related[]`).
4. **Visión**: si la etiqueta/foto es borrosa o ambigua **no se adivina**: se pide
   verificación humana en `warnings[]`.
5. **Tolerancia a fallos**: sin clave, timeout (4,5 s), HTTP de error o JSON inválido →
   respaldo determinístico sobre D1 (mismo matcher que la demo local). **Nunca un 500**
   que rompa la demo.

---

## CORS

Permitido para `GET, POST, OPTIONS` con `Content-Type`:

- `http://localhost:5173` y `http://127.0.0.1:5173`
- cualquier `https://*.pages.dev`
- la lista de `ALLOWED_ORIGINS` (`.dev.vars` / `wrangler.jsonc`)

---

## Validación

```bash
npm test            # typecheck + unit (58) + E2E (77)
```

**Unitario** (lógica pura, sin red): parseo de la respuesta de la IA (markdown, texto
alrededor, JSON truncado), filtro anti-alucinación (códigos inventados y vacíos
descartados), cantidades `xN`/`todo`/default, matcher First-Out, traza **Fast 4 / Full 5**,
payload ERP, `stockStatus`, prompts y clasificación del cliente OpenRouter.

**E2E** (real contra `wrangler dev` + D1 local): health, catálogo (12 SKUs, orden del seed,
`status` de stock), métricas coherentes, `analyze` (claves/valores del contrato, traza 4/5
pasos, warnings, JSON ERP, 400 con `detail`), tickets (folio correlativo,
`applied`/`gap`, descuento visible en catálogo y métricas, pre-órdenes, segundo folio
`0002`), `diagnose` (prioridad, First-Out, `related` solo códigos reales), CORS (localhost,
`*.pages.dev` y rechazo de ajenos), JSON ilegible → 400 y `reset` (stock semilla +
contador a `0001`).

---

## Despliegue

### Producción (ya desplegado)

**URL del Worker: `https://indusflow-api.digitalth.workers.dev`**

| Paso | Comando | Estado |
| --- | --- | --- |
| 1. D1 | `npx wrangler d1 create indusflow-db` → `database_id` en `wrangler.jsonc` | ✅ `424b8acf-e802-4d6f-bbaf-a1860264162b` |
| 2. Esquema | `npm run db:migrate:remote` | ✅ 6 tablas |
| 3. Seed (12 SKU `IND-*`) | `npm run db:seed:remote` | ✅ 12/12 |
| 4. Secreto | `npx wrangler secret put OPENROUTER_API_KEY` | ✅ |
| 5. Deploy | `npm run deploy` | ✅ |

> `db:seed:remote` existe porque el ejecutor remoto de wrangler rechaza
> `BEGIN TRANSACTION`/`COMMIT`: el script ejecuta una copia sin esas líneas.
> Los `INSERT` son por clave primaria → el seed es de una sola vez.

Verificación real en producción:

```
GET  /api/health   → 200 {"status":"ok","ok":true,"d1":"ok","ai":"configured","db":"d1","version":"0.1.0"}
GET  /api/catalog  → 200 · array de 12 items (IND-VPR-22NC … IND-LUB-4000)
POST /api/analyze  → 200 · 703 ms · IND-FLT-SEP×2, IND-VPR-22NC×1   (IA)
POST /api/analyze  → 200 · 485 ms · hasImage:true                  (visión)
POST /api/diagnose → 200 · 2257 ms · source:"ai" en support_logs   (IA)
CORS  OPTIONS      → 204 · ACAO: https://….pages.dev               (listo para Pages)
```

### Primera vez (desde cero)

```bash
. .\scripts\load-env.ps1
npx wrangler d1 create indusflow-db   # copia el database_id a wrangler.jsonc
npm run db:migrate:remote
npm run db:seed:remote
npx wrangler secret put OPENROUTER_API_KEY
npm run deploy
```

En el Frontend: `VITE_API_URL=https://indusflow-api.digitalth.workers.dev`.
