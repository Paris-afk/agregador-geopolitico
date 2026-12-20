# Agregador Geopolítico — Documentación del proyecto

> Documento de referencia del sistema completo: qué hace, cómo está
> desplegado en el Mac, cómo se lanzan los jobs automáticos, cómo funciona el
> pipeline por dentro y en qué estado real está todo.
>
> Verificado sobre la máquina real (código, base de datos, logs, LaunchAgents,
> crontab y pm2). Fecha de verificación: **2026-12-20**.
>
> Fuentes internas: [`ARCHITECTURE.md`](../ARCHITECTURE.md) (documento de
> diseño del propio proyecto), `src/jobs/daily.ts`, `src/jobs/weekly.ts`,
> `src/lib/*.ts`, `data/geopolitica.db`, `logs/`, `~/.pm2/`,
> `~/Library/LaunchAgents/` y `crontab -l`.
>
> ⚠️ **Avance:** este archivo está pensado para pegarse en Notion (Notion
> importa Markdown). Se intentó crear directamente la página en Notion, pero
> este entorno no tiene el conector de Notion conectado.

---

## 1. Qué es

Sistema personal de **inteligencia geopolítica** que corre en un Mac mini, en
local (puerto 3000, accesible también por Tailscale desde el móvil).

Cada madrugada, sin intervención:

1. **Ingiere** noticias de 11 fuentes RSS, cada una con una **perspectiva
   geopolítica declarada** (`bias`): turca, rusa, china, griega, europea,
   think tank occidental, medio oriente, anglo liberal.
2. **Clasifica** los artículos en *teatros estratégicos* (hilos/temas
   persistentes con memoria).
3. **Analiza** cada teatro con artículos nuevos: triangula perspectivas,
   aplica *cui bono* material, contrasta dicho vs. hecho, detecta desviaciones
   y emite una **predicción falsable** con fecha de revisión.
4. **Conecta** teatros entre sí por cadenas materiales (`thread_links`).
5. **Sintetiza semanalmente** una lectura global del tablero (meta-análisis).
6. **Valida** sus propias predicciones contra la realidad (track record).

**Principio de diseño:** no resume noticias. Analiza *cómo cada perspectiva
encuadra los mismos hechos* y deduce de ahí los intereses materiales.

**Interfaz** (español, estética de boletín de inteligencia, 3 temas
claro/oscuro/auto, responsiva):

| Ruta | Contenido |
|---|---|
| `/dashboard` | Portada: titulares de teatros ordenados por score |
| `/dashboard/[threadId]` | Detalle del teatro + análisis + chat contextual + conexiones |
| `/meta` | Editorial semanal de sistema (meta-análisis) |
| `/predicciones` | Pendientes, próximas a vencer, resueltas y track record |
| `/predicciones/[id]` | Detalle de una predicción + evidencia |
| `/tablero` | Mapa mundial (tensión por país) + grafo de red de teatros |
| `/sources` | CRUD de fuentes + botón "Actualizar ahora" |

La raíz (`/`) sigue siendo la página por defecto de `create-next-app` (el
proyecto entra por `/dashboard`).

---

## 2. Stack técnico

| Capa | Tecnología |
|---|---|
| Framework | Next.js 16.2.10 (App Router) + TypeScript + React 19 |
| Estilos | Tailwind v4 + variables CSS inline (3 temas) |
| ORM / BD | Drizzle ORM + SQLite (`better-sqlite3`) → `data/geopolitica.db` (80 MB) |
| LLM | DeepSeek vía SDK de OpenAI (`baseURL: https://api.deepseek.com`) |
| RSS | `rss-parser` |
| Scraping | `@extractus/article-extractor` |
| Visualización | `d3-geo`, `d3-force`, `topojson-client`, `world-atlas` |
| Scripts | `tsx` + `dotenv` |
| Proceso servidor | `pm2` (app `boletin`) bajo `launchd` |
| Jobs | `crontab` del usuario |
| Runtime | Node v22.11.0 (nvm) → `/Users/parisobedlopezmoreno/.nvm/versions/node/v22.11.0/bin` |
| Zona horaria | Europe/Paris (CET, UTC+1 en diciembre) |

**Modelos** (en `.env.local`, nunca a fuego en el código):

```
DEEPSEEK_MODEL=deepseek-v4-flash
DEEPSEEK_MODEL_FAST=deepseek-v4-flash
DEEPSEEK_MODEL_SMART=deepseek-v4-flash
```

Ambos roles (rápido y analista) apuntan a `deepseek-v4-flash`. Las claves del
`.env.local`: `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL`, `DEEPSEEK_MODEL_FAST`,
`DEEPSEEK_MODEL_SMART` (4 variables).

> `tsx` **no** carga `.env.local` (eso solo lo hace Next). Por eso
> `daily.ts`, `weekly.ts` y `analyze-one.ts` llaman a
> `config({ path: ".env.local" })` al principio y usan **imports dinámicos**
> después, para que el cliente de DeepSeek vea la clave.

