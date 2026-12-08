import cors from 'cors'
import crypto from 'crypto'
import dotenv from 'dotenv'
import express from 'express'
import fs from 'fs'
import { MongoClient } from 'mongodb'
import path from 'path'
import { fileURLToPath } from 'url'
import { validateRouteDocs } from './docs.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// Prefer already-set process.env (Docker/K8s). Fill gaps from local .env files.
dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true })
dotenv.config({ path: path.resolve(__dirname, '../.env'), quiet: true })

const MONGO_URI = process.env.MONGO_URI
const MONGO_DB = process.env.MONGO_DB || 'gateway-routing'
const MONGO_COLLECTION = process.env.MONGO_COLLECTION || 'customers'
const PORT = Number(process.env.PORT || 3001)
const AUTH_USERNAME = process.env.AUTH_USERNAME
const AUTH_PASSWORD = process.env.AUTH_PASSWORD
const AUTH_SECRET = process.env.AUTH_SECRET || 'dev-insecure-secret'
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000 // 12 hours
// LB path prefix, e.g. /gateway for https://e.hust.edu.vn/gateway
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.VITE_PUBLIC_URL || '')
  .trim()
  .replace(/\/$/, '')

if (!MONGO_URI) {
  console.error('MONGO_URI is required (env var, or .env next to the app)')
  process.exit(1)
}
if (!AUTH_USERNAME || !AUTH_PASSWORD) {
  console.error('AUTH_USERNAME and AUTH_PASSWORD are required')
  process.exit(1)
}

const app = express()

// When behind a path prefix LB (/gateway → container), strip it so /api and
// /assets routes work unchanged. Browser still requests /gateway/assets/...
if (PUBLIC_URL) {
  app.use((req, _res, next) => {
    if (req.url === PUBLIC_URL || req.url.startsWith(`${PUBLIC_URL}/`)) {
      req.url = req.url.slice(PUBLIC_URL.length) || '/'
    }
    next()
  })
}

app.use(cors())
app.use(express.json({ limit: '5mb' }))

const client = new MongoClient(MONGO_URI)
let collection

function timingSafeEqualString(a, b) {
  const bufA = Buffer.from(String(a))
  const bufB = Buffer.from(String(b))
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA)
    return false
  }
  return crypto.timingSafeEqual(bufA, bufB)
}

function signToken(username, expiresAt) {
  const payload = `${username}:${expiresAt}`
  const sig = crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('hex')
  return Buffer.from(`${payload}:${sig}`).toString('base64url')
}

function verifyToken(token) {
  try {
    const raw = Buffer.from(token, 'base64url').toString('utf8')
    const parts = raw.split(':')
    if (parts.length !== 3) return null
    const [username, expiresAtStr, sig] = parts
    const expiresAt = Number(expiresAtStr)
    if (!username || !Number.isFinite(expiresAt) || Date.now() > expiresAt) return null
    const expected = crypto
      .createHmac('sha256', AUTH_SECRET)
      .update(`${username}:${expiresAt}`)
      .digest('hex')
    if (!timingSafeEqualString(sig, expected)) return null
    if (username !== AUTH_USERNAME) return null
    return { username, expiresAt }
  } catch {
    return null
  }
}

function requireAuth(req, res, next) {
  const header = req.headers.authorization || ''
  const match = header.match(/^Bearer\s+(.+)$/i)
  if (!match) {
    return res.status(401).json({ error: 'Authentication required' })
  }
  const session = verifyToken(match[1])
  if (!session) {
    return res.status(401).json({ error: 'Invalid or expired session' })
  }
  req.user = session
  next()
}

