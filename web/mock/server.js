import crypto from 'crypto'
import express from 'express'

const PORT = Number(process.env.MOCK_PORT || 4000)
const app = express()
app.use(express.json())

// In-memory mock store
const users = [
  {
    id: 'u-1',
    username: 'demo',
    password: '123456',
    email: 'demo@hust.edu.vn',
    fullName: 'Nguyen Van Demo',
    role: 'buyer',
  },
]

const products = [
  {
    id: 'sp-001',
    sku: 'LAP-DELL-5530',
    name: 'Laptop Dell Latitude 5530',
    category: 'electronics',
    brand: 'Dell',
    price: 22500000,
    stock: 15,
    warehouseId: 'WH-HN-01',
  },
  {
    id: 'sp-002',
    sku: 'MON-LG-27UP850',
    name: 'Man hinh LG 27 inch 4K',
    category: 'electronics',
    brand: 'LG',
    price: 9800000,
    stock: 8,
    warehouseId: 'WH-HN-01',
  },
  {
    id: 'sp-003',
    sku: 'KEY-KEYCHRON-K2',
    name: 'Ban phim co Keychron K2 Pro',
    category: 'accessories',
    brand: 'Keychron',
    price: 2450000,
    stock: 40,
    warehouseId: 'WH-HCM-01',
  },
  {
    id: 'sp-004',
    sku: 'MOU-LOGI-MX3S',
    name: 'Chuot Logitech MX Master 3S',
    category: 'accessories',
    brand: 'Logitech',
    price: 2390000,
    stock: 0,
    warehouseId: 'WH-HN-01',
  },
  {
    id: 'sp-005',
    sku: 'CHAIR-ERGO-M1',
    name: 'Ghe cong thai hoc Ergo M1',
    category: 'furniture',
    brand: 'ErgoLife',
    price: 4500000,
    stock: 12,
    warehouseId: 'WH-DN-01',
  },
]

const importLogs = []
const orders = [
  {
    id: 'ORD-1001',
    customerId: 'u-1',
    items: [{ productId: 'sp-003', name: 'Ban phim co Keychron K2 Pro', quantity: 2, unitPrice: 2450000 }],
    subtotal: 4900000,
    discount: 0,
    total: 4900000,
    paymentMethod: 'bank_transfer',
    shippingAddress: 'So 1 Dai Co Viet, Ha Noi',
    status: 'completed',
    createdAt: '2026-12-01T08:30:00.000Z',
  },
]

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'mock-shop-upstream', port: PORT })
})

// 1. Auth: Register & Login
app.post('/api/auth/register', (req, res) => {
  const { username, password, email, fullName } = req.body || {}
  if (!username || !password || !email) {
    return res.status(400).json({ error: 'username, password, email are required' })
  }
  if (users.some((u) => u.username === username || u.email === email)) {
    return res.status(409).json({ error: 'Username or email already exists' })
  }
  const user = {
    id: `u-${users.length + 1}`,
    username,
    password,
    email,
    fullName: fullName || username,
    role: 'buyer',
  }
  users.push(user)
  const accessToken = crypto.randomBytes(24).toString('hex')
  res.status(201).json({
    message: 'Registered successfully',
    accessToken,
    user: { id: user.id, username: user.username, email: user.email, fullName: user.fullName },
  })
})

app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {}
  if (!username || !password) {
    return res.status(400).json({ error: 'username and password are required' })
  }
  const user = users.find((u) => u.username === username && u.password === password)
  if (!user) {
    return res.status(401).json({ error: 'Invalid credentials' })
  }
  res.json({
    accessToken: crypto.randomBytes(24).toString('hex'),
    refreshToken: crypto.randomBytes(24).toString('hex'),
    expiresIn: 3600,
    user: { id: user.id, username: user.username, email: user.email, fullName: user.fullName },
  })
})

// 2. Products: List (multi-param filter/sort/pagination), Get detail, Import stock
app.get('/api/products', (req, res) => {
  const {
    page = '1',
    pageSize = '10',
    category,
    brand,
    warehouseId,
    inStock,
    minPrice,
    maxPrice,
    keyword,
    sortBy = 'id',
    sortOrder = 'asc',
  } = req.query

  let result = [...products]
  if (category) result = result.filter((p) => p.category.toLowerCase() === String(category).toLowerCase())
  if (brand) result = result.filter((p) => p.brand.toLowerCase() === String(brand).toLowerCase())
  if (warehouseId) result = result.filter((p) => p.warehouseId === String(warehouseId))
  if (inStock === 'true') result = result.filter((p) => p.stock > 0)
  if (inStock === 'false') result = result.filter((p) => p.stock === 0)
  if (minPrice !== undefined) result = result.filter((p) => p.price >= Number(minPrice))
  if (maxPrice !== undefined) result = result.filter((p) => p.price <= Number(maxPrice))
  if (keyword) {
    const kw = String(keyword).toLowerCase()
    result = result.filter((p) => p.name.toLowerCase().includes(kw) || p.sku.toLowerCase().includes(kw))
  }

  const dir = String(sortOrder).toLowerCase() === 'desc' ? -1 : 1
  result.sort((a, b) => {
    const va = a[sortBy] ?? a.id
    const vb = b[sortBy] ?? b.id
    return va > vb ? dir : va < vb ? -dir : 0
  })

  const p = Math.max(1, Number(page) || 1)
  const ps = Math.max(1, Math.min(100, Number(pageSize) || 10))
  const start = (p - 1) * ps

  res.json({
    page: p,
    pageSize: ps,
    total: result.length,
    totalPages: Math.ceil(result.length / ps),
    items: result.slice(start, start + ps),
  })
})