---

## 3. Cómo se levanta el proyecto (servidor web)

Hay **dos capas independientes** para que el servidor sobreviva a reinicios:

### Capa 1 — Que el Mac encienda y no se duerma

Ajustes de energía actuales (`pmset -g custom`):

| Ajuste | Valor | Significado |
|---|---|---|
| `sleep` | 0 | El Mac **no entra en reposo** |
| `womp` | 1 | Wake on LAN activado |
| `powernap` | 1 | Power Nap activado |
| `autorestart` | **0** | Iniciar automáticamente tras fallo de alimentación: **DESACTIVADO** |

> ⚠️ Hallazgo: `ARCHITECTURE.md` dice que se activó "Iniciar automáticamente
> después de un fallo de alimentación", pero `autorestart` está a `0`. Tras un
> corte de luz el Mac no se encenderá solo hasta que alguien lo encienda. Si se
> quiere, hay que activarlo en Ajustes del Sistema → Energía (o
> `sudo pmset -a autorestart 1`).

### Capa 2 — Que la app arranque al iniciar sesión (`launchd` + `pm2`)

**LaunchAgent** (creado por `pm2 startup`, propiedad de `root`):

- Archivo: `~/Library/LaunchAgents/pm2.parisobedlopezmoreno.plist`
- `Label`: `com.PM2`
- `RunAtLoad`: `true` → se ejecuta al arrancar la sesión
- `KeepAlive`: `true`, `LaunchOnlyOnce`: `true` → job de un disparo
- `ProgramArguments`:
  ```
  /bin/sh -c /Users/parisobedlopezmoreno/.nvm/versions/node/v22.11.0/lib/node_modules/pm2/bin/pm2 resurrect
  ```
- `EnvironmentVariables`: `PM2_HOME=/Users/parisobedlopezmoreno/.pm2` y un
  `PATH` que incluye el bin de nvm (`.../.nvm/versions/node/v22.11.0/bin`),
  así launchd encuentra `node`.
- Logs: `/tmp/com.PM2.out` y `/tmp/com.PM2.err`

**Qué hace `pm2 resurrect`:** lee `~/.pm2/dump.pm2` (instantánea guardada con
`pm2 save`) y vuelve a levantar los procesos guardados.

**Proceso guardado en `~/.pm2/dump.pm2`:**

| Campo | Valor |
|---|---|
| Nombre | `boletin` |
| Comando | `/Users/.../nvm/versions/node/v22.11.0/bin/npm run start` |
| Directorio | `/Users/parisobedlopezmoreno/Documents/Programacion/Personal/agregador-geopolitico` |
| Modo | `fork_mode`, `autorestart: true` |
| Script npm | `next start -H 0.0.0.0 -p 3000` |
| Logs | `~/.pm2/logs/boletin-out.log` y `~/.pm2/logs/boletin-error.log` |

`-H 0.0.0.0` hace que escuche en todas las interfaces, de modo que Tailscale
puede alcanzarlo.

**Evidencia de que funcionó en el último arranque** (verificado):
- Último boot del Mac: **vie 13 nov 2026 18:58:07** (`kern.boottime`)
- `~/.pm2/pm2.log`: daemon nuevo de pm2 a las **19:00:33** y `App [boletin:0] online` a las **19:00:34** (2,5 min después del boot)
- El proceso lleva **37 días** en marcha con **0 reinicios** (`pm2 list`)
- `http://localhost:3000/dashboard` responde **200**; `node` escucha en `*:3000`

> Nota: `launchctl list | grep com.PM2` no muestra nada ahora mismo. Es lo
> esperable con `LaunchOnlyOnce`: launchd descarga el job cuando termina. La
> prueba real de que se ejecutó al arrancar es el log de pm2 de arriba. La
> comprobación definitiva sigue siendo **reiniciar el Mac** y entrar desde el
> móvil sin tocar nada.
>
> También consta en `~/.pm2/logs/boletin-error.log` un histórico de
> `EADDRINUSE` (puerto 3000 ocupado, 48 líneas): es el síntoma de haber
> arrancado un segundo `boletin` con pm2 ya en marcha. Si se ve: `pm2 delete
> all`, arrancar de nuevo una sola vez y `pm2 save`.

### Operación manual del servidor

```bash
# Producción: no hay recarga en caliente. Cambio de código = build + restart
npm run build
pm2 restart boletin

pm2 list                 # estado
pm2 logs boletin         # logs en vivo
pm2 describe boletin     # detalle del proceso

# Si está caído:
cd /Users/parisobedlopezmoreno/Documents/Programacion/Personal/agregador-geopolitico
pm2 resurrect            # o: pm2 start npm --name boletin -- run start
pm2 list
```

Después de añadir/cambiar procesos en pm2 hay que ejecutar `pm2 save` para que
`dump.pm2` (lo que restaura `pm2 resurrect`) quede actualizado.

**Acceso remoto:** Tailscale en el Mac y en el móvil; se entra por la IP del
tailnet + `:3000`. La IP de Tailscale es fija.

