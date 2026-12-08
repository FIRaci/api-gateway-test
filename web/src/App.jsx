import { useCallback, useEffect, useState } from 'react'
import {
  clearToken,
  createCustomer,
  deleteCustomer,
  getCustomer,
  getToken,
  listCustomers,
  login,
  me,
  setCustomerEnabled,
  setToken,
  updateCustomer,
} from './api'
import CustomerForm, { customerToForm, emptyCustomer } from './CustomerForm'
import DocsPage from './docs/DocsPage'
import Login from './Login'
import './App.css'

// Vite BASE_URL is "/" locally and "/gateway/" behind the LB path prefix.
const BASE_PATH = import.meta.env.BASE_URL.replace(/\/+$/, '')

function parseRoute(pathname) {
  let p = pathname
  if (BASE_PATH && (p === BASE_PATH || p.startsWith(`${BASE_PATH}/`))) {
    p = p.slice(BASE_PATH.length)
  }
  p = p.replace(/\/+$/, '') || '/'
  if (p === '/new') return { mode: 'create', id: null, routeId: null }
  const d = p.match(/^\/docs\/([^/]+)\/([^/]+)$/)
  if (d) return { mode: 'docs', id: decodeURIComponent(d[1]), routeId: decodeURIComponent(d[2]) }
  const m = p.match(/^\/customer\/([^/]+)$/)
  if (m) return { mode: 'edit', id: decodeURIComponent(m[1]), routeId: null }
  return { mode: 'list', id: null, routeId: null }
}

function routeToPath(mode, id, routeId) {
  if (mode === 'create') return `${BASE_PATH}/new`
  if (mode === 'docs') return `${BASE_PATH}/docs/${encodeURIComponent(id)}/${encodeURIComponent(routeId)}`
  if (mode === 'edit') return `${BASE_PATH}/customer/${encodeURIComponent(id)}`
  return `${BASE_PATH}/`
}