function validateCustomer(body, { requireId = true } = {}) {
  const errors = []
  const id = body._id ?? body.id
  if (requireId) {
    if (!id || typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/i.test(id)) {
      errors.push('_id must be a non-empty slug (letters, numbers, _, -)')
    }
  }
  if (!body.upstream?.host) errors.push('upstream.host is required')
  else if (/[/:?#]/.test(String(body.upstream.host))) {
    errors.push('upstream.host must be a bare hostname (no scheme, port or path)')
  }
  if (!body.upstream?.protocol) errors.push('upstream.protocol is required')
  if (!body.auth?.apiKey) errors.push('auth.apiKey is required')
  if (!Array.isArray(body.routes) || body.routes.length === 0) {
    errors.push('routes must be a non-empty array')
  } else {
    body.routes.forEach((route, i) => {
      if (!route.id) errors.push(`routes[${i}].id is required`)
      if (!route.path) errors.push(`routes[${i}].path is required`)
      const port = route.upstream?.port
      if (port !== undefined && port !== null && port !== '') {
        const n = Number(port)
        if (!Number.isInteger(n) || n < 1 || n > 65535) {
          errors.push(`routes[${i}].upstream.port must be an integer between 1 and 65535`)
        }
      }
      const proto = route.upstream?.protocol
      if (proto && proto !== 'http' && proto !== 'https') {
        errors.push(`routes[${i}].upstream.protocol must be http or https`)
      }
      if (/[/:?#]/.test(String(route.upstream?.host || ''))) {
        errors.push(
          `routes[${i}].upstream.host must be a bare hostname (no scheme, port or path)`,
        )
      }
      const rpath = route.upstream?.path
      if (rpath && !String(rpath).startsWith('/')) {
        errors.push(`routes[${i}].upstream.path must start with /`)
      }
    })
  }
  return errors
}

function normalizeCustomer(body, id) {
  const doc = {
    _id: id,
    enabled: body.enabled !== false,
    upstream: {
      protocol: body.upstream.protocol,
      host: body.upstream.host,
      port: Number(body.upstream.port || (body.upstream.protocol === 'http' ? 80 : 443)),
      ...(body.upstream.path ? { path: String(body.upstream.path) } : {}),
    },
    auth: { apiKey: body.auth.apiKey },
    routes: body.routes.map((route) => {
      const normalized = {
        id: route.id,
        path: route.path,
        enabled: route.enabled !== false,
        stripPath: route.stripPath === true,
        preserveHost: false,
      }
      // Route-level upstream override: any of protocol/host/port/path, each
      // falling back to the customer value when absent. path "" is kept on
      // purpose: it means "no base path" rather than "inherit the customer's".
      const routeProtocol = String(route.upstream?.protocol || '').trim()
      const routeHost = String(route.upstream?.host || '').trim()
      const routePort = route.upstream?.port
      const hasPort = routePort !== undefined && routePort !== null && routePort !== ''
      const routePath = route.upstream?.path
      const hasPath = typeof routePath === 'string'
      if (routeProtocol || routeHost || hasPort || hasPath) {
        normalized.upstream = {
          ...(routeProtocol ? { protocol: routeProtocol } : {}),
          ...(routeHost ? { host: routeHost } : {}),
          ...(hasPort ? { port: Number(routePort) } : {}),
          ...(hasPath ? { path: routePath.trim() } : {}),
        }
      }
      if (Array.isArray(route.methods) && route.methods.length) {
        normalized.methods = route.methods.map((m) => String(m).trim().toUpperCase()).filter(Boolean)
      }
      if (route.upstreamAuthHeader?.name && route.upstreamAuthHeader?.value) {
        normalized.upstreamAuthHeader = {
          name: route.upstreamAuthHeader.name,
          value: route.upstreamAuthHeader.value,
        }
      }
      return normalized
    }),
  }
  if (body.rateLimit?.minute) {
    doc.rateLimit = {
      minute: Number(body.rateLimit.minute),
      policy: body.rateLimit.policy || 'local',
    }
  }
  return doc
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, db: MONGO_DB, collection: MONGO_COLLECTION })
})

app.post('/api/login', (req, res) => {
  const username = String(req.body?.username || '')
  const password = String(req.body?.password || '')
  const userOk = timingSafeEqualString(username, AUTH_USERNAME)
  const passOk = timingSafeEqualString(password, AUTH_PASSWORD)
  if (!userOk || !passOk) {
    return res.status(401).json({ error: 'Invalid username or password' })
  }
  const expiresAt = Date.now() + TOKEN_TTL_MS
  const token = signToken(username, expiresAt)
  res.json({ token, username, expiresAt })
})

app.get('/api/me', requireAuth, (req, res) => {
  res.json({ username: req.user.username, expiresAt: req.user.expiresAt })
})

// Docs live on each route (customers[].routes[].docs). Never send them in the
// customer payloads (can be large) — expose a hasDocs flag instead.
function stripRouteDocs(customer) {
  if (!customer) return customer
  return {
    ...customer,
    routes: (customer.routes || []).map(({ docs, ...route }) => ({
      ...route,
      hasDocs: Boolean(docs),
    })),
  }
}

// Public: shareable docs page data for ONE route. Never exposes auth.apiKey.
app.get('/api/docs/:id/:routeId', async (req, res) => {
  try {
    const customer = await collection.findOne({ _id: req.params.id })
    const route = customer?.routes?.find((r) => r.id === req.params.routeId)
    if (!route?.docs) return res.status(404).json({ error: 'No documentation for this API' })
    res.json({
      customerId: customer._id,
      routeId: route.id,
      docs: route.docs,
      updatedAt: route.docsUpdatedAt,
    })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: err.message })
  }
})

app.use('/api/customers', requireAuth)

app.get('/api/customers', async (_req, res) => {
  try {
    const customers = await collection.find({}).sort({ _id: 1 }).toArray()
    res.json(customers.map(stripRouteDocs))
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: err.message })
  }
})

