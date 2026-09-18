import { useCallback, useEffect, useState } from 'react'
import {
  clearToken,
  createCustomer,
  deleteCustomer,
  getToken,
  listCustomers,
  login,
  me,
  setCustomerEnabled,
  setToken,
  updateCustomer,
} from './api'
import CustomerForm, { customerToForm, emptyCustomer } from './CustomerForm'
import Login from './Login'
import './App.css'

export default function App() {
  const [user, setUser] = useState(null)
  const [authChecking, setAuthChecking] = useState(Boolean(getToken()))
  const [customers, setCustomers] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState(null)
  const [mode, setMode] = useState('list') // list | create | edit
  const [editing, setEditing] = useState(null)
  const [formBusy, setFormBusy] = useState(false)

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
    setMode('list')
  }

  function handleLogout() {
    clearToken()
    setUser(null)
    setCustomers([])
    setMode('list')
    setEditing(null)
    setError('')
  }

  async function handleCreate(payload) {
    setFormBusy(true)
    setError('')
    try {
      await createCustomer(payload)
      setMode('list')
      setEditing(null)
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
      setMode('list')
      setEditing(null)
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
    <div className="app">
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
                setEditing(null)
                setMode('create')
                setError('')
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
            onCancel={() => setMode('list')}
            onSubmit={handleCreate}
          />
        </section>
      )}

      {mode === 'edit' && editing && (
        <section className="panel">
          <h2>Edit customer: {editing._id}</h2>
          <CustomerForm
            initial={customerToForm(editing)}
            isNew={false}
            busy={formBusy}
            onCancel={() => {
              setMode('list')
              setEditing(null)
            }}
            onSubmit={handleUpdate}
          />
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
                        <td className="mono">{upstream}</td>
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
                              setEditing(c)
                              setMode('edit')
                              setError('')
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