app.get('/api/products/:id', (req, res) => {
  const product = products.find((p) => p.id === req.params.id || p.sku === req.params.id)
  if (!product) return res.status(404).json({ error: 'Product not found' })

  const currency = String(req.query.currency || 'VND').toUpperCase()
  const includeHistory = req.query.includeHistory === 'true'
  const price = currency === 'USD' ? Number((product.price / 25000).toFixed(2)) : product.price

  res.json({
    ...product,
    currency,
    price,
    ...(includeHistory
      ? { importHistory: importLogs.filter((l) => l.items.some((i) => i.productId === product.id)) }
      : {}),
  })
})

app.post('/api/products/import', (req, res) => {
  const { batchCode, supplier, warehouseId = 'WH-HN-01', items, note } = req.body || {}
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'items must be a non-empty array' })
  }

  const processed = []
  for (const item of items) {
    const qty = Number(item.quantity)
    if (!item.sku || !Number.isInteger(qty) || qty <= 0) {
      return res.status(400).json({ error: 'Each item requires sku and positive integer quantity' })
    }
    let existing = products.find((p) => p.sku === item.sku)
    if (existing) {
      existing.stock += qty
    } else {
      existing = {
        id: `sp-${String(products.length + 1).padStart(3, '0')}`,
        sku: item.sku,
        name: item.name || item.sku,
        category: item.category || 'general',
        brand: item.brand || 'OEM',
        price: Number(item.price) || 100000,
        stock: qty,
        warehouseId,
      }
      products.push(existing)
    }
    processed.push({ productId: existing.id, sku: existing.sku, added: qty, newStock: existing.stock })
  }

  const log = {
    importId: `IMP-${Date.now()}`,
    batchCode: batchCode || `BATCH-${importLogs.length + 1}`,
    supplier: supplier || 'Default Supplier',
    warehouseId,
    note: note || '',
    items: processed,
    createdAt: new Date().toISOString(),
  }
  importLogs.push(log)
  res.status(201).json(log)
})

// 3. Orders: Create (buy), List (multi-param), Update status
app.post('/api/orders', (req, res) => {
  const { customerId = 'u-1', items, paymentMethod = 'cod', shippingAddress, couponCode } = req.body || {}
  if (!Array.isArray(items) || items.length === 0 || !shippingAddress) {
    return res.status(400).json({ error: 'items (non-empty) and shippingAddress are required' })
  }

  let subtotal = 0
  const orderItems = []
  for (const item of items) {
    const product = products.find((p) => p.id === item.productId || p.sku === item.productId)
    const qty = Number(item.quantity)
    if (!product) return res.status(404).json({ error: `Product '${item.productId}' not found` })
    if (!Number.isInteger(qty) || qty <= 0) return res.status(400).json({ error: 'Invalid quantity' })
    if (product.stock < qty) {
      return res.status(409).json({ error: `Insufficient stock for ${product.sku} (left: ${product.stock})` })
    }
    subtotal += product.price * qty
    orderItems.push({ productId: product.id, sku: product.sku, name: product.name, quantity: qty, unitPrice: product.price })
  }

  // Deduct stock after all checks pass
  for (const oi of orderItems) {
    const product = products.find((p) => p.id === oi.productId)
    product.stock -= oi.quantity
  }

  const discount = couponCode === 'GIAM10' ? Math.round(subtotal * 0.1) : 0
  const order = {
    id: `ORD-${1000 + orders.length + 1}`,
    customerId,
    items: orderItems,
    subtotal,
    discount,
    total: subtotal - discount,
    paymentMethod,
    shippingAddress,
    status: 'pending',
    createdAt: new Date().toISOString(),
  }
  orders.push(order)
  res.status(201).json(order)
})

app.get('/api/orders', (req, res) => {
  const { page = '1', pageSize = '10', status, customerId, paymentMethod, minTotal, maxTotal, fromDate, toDate } =
    req.query

  let result = [...orders]
  if (status) result = result.filter((o) => o.status === String(status))
  if (customerId) result = result.filter((o) => o.customerId === String(customerId))
  if (paymentMethod) result = result.filter((o) => o.paymentMethod === String(paymentMethod))
  if (minTotal !== undefined) result = result.filter((o) => o.total >= Number(minTotal))
  if (maxTotal !== undefined) result = result.filter((o) => o.total <= Number(maxTotal))
  if (fromDate) result = result.filter((o) => o.createdAt >= String(fromDate))
  if (toDate) result = result.filter((o) => o.createdAt <= String(toDate))

  const p = Math.max(1, Number(page) || 1)
  const ps = Math.max(1, Math.min(100, Number(pageSize) || 10))
  const start = (p - 1) * ps

  res.json({
    page: p,
    pageSize: ps,
    total: result.length,
    items: result.slice(start, start + ps),
  })
})

app.patch('/api/orders/:id/status', (req, res) => {
  const allowed = ['pending', 'confirmed', 'shipping', 'completed', 'cancelled']
  const { status } = req.body || {}
  if (!allowed.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${allowed.join(', ')}` })
  }
  const order = orders.find((o) => o.id === req.params.id)
  if (!order) return res.status(404).json({ error: 'Order not found' })
  order.status = status
  res.json(order)
})

app.listen(PORT, () => {
  console.log(`Mock Shop Upstream listening on http://localhost:${PORT}`)
})