---

## 4. Cómo se lanzan los jobs (cron de macOS)

Los jobs **no** están en launchd ni en pm2: están en el **crontab del usuario**
(`crontab -l`), que es un servicio del sistema y por tanto sobrevive a los
reinicios.

### Entradas actuales (exactas)

```cron
0 23 * * * export PATH="/Users/parisobedlopezmoreno/.nvm/versions/node/v22.11.0/bin:$PATH" && cd /Users/parisobedlopezmoreno/Documents/Programacion/Personal/agregador-geopolitico && npm run job:daily >> logs/daily-$(date +\%Y-\%m-\%d).log 2>&1

0 22 * * 0 export PATH="/Users/parisobedlopezmoreno/.nvm/versions/node/v22.11.0/bin:$PATH" && cd /Users/parisobedlopezmoreno/Documents/Programacion/Personal/agregador-geopolitico && npm run job:weekly >> logs/weekly-$(date +\%Y-\%m-\%d).log 2>&1
```

| Job | Cuándo | Comando | Log |
|---|---|---|---|
| Diario | **Todos los días a las 23:00** hora local (CET/CEST) | `npm run job:daily` → `tsx src/jobs/daily.ts` | `logs/daily-AAAA-MM-DD.log` |
| Semanal | **Domingos a las 22:00** hora local (`0 22 * * 0`) | `npm run job:weekly` → `tsx src/jobs/weekly.ts` | `logs/weekly-AAAA-MM-DD.log` |

Detalles importantes de cada línea:

- `export PATH=".../.nvm/versions/node/v22.11.0/bin:$PATH"` es imprescindible:
  cron arranca con un PATH mínimo y no encontraría el `node` de nvm.
- El `cd` al proyecto hace que `logs/` y `data/geopolitica.db` (rutas
  relativas) apunten al sitio correcto.
- `>>` **añade** al log del día; `2>&1` recoge también stderr.
- Se gestiona **solo** con `crontab -e` / `crontab -l`; no es un archivo dentro
  del proyecto.
- Requiere que el Mac esté encendido y no en reposo (`sleep 0`), y que `cron`
  tenga permiso de Acceso Total al Disco en Privacidad y Seguridad.
- Confirmación en logs: p. ej. `logs/daily-2026-12-19.log` se modificó a las
  23:06 (arrancó a las 23:00 y tardó 377 s); `logs/weekly-2026-12-13.log` se
  modificó a las 22:05 del domingo 13.

### Por qué a esa hora (franjas de precio de DeepSeek)

Desde el 16 de agosto de 2026 DeepSeek factura por franjas: **pico al doble
que valle**. Ventanas de pico: **01:00–04:00 y 06:00–10:00 UTC**.

| Franja | Verano (CEST, UTC+2) | Invierno (CET, UTC+1) |
|---|---|---|
| Pico 1 | 03:00–06:00 | 02:00–05:00 |
| Pico 2 | 08:00–12:00 | 07:00–11:00 |

Con el cron a las 23:00 / 22:00 locales, los jobs corren a 21:00–22:00 UTC:
3–4 horas de margen antes del primer pico todo el año, aunque una corrida se
alargue.

**No ejecutar jobs a mano entre las 07:00 y las 12:00 locales** (caen en el
pico 2).

> ⚠️ Comentarios y diagramas desactualizados dentro del proyecto:
> - `src/jobs/daily.ts` dice "cron de macOS: todas las noches a las 3:00 AM"
> - `src/jobs/weekly.ts` dice "domingo 4:00 AM"
> - `docs/FLUJO.mermaid` pone "01:00 diario" y "02:00 domingos"
>
> El horario real es el del crontab: **23:00 diario / 22:00 domingos**.

### Lanzar un job a mano

```bash
cd /Users/parisobedlopezmoreno/Documents/Programacion/Personal/agregador-geopolitico
npm run job:daily
npm run job:weekly
npx tsx src/jobs/analyze-one.ts <threadId>   # diagnóstico de un solo hilo
```

---

## 5. Pipelines

### 5.1 Pipeline DIARIO — `src/jobs/daily.ts`

Sale con código 0 (éxito) o 1 (error de ingesta). Fases:

