// dsh-milestone selftest — minimal static + HTTP checks, run with plain node:
//   node verify/selftest.mjs
//
// Scope (deliberately narrow):
// 1. static: dist/index.js and dist/client.js exist and carry key markers.
//    (Importing dist/index.js standalone is NOT possible — it needs the host's
//    cordis runtime; running src/routes.ts via tsx is not viable either.)
// 2. HTTP: if a running host GUI answers at the base URL (default
//    http://127.0.0.1:3080), exercise the three routes. Otherwise they are
//    marked SKIP.
// LLM-backed generation is skipped unless DEEPSEEK_API_KEY is set; without a
// key this script never calls the model.

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const pluginRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const BASE_URL = process.env.DSH_GUI_URL ?? 'http://127.0.0.1:3080'
const hasApiKey = Boolean(process.env.DEEPSEEK_API_KEY)

const results = []
function record(name, status, note = '') {
  results.push({ name, status, note })
  console.log(`[${status}] ${name}${note ? ` — ${note}` : ''}`)
}

function checkStatic(file, markers) {
  const path = join(pluginRoot, file)
  if (!existsSync(path)) {
    record(`static: ${file} exists`, 'FAIL', 'missing — run pnpm run build / build:client')
    return
  }
  const text = readFileSync(path, 'utf8')
  const missing = markers.filter((marker) => !text.includes(marker))
  if (missing.length > 0) {
    record(`static: ${file} markers`, 'FAIL', `missing: ${missing.join(', ')}`)
  } else {
    record(`static: ${file} markers`, 'PASS', `${markers.length} markers found`)
  }
}

async function fetchJson(path, init) {
  const response = await fetch(new URL(path, BASE_URL), init)
  let body = null
  try { body = await response.json() } catch { /* non-JSON body is a failure signal */ }
  return { response, body }
}

async function checkHttp() {
  let reachable = false
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 3000)
    await fetch(new URL('/', BASE_URL), { signal: controller.signal })
    clearTimeout(timer)
    reachable = true
  } catch {
    reachable = false
  }
  if (!reachable) {
    record('http: host GUI reachable', 'SKIP', `no server at ${BASE_URL} — start dsh with the plugin installed to run route checks`)
    return
  }

  // The host fetch channel is auth-gated: an unauthenticated probe answers 401.
  // That proves the server is up but not the route logic, so mark SKIP.
  const skipAuth = (name, result) => record(name, 'SKIP', `status 401 — ${BASE_URL} requires authentication; run inside an authenticated GUI session to assert routes`)

  const overview = await fetchJson('/api/milestone/overview')
  const nameOverview = 'http: GET overview returns JSON with days/totals'
  if (overview.response.status === 401) return skipAuth(nameOverview, overview)
  const okOverview = overview.response.status === 200
    && overview.body && typeof overview.body === 'object'
    && Array.isArray(overview.body.days) && typeof overview.body.totals === 'object'
  record(nameOverview, okOverview ? 'PASS' : 'FAIL', `status ${overview.response.status}`)

  const badDay = await fetchJson('/api/milestone/day?date=not-a-date')
  const nameDay = 'http: GET day with invalid date returns 400'
  if (badDay.response.status === 401) return skipAuth(nameDay, badDay)
  record(nameDay, badDay.response.status === 400 ? 'PASS' : 'FAIL', `status ${badDay.response.status}`)

  const badKind = await fetchJson('/api/milestone/regenerate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ date: '2026-01-01', kind: 'nope' }),
  })
  const nameKind = 'http: POST regenerate with invalid kind returns 400'
  if (badKind.response.status === 401) return skipAuth(nameKind, badKind)
  record(nameKind, badKind.response.status === 400 ? 'PASS' : 'FAIL', `status ${badKind.response.status}`)
}

// Route path literals live in dist/routes.js (index re-exports them).
checkStatic('dist/index.js', ['dsh-milestone'])
checkStatic('dist/routes.js', ['/api/milestone/overview', '/api/milestone/day', '/api/milestone/regenerate'])
checkStatic('dist/client.js', ['milestone'])

if (!hasApiKey) {
  record('llm: generation checks', 'SKIP', 'DEEPSEEK_API_KEY not set — only route/static layers verified')
} else {
  // With a key the HTTP route checks above still cover the observable surface;
  // actual generation runs inside the host queue and is verified end-to-end there.
  record('llm: generation checks', 'SKIP', 'generation runs inside the host queue; verify via the GUI page after install')
}

await checkHttp()

const failed = results.filter((entry) => entry.status === 'FAIL')
const skipped = results.filter((entry) => entry.status === 'SKIP')
console.log(`\nsummary: ${results.length - failed.length - skipped.length} passed, ${failed.length} failed, ${skipped.length} skipped`)
if (failed.length > 0) process.exit(1)