app.get('/api/customers/:id', async (req, res) => {
  try {
    const customer = await collection.findOne({ _id: req.params.id })
    if (!customer) return res.status(404).json({ error: 'Customer not found' })
    res.json(stripRouteDocs(customer))
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: err.message })
  }
})

app.post('/api/customers', async (req, res) => {
  try {
    const errors = validateCustomer(req.body)
    if (errors.length) return res.status(400).json({ error: errors.join('; ') })

    const id = req.body._id || req.body.id
    const existing = await collection.findOne({ _id: id })
    if (existing) return res.status(409).json({ error: `Customer '${id}' already exists` })

    const doc = normalizeCustomer(req.body, id)
    await collection.insertOne(doc)
    res.status(201).json(stripRouteDocs(doc))
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: err.message })
  }
})

app.put('/api/customers/:id', async (req, res) => {
  try {
    const errors = validateCustomer({ ...req.body, _id: req.params.id })
    if (errors.length) return res.status(400).json({ error: errors.join('; ') })

    const existing = await collection.findOne({ _id: req.params.id })
    if (!existing) return res.status(404).json({ error: 'Customer not found' })

    const doc = normalizeCustomer(req.body, req.params.id)
    // The form does not edit docs: carry them over by route id, replaceOne would drop them.
    const oldRoutes = new Map((existing.routes || []).map((r) => [r.id, r]))
    doc.routes.forEach((route) => {
      const old = oldRoutes.get(route.id)
      if (old?.docs) {
        route.docs = old.docs
        route.docsUpdatedAt = old.docsUpdatedAt
      }
    })
    await collection.replaceOne({ _id: doc._id }, doc, { upsert: false })
    res.json(stripRouteDocs(doc))
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: err.message })
  }
})

app.put('/api/customers/:id/routes/:routeId/docs', async (req, res) => {
  try {
    const errors = validateRouteDocs(req.body)
    if (errors.length) return res.status(400).json({ error: errors.join('; ') })
    const docsUpdatedAt = new Date().toISOString()
    const result = await collection.updateOne(
      { _id: req.params.id, 'routes.id': req.params.routeId },
      { $set: { 'routes.$.docs': req.body, 'routes.$.docsUpdatedAt': docsUpdatedAt } },
    )
    if (result.matchedCount === 0) return res.status(404).json({ error: 'Customer or route not found' })
    res.json({ ok: true, docsUpdatedAt })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: err.message })
  }
})

app.delete('/api/customers/:id/routes/:routeId/docs', async (req, res) => {
  try {
    const result = await collection.updateOne(
      { _id: req.params.id, 'routes.id': req.params.routeId },
      { $unset: { 'routes.$.docs': '', 'routes.$.docsUpdatedAt': '' } },
    )
    if (result.matchedCount === 0) return res.status(404).json({ error: 'Customer or route not found' })
    res.status(204).end()
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: err.message })
  }
})


app.patch('/api/customers/:id/enabled', async (req, res) => {
  try {
    const enabled = Boolean(req.body.enabled)
    const result = await collection.findOneAndUpdate(
      { _id: req.params.id },
      { $set: { enabled } },
      { returnDocument: 'after' },
    )
    if (!result) return res.status(404).json({ error: 'Customer not found' })
    res.json(result)
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: err.message })
  }
})

app.delete('/api/customers/:id', async (req, res) => {
  try {
    const result = await collection.deleteOne({ _id: req.params.id })
    if (result.deletedCount === 0) {
      return res.status(404).json({ error: 'Customer not found' })
    }
    res.status(204).end()
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: err.message })
  }
})

async function start() {
  await client.connect()
  collection = client.db(MONGO_DB).collection(MONGO_COLLECTION)
  await client.db(MONGO_DB).command({ ping: 1 })
  console.log(`Connected to MongoDB db=${MONGO_DB} collection=${MONGO_COLLECTION}`)

  // Production image layout: /app/dist + /app/server — serve the Vite build
  const distDir = path.resolve(__dirname, '../dist')
  if (fs.existsSync(path.join(distDir, 'index.html'))) {
    app.use(express.static(distDir))
    app.get(/^(?!\/api).*/, (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'))
    })
    console.log(
      `Serving static UI from ${distDir}` +
        (PUBLIC_URL ? ` (PUBLIC_URL=${PUBLIC_URL})` : ''),
    )
  }

  app.listen(PORT, () => {
    console.log(`Listening on http://localhost:${PORT}${PUBLIC_URL || ''}`)
  })
}

start().catch((err) => {
  console.error('Failed to start API:', err)
  process.exit(1)
})

process.on('SIGINT', async () => {
  await client.close()
  process.exit(0)
})