| Fase | Función | Qué hace | Si falla |
|---|---|---|---|
| **1. Ingesta** | `ingestAllSources()` (`rss.ts`) | Lee las 11 fuentes activas (timeout 10 s, User-Agent de navegador), inserta artículos nuevos (UNIQUE por `url`), guarda imagen del feed (nivel 1), marca `lastFetchStatus`/`lastFetchAt`, estado inicial `pending` | **Aborta** el pipeline (exit 1) |
| **1b. Imágenes** | `extractImagesForArticles(ingestStart)` (`images.ts`) | Para los artículos nuevos sin imagen del feed: intenta URL real + `og:image` (nivel 2, `MIN_IMAGE_WIDTH=400`, filtra logos con `isGarbageImage`), concurrencia 5, timeout 8 s, tope 150 artículos/corrida. Marca `imageFetchedAt` como centinela | Log y continúa |
| **2. Clasificación** | `classifyUnassignedArticles({ createNewThreads: false })` (`classify.ts`) | Modo diario: asigna artículos `pending` a **hilos existentes** en lotes de 30 (pausa 500 ms). Cada artículo acaba `classified`, `ignored` (ruido) o `deferred` (necesita hilo nuevo). Tope `MAX_ITERATIONS = ceil(pendientes/30) + 5` | Log y continúa (los pendientes se acumulan) |
| **3. Análisis** | `analyzeAllThreads({ onlyWithRecentArticles: true })` (`analyze.ts`) | Analiza solo hilos activos con ≥2 perspectivas y algún artículo con `fetchedAt` en las últimas 24 h. Tope `MAX_THREADS_PER_RUN = 50` (aborta si se supera) | Best-effort por hilo: si uno falla, sigue con los demás |
| **3b. Predicciones** | `evaluateDuePredictions()` (`predictions.ts`) | Evalúa hasta 20 predicciones `pending` con `reviewDate <= hoy` | Log y continúa |

### 5.2 Pipeline SEMANAL — `src/jobs/weekly.ts`

| Fase | Función | Qué hace | Si falla |
|---|---|---|---|
| **1. Clasificación completa** | `classifyUnassignedArticles({ createNewThreads: true })` | Procesa `pending` + `deferred` y **crea hilos nuevos** para temas recurrentes | Si la función lanza una excepción → **aborta** el pipeline (exit 1). Si solo fallan lotes individuales (p. ej. 402), `classify.ts` los cuenta como `batchesFailed` y el pipeline **sigue** con las fases 2–4 (así ocurrió el 13-dic) |
| **2. Consolidación** | `consolidateThreads({ dryRun: false })` (`consolidate.ts`) | Detecta hilos duplicados por señal estructural (dominios + entidades IDF), fusiona grupos disjuntos ≤3 con `mergeThreadStates()` (no se pierde memoria) y recalcula entidades/título | Log y continúa |
| **3. Poda** | `pruneThreads({ dryRun: false })` (`prune.ts`) | Desactiva (`active = false`, **nunca borra**) teatros sin sustancia | Log y continúa |
| **4. Neurona** | `detectThreadLinks()` + `runMetaAnalysis()` (`links.ts`, `meta.ts`) | Detecta conexiones materiales entre teatros (umbral 0.4, tope 80 pares, upsert con `timesConfirmed++`) y ejecuta el meta-análisis global de los top 20 teatros de los últimos 7 días | Log y continúa |

**Por qué diario vs. semanal:** crear hilos es una decisión estructural; un
tema que aparece un solo día es un evento, no un teatro. Analizar es el
latido diario. Para eventos de ruptura se puede crear un hilo a mano desde la
UI.

### 5.3 Flujo de datos

```
sources (bias)
  │ ingestAllSources()
  ▼
articles (pending) ── imágenes nivel 1/2
  │ classifyUnassignedArticles()  [Flash, lotes de 30]
  ▼
threads + article_threads
  │ extractTextsForArticles()  (2 artículos a texto completo; 3 si es primer análisis)
  │ analyzeThread()  [MODEL_SMART, thinking enabled, max_tokens 12000]
  │   ├─ validate: JSON, claves, finish_reason=stop, idioma (≤8% CJK/cirílico), fechas futuras
  │   ├─ verifyPredictionFacts()  [si la predicción es de riesgo]
  │   └─ runRedTeam()             [abogado del diablo]
  ▼
analyses + state del hilo reescrito + countries/actors/domains/tensionLevel + predictions
  │ detectThreadLinks()  (semanal)
  ▼
thread_links
  │ runMetaAnalysis()  (semanal)
  ▼
meta_analyses
  │
  ▼
/dashboard  /meta  /predicciones  /tablero
```

---

## 6. Esquema de base de datos (`data/geopolitica.db`)

Tablas reales (columnas en `snake_case`):

