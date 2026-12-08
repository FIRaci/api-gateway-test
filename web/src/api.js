// Vite BASE_URL is "/" locally and "/gateway/" behind the LB path prefix.
const BASE = `${import.meta.env.BASE_URL}api`.replace(/\/{2,}/g, '/')
const TOKEN_KEY = 'customer_manager_token'

export function getToken() {
  return sessionStorage.getItem(TOKEN_KEY)
}

export function setToken(token) {
  if (token) sessionStorage.setItem(TOKEN_KEY, token)
  else sessionStorage.removeItem(TOKEN_KEY)
}

export function clearToken() {
  sessionStorage.removeItem(TOKEN_KEY)
}

async function request(path, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  }
  const token = getToken()
  if (token) headers.Authorization = `Bearer ${token}`

  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers,
  })

  if (res.status === 401 && path !== '/login') {
    clearToken()
    const err = new Error('Authentication required')
    err.status = 401
    throw err
  }

  if (res.status === 204) return null
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err = new Error(data.error || res.statusText || 'Request failed')
    err.status = res.status
    throw err
  }
  return data
}

export const login = (username, password) =>
  request('/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  })

export const me = () => request('/me')

export const listCustomers = () => request('/customers')
export const getCustomer = (id) => request(`/customers/${encodeURIComponent(id)}`)
export const createCustomer = (body) =>
  request('/customers', { method: 'POST', body: JSON.stringify(body) })
export const updateCustomer = (id, body) =>
  request(`/customers/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })
export const setCustomerEnabled = (id, enabled) =>
  request(`/customers/${encodeURIComponent(id)}/enabled`, {
    method: 'PATCH',
    body: JSON.stringify({ enabled }),
  })
// Docs per route: GET is public (shareable link), PUT/DELETE need the admin token.
export const getDocs = (id, routeId) =>
  request(`/docs/${encodeURIComponent(id)}/${encodeURIComponent(routeId)}`)
export const saveDocs = (id, routeId, docs) =>
  request(`/customers/${encodeURIComponent(id)}/routes/${encodeURIComponent(routeId)}/docs`, {
    method: 'PUT',
    body: JSON.stringify(docs),
  })
export const deleteDocs = (id, routeId) =>
  request(`/customers/${encodeURIComponent(id)}/routes/${encodeURIComponent(routeId)}/docs`, {
    method: 'DELETE',
  })
export const deleteCustomer = (id) =>
  request(`/customers/${encodeURIComponent(id)}`, { method: 'DELETE' })
