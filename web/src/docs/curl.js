// Helpers to turn a single-route docs JSON into URL / curl snippets.

const PLACEHOLDER_HOST = 'https://YOUR_GATEWAY_HOST'

export const pretty = (v) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2))

// Query used for display: example override first, else the endpoint defaults.
export function effectiveQuery(doc, example) {
  if (example?.request?.query) return Object.entries(example.request.query)
  return (doc.query || [])
    .filter((q) => q.value !== undefined && q.value !== '')
    .map((q) => [q.name, q.value])
}

export function buildUrl(doc, example) {
  const base = String(doc.baseUrl || PLACEHOLDER_HOST).replace(/\/+$/, '')
  const params = new URLSearchParams()
  effectiveQuery(doc, example).forEach(([k, v]) => params.append(k, String(v)))
  if (doc.auth?.in === 'query' && doc.requiresAuth !== false) {
    params.append(doc.auth.name || 'apikey', doc.auth.example || 'YOUR_API_KEY')
  }
  const qs = params.toString()
  return `${base}${doc.path}${qs ? `?${qs}` : ''}`
}

export function buildCurl(doc, example) {
  const method = String(doc.method).toUpperCase()
  const lines = [`curl --location '${buildUrl(doc, example)}'`]
  if (method !== 'GET') lines.push(`--request ${method}`)

  if (doc.auth && doc.requiresAuth !== false && doc.auth.in !== 'query') {
    lines.push(`--header '${doc.auth.name || 'apikey'}: ${doc.auth.example || 'YOUR_API_KEY'}'`)
  }
  const body = example?.request?.body ?? doc.body?.example
  const headers = [...(doc.headers || [])]
  if (body !== undefined && !headers.some((h) => h.name.toLowerCase() === 'content-type')) {
    headers.push({ name: 'Content-Type', value: doc.body?.contentType || 'application/json' })
  }
  headers.forEach((h) => lines.push(`--header '${h.name}: ${h.value ?? ''}'`))
  if (body !== undefined) lines.push(`--data '${pretty(body).replace(/'/g, "'\\''")}'`)
  return lines.join(' \\\n  ')
}