| Tabla | Para qué | Campos clave |
|---|---|---|
| `sources` | Fuentes RSS y su perspectiva | `name`, `rss_url`, `bias` (enum), `active`, `last_fetch_status`, `last_fetch_at` |
| `articles` | Artículos crudos (inmutables salvo enriquecimiento/estado) | `source_id`, `title`, `content`, `url` UNIQUE, `published_at`, `fetched_at` (**manda para novedad**), `classification_status` (`pending`/`classified`/`ignored`/`deferred`), `image_url`, `resolved_url`, `image_fetched_at`, `full_text` (máx 8.000 chars), `full_text_fetched_at` |
| `threads` | Teatros estratégicos | `title`, `description`, **`state`** (memoria acumulada ~350 palabras), `origin` (`ai`/`manual`), `active`, `countries` (JSON ISO alpha-2, máx 6), `actors` (JSON), `domains` (JSON, vocabulario cerrado 1–4), `tension_level` (1–5) |
| `analyses` | Un análisis por teatro y fecha | `thread_id`, `summary`, `cui_bono`, `said_vs_done`, `deviation`, `verdict`, `analysis_date`, `read`, `prediction_statement/condition/falsification/review_date`, `rebuttal`, `alternative_hypothesis`, `rebuttal_verdict` (`sostiene`/`debilita`/`refuta`), `prediction` (legacy) |
| `article_threads` | Puente artículo↔teatro | PK compuesta (`article_id`, `thread_id`) |
| `thread_links` | Conexiones entre teatros | `thread_a`, `thread_b`, `link_type`, `rationale`, `strength` (1–3), `times_confirmed` (upsert), `detected_at`, `last_seen_at` |
| `meta_analyses` | Editorial semanal de sistema | `period_start/end`, `system_reading`, `bloc_formation`, `cross_patterns`, `contradictions`, `verdict`, predicción, `thread_ids`, `read` |
| `predictions` | Registro y validación | `source_type` (`thread`/`meta`), `source_id`, `thread_id`, `statement`, `condition`, `falsification_condition`, `review_date`, `status` (`pending`/`confirmed`/`falsified`/`unverifiable` — **sin `partial`**), `resolution`, `resolved_at`, `evidence_article_ids`, `confidence` (`alta`/`media`/`baja`), `rebuttal` |
| `events` | Existe en el esquema pero **no se usa** (0 filas) | Candidata a eliminar |

**Máquina de estados de `classification_status`:**

```
pending → classified   (encaja en un hilo existente)
pending → ignored      (ruido: deportes, sucesos, irrelevante)
pending → deferred     (necesita hilo NUEVO; el diario no crea hilos)
deferred → classified  (el semanal crea el hilo y lo asigna)
```

**Vocabulario cerrado de dominios** (`DOMAINS_VOCABULARY` en `prompts.ts`,
filtrado en código por `normalizeDomains()`):

```
energia_fosil · energia_nuclear · energia_renovable · rutas_maritimas ·
rutas_terrestres · minerales_criticos · semiconductores ·
armas_convencionales · armas_estrategicas · agua_alimentos · finanzas ·
datos_infraestructura · migracion · industria_manufactura · territorio ·
influencia_politica
```

**Vocabulario cerrado de `bias`:** `greek`, `turkish`, `russian`, `chinese`,
`european`, `western_thinktank`, `middle_east`, `anglo_liberal`, `other`.

### Score del dashboard

```
score = (artículos nuevos hoy × 3)
      + (nº perspectivas × 2)
      + (hay desviación ? 10 : 0)
      + (sin leer ? 5 : 0)
```

La desviación pesa más: que un actor rompa su patrón es la señal de más valor.

---

## 7. Lógica de las piezas clave

### `analyze.ts` — `analyzeAllThreads`

1. Selecciona hilos activos con ≥2 perspectivas; con
   `onlyWithRecentArticles: true`, exige además un artículo con `fetchedAt` en
   las últimas 24 h.
2. Si el hilo ya tiene `state`: envía **solo los artículos nuevos** desde el
   último análisis + el `state`.
3. Si no tiene `state` (primer análisis): envía todos los disponibles
   (máx 40, `ARTICLES_PER_THREAD`).
4. Amplía a texto completo 2 artículos (3 si es el primer análisis).
5. Llama a `analyzeThread()` (MODEL_SMART, thinking activado, `max_tokens:
   12000`, JSON).
6. Valida la respuesta: JSON parseable, claves obligatorias, `finish_reason`
   `stop`, idioma español (≤8 % caracteres CJK/cirílicos), fechas futuras y
   coherentes con el enunciado.
   - Si falla: reintento en modo degradado (sin `fullText`). Si vuelve a
     fallar: descarta el hilo y lo loguea (nunca guarda datos corruptos).
7. Si hay predicción: `verifyPredictionFacts()` → `runRedTeam()` condicional →
   registro en `predictions`.
8. Guarda el análisis y **sobrescribe** `state`, `countries`, `actors`,
   `domains`, `tensionLevel`.

### `verify.ts` + `redteam.ts` — el contra-debate

Solo se ejecuta si la predicción es **de riesgo**:
- fuente única: el hecho clave aparece en 1 sola perspectiva;
- el teatro tiene <3 perspectivas distintas;
- la predicción va contra la inercia (`againstInertia`).

Si está corroborada por 3+ perspectivas y es continuista, se registra con
confianza alta sin red-team. Log:
`CONTRA-DEBATE — N evaluados (fuente única / <3 persp / contra inercia), M saltados (corroborados)`.

Resolución:

```
sostiene → se registra tal cual, confidence alta
debilita → se registra con suggestedRevision, confidence media
refuta   → NO se registra (mejor ninguna que mala)
```

### `consolidate.ts` — fusión de hilos duplicados

- Candidatos vía `signalBetween()`: dominios compartidos (obligatorio) +
  países/actores ponderados por **IDF** (rareza). Entidades presentes en >25 %
  de los hilos activos (hubs) se ignoran.