export default function App() {
  const [user, setUser] = useState(null)
  const [authChecking, setAuthChecking] = useState(Boolean(getToken()))
  const [customers, setCustomers] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState(null)
  const [route, setRoute] = useState(() => parseRoute(window.location.pathname))
  const [editing, setEditing] = useState(null)
  const [editLoading, setEditLoading] = useState(false)
  const [formBusy, setFormBusy] = useState(false)
  const mode = route.mode // list | create | edit

  const navigate = useCallback((nextMode, id = null, routeId = null, { replace = false } = {}) => {
    const path = routeToPath(nextMode, id, routeId)
    if (path !== window.location.pathname) {
      window.history[replace ? 'replaceState' : 'pushState'](null, '', path)
    }
    setRoute({ mode: nextMode, id, routeId })
  }, [])

  useEffect(() => {
    const onPop = () => setRoute(parseRoute(window.location.pathname))
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  // Load the customer being edited from the URL (also on page refresh).
  useEffect(() => {
    if (!user || route.mode !== 'edit') return
    let cancelled = false
    setEditLoading(true)
    setError('')
    getCustomer(route.id)
      .then((doc) => {
        if (!cancelled) setEditing(doc)
      })
      .catch((err) => {
        if (cancelled) return
        if (err.status === 401) setUser(null)
        else {
          setEditing(null)
          setError(err.status === 404 ? `Customer "${route.id}" not found` : err.message)
        }
      })
      .finally(() => {
        if (!cancelled) setEditLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [user, route.mode, route.id])

  useEffect(() => {
    let cancelled = false
    async function restore() {
      if (!getToken()) {
        setAuthChecking(false)
        return
      }
      try {
        const session = await me()
        if (!cancelled) setUser(session)
      } catch {
        clearToken()
        if (!cancelled) setUser(null)
      } finally {
        if (!cancelled) setAuthChecking(false)
      }
    }
    restore()
    return () => {
      cancelled = true
    }
  }, [])

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setCustomers(await listCustomers())
    } catch (err) {
      if (err.status === 401) {
        setUser(null)
        return
      }
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (user) refresh()
  }, [user, refresh])

  async function handleLogin(username, password) {
    const result = await login(username, password)
    setToken(result.token)
    setUser({ username: result.username, expiresAt: result.expiresAt })
    setError('')
  }

  function handleLogout() {
    clearToken()
    setUser(null)
    setCustomers([])
    navigate('list', null, null, { replace: true })
    setEditing(null)
    setError('')
  }

  async function handleCreate(payload) {
    setFormBusy(true)
    setError('')
    try {
      await createCustomer(payload)
      navigate('list')
      await refresh()
    } catch (err) {
      if (err.status === 401) setUser(null)
      else setError(err.message)
    } finally {
      setFormBusy(false)
    }
  }

  async function handleUpdate(payload) {
    setFormBusy(true)
    setError('')
    try {
      await updateCustomer(editing._id, payload)
      navigate('list')
      await refresh()
    } catch (err) {
      if (err.status === 401) setUser(null)
      else setError(err.message)
    } finally {
      setFormBusy(false)
    }
  }

  async function handleToggle(customer) {
    setBusyId(customer._id)
    setError('')
    try {
      await setCustomerEnabled(customer._id, customer.enabled === false)
      await refresh()
    } catch (err) {
      if (err.status === 401) setUser(null)
      else setError(err.message)
    } finally {
      setBusyId(null)
    }
  }

  async function handleDelete(customer) {
    if (!window.confirm(`Delete customer "${customer._id}"? This cannot be undone.`)) {
      return
    }
    setBusyId(customer._id)
    setError('')
    try {
      await deleteCustomer(customer._id)
      await refresh()
    } catch (err) {
      if (err.status === 401) setUser(null)
      else setError(err.message)
    } finally {
      setBusyId(null)
    }
  }

  // Public docs page: readable without login; admins (user set) can import.
  if (mode === 'docs') {
    return (
      <DocsPage
        key={`${route.id}/${route.routeId}`}
        id={route.id}
        routeId={route.routeId}
        canEdit={Boolean(user)}
        onBack={() => navigate('edit', route.id)}
      />
    )
  }

  if (authChecking) {
    return (
      <div className="app">
        <p className="muted">Checking session…</p>
      </div>
    )
  }

  if (!user) {
    return <Login onSuccess={handleLogin} />
  }

  return (
    <div className={mode === 'list' ? 'app' : 'app app-wide'}>
      <header className="header">
        <div>
          <p className="eyebrow">Kong API Gateway</p>
          <h1>Customer Manager</h1>
          <p className="subtitle">Signed in as <strong>{user.username}</strong></p>
        </div>
        <div className="header-actions">
          {mode === 'list' && (
            <button
              className="btn primary"
              onClick={() => {
                setError('')
                navigate('create')
              }}
            >
              New customer
            </button>
          )}
          <button className="btn secondary" onClick={handleLogout}>
            Log out
          </button>
        </div>
      </header>

      {error && <div className="banner error">{error}</div>}

      {mode === 'create' && (
        <section className="panel">
          <h2>Create customer</h2>
          <CustomerForm
            initial={emptyCustomer()}
            isNew
            busy={formBusy}
            onCancel={() => navigate('list')}
            onSubmit={handleCreate}
          />
        </section>
      )}

      {mode === 'edit' && (
        <section className="panel">
          <h2>Edit customer: {route.id}</h2>
          {editing && editing._id === route.id ? (
            <CustomerForm
              key={editing._id}
              initial={customerToForm(editing)}
              isNew={false}
              busy={formBusy}
              onCancel={() => navigate('list')}
              onOpenDocs={(routeId) => navigate('docs', editing._id, routeId)}
              onSubmit={handleUpdate}
            />
          ) : editLoading ? (
            <p className="muted">Loading customer…</p>
          ) : (
            <button className="btn secondary" onClick={() => navigate('list')}>
              Back
            </button>
          )}
        </section>
      )}

      {mode === 'list' && (
        <section className="panel">
          {loading && customers.length === 0 ? (
            <p className="muted">Loading customers…</p>
          ) : customers.length === 0 ? (
            <p className="muted">No customers yet. Create one to get started.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Status</th>
                    <th>Upstream</th>
                    <th>Rate limit</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {customers.map((c) => {
                    const enabled = c.enabled !== false
                    const upstream = c.upstream
                      ? `${c.upstream.protocol}://${c.upstream.host}:${c.upstream.port ?? 443}`
                      : '—'
                    const overrides = (c.routes || []).filter(
                      (r) => r.upstream && Object.keys(r.upstream).length > 0,
                    ).length
                    return (
                      <tr key={c._id} className={enabled ? '' : 'disabled-row'}>
                        <td>
                          <code>{c._id}</code>
                        </td>
                        <td>
                          <span className={`badge ${enabled ? 'on' : 'off'}`}>
                            {enabled ? 'enabled' : 'disabled'}
                          </span>
                        </td>
                        <td className="mono">
                          {upstream}
                          {overrides > 0 && (
                            <div className="muted">
                              +{overrides} route{overrides > 1 ? 's' : ''} with own upstream
                            </div>
                          )}
                        </td>
                        <td>
                          {c.rateLimit?.minute != null
                            ? `${c.rateLimit.minute}/min`
                            : '—'}
                        </td>
                        <td className="actions">
                          <button
                            className="btn secondary small"
                            disabled={busyId === c._id}
                            onClick={() => {
                              setError('')
                              navigate('edit', c._id)
                            }}
                          >
                            Edit
                          </button>
                          <button
                            className="btn secondary small"
                            disabled={busyId === c._id}
                            onClick={() => handleToggle(c)}
                          >
                            {enabled ? 'Disable' : 'Enable'}
                          </button>
                          <button
                            className="btn danger small"
                            disabled={busyId === c._id}
                            onClick={() => handleDelete(c)}
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  )
}