- Umbral de peso **1.0** para fusionar; `MAX_GROUP_SIZE = 3`; grupos
  disjuntos; greedy por peso descendente.
- **Protección** (`isProtectedThread`): un hilo con ≥5 perspectivas, >150
  artículos o `tensionLevel = 5` **puede absorber pero no ser absorbido**.
- Al fusionar: `mergeThreadStates()` (unifica memorias), `extractEntities()`,
  `proposeMergedTitle()`.

### `prune.ts` — poda

Desactiva (`active = false`) si: <3 artículos y >7 días; 1 sola perspectiva y
>7 días; sin artículos nuevos en 21 días; sin análisis y >14 días. **Nunca**
poda hilos `origin = manual`, con desviación activa o `tensionLevel >= 4`.
Dry-run por defecto en el script suelto; el job semanal lo llama con
`dryRun: false`.

### `links.ts` — conexiones entre teatros

Reutiliza `signalBetween()` con umbral **0.4** (más permisivo que 1.0: busca
relaciones, no identidad). Tope **80 pares** por corrida, ordenados por peso.
Cada par pasa por `classifyLink()` (MODEL_FAST) que decide `linkType`,
`rationale` material y puede decir "sin conexión". Upsert: si el par existe,
incrementa `timesConfirmed` (≥2 = conexión estable).

### `meta.ts` — meta-análisis semanal

1. Toma los **20 teatros** más relevantes con análisis en los últimos 7 días,
   ordenados por `(perspectivas × 2) + (tensionLevel × 3) + (desviación ? 5 : 0)`.
2. Envía por cada uno: título, `state`, verdict, countries, actors, domains,
   tensionLevel, más los `thread_links` entre ellos.
3. Llama a `runMetaAnalysisLLM()` con `META_PROMPT`.
4. Guarda en `meta_analyses`.

### `predictions.ts` — ciclo de falsabilidad

- `registerPrediction()` valida `reviewDate` (futura, coherente con el plazo
  del enunciado; si no, se registra como `unverifiable`).
- `evaluateDuePredictions()` toma `pending` con `reviewDate <= hoy` (tope 20),
  reúne evidencia posterior a `createdAt` y llama al evaluador
  (MODEL_SMART). Reglas: no confirmar por parecido temático, la ausencia del
  hecho es **falsación** (no "inverificable"), `unverifiable` solo si la
  evidencia no permite saberlo.

### Chat contextual

`POST /api/threads/[threadId]/ask` → `askThread()` (MODEL_FAST, temp 0.3) con
el `state` del teatro, último análisis, ~10 artículos recientes (título +
fuente + bias), historial de conversación y teatros conectados. Loguea tokens
usados.

---

## 8. API HTTP (`src/app/api/`)

| Método | Ruta | Qué hace |
|---|---|---|
| POST | `/api/ingest` | Ingesta RSS |
| GET / POST | `/api/sources` | Listar / crear fuentes |
| PATCH / DELETE | `/api/sources/[id]` | Editar / borrar fuente |
| POST | `/api/classify` | Clasificación completa (modo por defecto) |
| POST | `/api/consolidate` | Consolidación de hilos duplicados |
| POST | `/api/analyze` | `analyzeAllThreads()` sin filtro de 24 h |
| GET | `/api/dashboard` | Filas del boletín ordenadas por score + `unreadCount` |
| PATCH | `/api/analyses/[id]/read` | Marcar leído `{ read: boolean }` |
| GET | `/api/map` | Agregado por país: teatros, tensión máx., desviaciones activas, no leídos |
| GET | `/api/network` | Nodos y aristas del grafo |
| GET / POST | `/api/meta` | Último editorial / ejecutar links + meta |
| GET | `/api/threads/[threadId]` | Detalle del teatro |
| POST | `/api/threads/[threadId]/ask` | Chat contextual |
| GET | `/api/predictions` | `dueSoon`, `pending`, `resolved`, `stats` |
| GET | `/api/predictions/[id]` | Detalle + evidencia |
| POST | `/api/predictions/evaluate` | Evaluar predicciones vencidas |
| POST | `/api/test-analysis` | Endpoint de prueba de análisis |

---

## 9. Salvaguardas y reglas de trabajo

(Detalle en `AGENTS.md` y `ARCHITECTURE.md`.) Las más importantes:

- **Un cambio a la vez**, verificando entre medias.
- **Dry-run por defecto** en operaciones destructivas o masivas
  (`PRUNE_APPLY=1`, `BACKFILL_APPLY=1`, etc.).
- **Tope duro** (`MAX_ITERATIONS`, `MAX_THREADS_PER_RUN=50`, 150 imágenes,
  80 pares, 20 evaluaciones) en todo bucle que llame a una API.
- **Validar siempre** las respuestas del LLM antes de guardar.
- **Los contadores no mienten**: el log debe decir lo que de verdad pasó.
- **Reversibilidad**: `active = false`, nunca `DELETE`.
- **Nada de `localStorage`** en React (no funciona en este entorno).
- **Todo bajo `src/`**; alias `@/*` → `./src/*`. Nunca crear `app/` en la raíz.
- **Esquema**: `npm run db:push` (nunca `db:migrate`). Cerrar Studio antes
  (`npm run db:studio` bloquea el SQLite).
- **Producción**: `npm run build` + `pm2 restart boletin`.
- **Modelos solo desde `.env.local`**.
- Scripts standalone: `config({ path: ".env.local" })` al principio.

Salvaguardas que existen por bugs reales: `MAX_ITERATIONS` (bucle infinito que
reprocesó ~8.700 artículos), estado `deferred`, `sanitizeForPrompt()`
(caracteres de control rompían el JSON), detección de idioma (un análisis
salió entero en chino y contaminó el `state`), `max_tokens: 12000` +
`finish_reason`, centinelas `*FetchedAt`, `isValidReviewDate()` (predicciones
con fechas pasadas), feeds de Google News sin URL real, etc.

### Scripts puntuales

```bash
npm run db:seed                                  # fuentes semilla (idempotente por rssUrl)
npm run db:fix-status                            # backfill classificationStatus (una vez)
npm run script:prune-threads                     # dry-run
PRUNE_APPLY=1 npm run script:prune-threads       # aplicar
npm run script:backfill-entities
BACKFILL_NORMALIZE=1 npm run script:backfill-entities
npm run script:clean-images
npm run script:backfill-predictions
```

---

## 10. Coste (DeepSeek)

Tarifas de `deepseek-v4-flash` desde el 16-ago-2026:

| Concepto | Valle | Pico |
|---|---|---|
| 1M input (cache hit) | $0,007 | $0,014 |
| 1M input (cache miss) | $0,22 | $0,44 |
| 1M output | $0,66 | $1,32 |

Estimación en valle: noche tranquila (2–5 hilos) ~$0,02–0,06; noche movida
(20+ hilos) ~$0,20; mes normal ~$2–6.

Claves del bajo coste: Flash en todo, análisis incremental (solo hilos con
novedad), el `state` como memoria comprimida (reduce input 50–70 %), context
caching y modelo barato para tareas mecánicas.

---

## 11. Estado real verificado (2026-12-20, 21:30 CET)

### Servidor y jobs

| Comprobación | Resultado |
|---|---|
| Servidor pm2 `boletin` | `online`, PID 2148, 37 días, 0 reinicios |
| HTTP `localhost:3000/dashboard` | 200 |
| Escucha | `0.0.0.0:3000` (node PID 2278) |
| LaunchAgent pm2 | Existe, propiedad de root; pm2 resurrected 2,5 min tras el boot del 13-nov |
| Último arranque del Mac | 13-nov-2026 18:58 |
| `pmset sleep` | 0 (no duerme) |
| `pmset autorestart` | **0 — apagado** (no reinicia tras corte de luz) |
| Cron diario | Se ejecuta cada día a las 23:00 (último: `logs/daily-2026-12-19.log`, 23:00–23:06) |
| Cron semanal | Se ejecuta domingos a las 22:00 (último: `logs/weekly-2026-12-13.log`) |

### Base de datos

| Métrica | Valor |
|---|---|
| Fuentes | 11 activas, todas `last_fetch_status = ok` (último fetch 2026-12-19 22:00 UTC) |
| Artículos | 33.105 → 17.811 `classified`, 7.002 `ignored`, 38 `deferred`, **8.254 `pending`** |
| Hilos | 352 totales, **131 activos** |
| Análisis | 2.489; **último: 2026-11-14 22:24 UTC** |
| Meta-análisis | 15; último: id 15, **2026-11-08 21:11 UTC** |
| Conexiones (`thread_links`) | 286 |
| Predicciones | 708 → 8 `confirmed`, 13 `falsified`, 7 `unverifiable`, **680 `pending`** |
| Eventos | 0 (tabla sin uso) |

### 🔴 Incidencia activa: sin saldo en DeepSeek (`402 Insufficient Balance`)

- Desde la corrida del **14-nov-2026** los logs muestran
  `402 Insufficient Balance`. Las corridas semanales del 15, 22 y 29 de
  noviembre y 6 y 13 de diciembre fallaron con centenares de errores 402 (la
  última semanal buena fue el **8-nov-2026**; ese domingo se generó el
  meta-análisis id 15).
- **La ingesta sigue funcionando** (cada noche entran ~160–295 artículos
  nuevos; todas las fuentes `ok`).
- **Todo lo que llama al modelo está parado**: clasificación (0 clasificados
  cada noche), análisis (0 hilos), evaluación de predicciones (20 fallidas por
  corrida), imágenes nivel 2 (sigue funcionando porque no usa LLM), meta y
  enlaces.
- Consecuencia: **8.254 artículos `pending` acumulados**, 680 predicciones
  `pending` (las 20 más vencidas se reintentan cada noche y fallan), y la
  última información analizada en el boletín es del **14-nov-2026**.
- Acción: recargar saldo en DeepSeek. Al volver el saldo, ojo: el próximo job
  diario encontrará ~8.250 pendientes → ~276 lotes de clasificación
  (tope 281 iteraciones), y el semanal intentará crear hilos y procesar todo.
  Conviene relanzarlo fuera de la franja de pico (no entre 07:00 y 12:00
  locales) y vigilar el log.

### ⚠️ Inconsistencia detectada en la tabla `sources`

Los nombres de tres fuentes no coinciden con su `rss_url` (el `bias` sí
concuerda con el feed real):

| id | `name` en BD | `rss_url` real | `bias` | Qué es en realidad |
|---|---|---|---|---|
| 1 | TASS | `https://en.protothema.gr/feed/` | greek | Proto Thema (Grecia) |
| 3 | RT | `https://tass.com/rss/v2.xml` | russian | TASS (Rusia) |
| 6 | Protothema English | `https://www.chathamhouse.org/path/83/feed.xml` | western_thinktank | Chatham House (think tank) |

Las demás (Daily Sabah, Xinhua vía Google News, Politico Europe, Anadolu,
Geopolitical Futures, Middle East Eye, The Economist, Kathimerini vía Google
News) coinciden. Los artículos muestran que los feeds traen el contenido
esperado; lo que está mal son los nombres con que se muestran/badgean las
fuentes. No se ha tocado nada: queda anotado para corregir cuando se decida.

### Otras notas

- `README.md` es el boilerplate de `create-next-app` (no describe el
  proyecto).
- El `STATE`/`FLUJO.mermaid` y los comentarios de los jobs tienen horarios
  viejos (01:00/02:00/03:00/04:00) ya sustituidos por 23:00/22:00.
- `pm2` avisa cada día en `~/.pm2/pm2.log` de que hay versión nueva
  (7.0.3 → 7.1.4); cosmético.

---

## 12. Troubleshooting rápido

| Síntoma | Causa probable | Qué hacer |
|---|---|---|
| `/dashboard` no carga en local | pm2 caído | `pm2 list`; `pm2 resurrect` o `pm2 start npm --name boletin -- run start`; `pm2 save` |
| Aparecen dos `boletin` en pm2 / `EADDRINUSE` | Arranque duplicado | `pm2 delete all`, arrancar una vez, `pm2 save` |
| Una ruta nueva da 404 | Servidor sirviendo build viejo | `npm run build && pm2 restart boletin` |
| El job de las 23:00 no dejó log | Cron sin Acceso Total al Disco, Mac dormido/apagado, o PATH roto | Revisar Privacidad y Seguridad → Acceso Total al Disco; `pmset`; `crontab -l` |
| Log con `402 Insufficient Balance` | Sin saldo DeepSeek | Recargar saldo y relanzar job fuera de pico |
| Log con `env: node: No such file or directory` | Falta el `export PATH` de nvm | Comprobar la línea de crontab |
| `db:push` falla | Drizzle Studio abierto bloqueando SQLite | Cerrar Studio y reintentar |
| Tras reiniciar el Mac no levanta pm2 | LaunchAgent no cargado o PATH sin nvm | Revisar plist en `~/Library/LaunchAgents/`, ejecutar el comando `pm2 startup` que corresponda |

---

## 13. Checklist operativa

- Cambio de código → `npm run build` + `pm2 restart boletin` y comprobar en
  escritorio y móvil.
- Cambio de esquema → `npm run db:push` (Studio cerrado) y mirar la tabla.
- Cambio de pipeline → correr `npm run job:daily` (fuera de pico) y **leer el
  log**.
- Antes de dar algo por bueno: ¿compila limpio?, ¿verificado con datos
  reales?, ¿los contadores del log reflejan la realidad?

---

## 14. Capas v2 (20-dic-2026)

Detalle completo en `ARCHITECTURE.md` §15. Resumen:

- **Resumen diario ACH** (`/hoy`, `/api/brief`, tabla `daily_briefs`, fase 3d
  del job diario, `npm run script:brief -- [fecha] [--force]`). Formato fijo por
  movimiento: por qué ahora, H1/H2/H3…, qué lo decide, predicciones afectadas.
- **Eventos estructurados** en `events` (tipo, actor, contraparte, países,
  perspectivas, rompe-patrón), extraídos en el JSON del análisis.
- **Predicciones v2**: probabilidad 0-100, indicadores, tabla
  `prediction_updates`, tracker diario (fase 3c), máx. 3 preguntas clave por
  teatro, Brier + calibración por tramos, bias que anticipó cada resuelta.
- **Actores y arquitecturas** (`actors`, `architectures`): perfiles vivos y
  órdenes regionales con estado; se actualizan en el análisis.
- **`stale`**: artículos `pending`/`deferred` con más de 7 días no se
  clasifican (`npm run script:mark-stale`, aplicar con `STALE_APPLY=1`).
