import { useState } from 'react'

const emptyRoute = () => ({
  id: '',
  path: '',
  enabled: true,
  methods: '',
  upstreamAuthHeader: { name: '', value: '' },
})

function slugifyPath(path) {
  const slug = String(path || '')
    .trim()
    .replace(/^\/+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'route'
}

function assignUniqueRouteIds(routes) {
  const used = new Set()
  return routes.map((route) => {
    let id = String(route.id || '').trim()
    if (!id) {
      const base = slugifyPath(route.path)
      id = base
      let n = 2
      while (used.has(id)) id = `${base}-${n++}`
    } else if (used.has(id)) {
      const base = id
      let n = 2
      while (used.has(id)) id = `${base}-${n++}`
    }
    used.add(id)
    return { ...route, id }
  })
}

export function emptyCustomer() {
  return {
    _id: '',
    enabled: true,
    upstream: { protocol: 'https', host: '', port: 443, path: '' },
    auth: { apiKey: '' },
    routes: [emptyRoute()],
    rateLimit: { minute: '', policy: 'local' },
  }
}

export function customerToForm(customer) {
  return {
    _id: customer._id || '',
    enabled: customer.enabled !== false,
    upstream: {
      protocol: customer.upstream?.protocol || 'https',
      host: customer.upstream?.host || '',
      port: customer.upstream?.port ?? 443,
      path: customer.upstream?.path || '',
    },
    auth: { apiKey: customer.auth?.apiKey || '' },
    routes: (customer.routes?.length ? customer.routes : [emptyRoute()]).map((r) => ({
      id: r.id || '',
      path: r.path || '',
      enabled: r.enabled !== false,
      methods: (r.methods || []).join(', '),
      upstreamAuthHeader: {
        name: r.upstreamAuthHeader?.name || '',
        value: r.upstreamAuthHeader?.value || '',
      },
    })),
    rateLimit: {
      minute: customer.rateLimit?.minute ?? '',
      policy: customer.rateLimit?.policy || 'local',
    },
  }
}

export function formToPayload(form) {
  const payload = {
    _id: form._id.trim(),
    enabled: form.enabled,
    upstream: {
      protocol: form.upstream.protocol,
      host: form.upstream.host.trim(),
      port: Number(form.upstream.port) || 443,
      ...(form.upstream.path.trim() ? { path: form.upstream.path.trim() } : {}),
    },
    auth: { apiKey: form.auth.apiKey },
    routes: assignUniqueRouteIds(form.routes).map((r) => {
      const route = {
        id: r.id,
        path: r.path.trim(),
        enabled: r.enabled !== false,
        stripPath: false,
        preserveHost: false,
      }
      const methods = String(r.methods || '')
        .split(',')
        .map((m) => m.trim().toUpperCase())
        .filter(Boolean)
      if (methods.length) {
        route.methods = methods
      }
      if (r.upstreamAuthHeader.name && r.upstreamAuthHeader.value) {
        route.upstreamAuthHeader = {
          name: r.upstreamAuthHeader.name.trim(),
          value: r.upstreamAuthHeader.value,
        }
      }
      return route
    }),
  }
  if (form.rateLimit.minute !== '' && form.rateLimit.minute != null) {
    payload.rateLimit = {
      minute: Number(form.rateLimit.minute),
      policy: form.rateLimit.policy || 'local',
    }
  }
  return payload
}

export default function CustomerForm({
  initial,
  isNew,
  onSubmit,
  onCancel,
  busy,
}) {
  const [form, setForm] = useState(initial)

  function update(path, value) {
    setForm((prev) => {
      const next = structuredClone(prev)
      const keys = path.split('.')
      let cur = next
      for (let i = 0; i < keys.length - 1; i++) cur = cur[keys[i]]
      cur[keys[keys.length - 1]] = value
      return next
    })
  }

  function updateRoute(index, field, value) {
    setForm((prev) => {
      const next = structuredClone(prev)
      const keys = field.split('.')
      let cur = next.routes[index]
      for (let i = 0; i < keys.length - 1; i++) cur = cur[keys[i]]
      cur[keys[keys.length - 1]] = value
      return next
    })
  }

  function addRoute() {
    setForm((prev) => ({ ...prev, routes: [...prev.routes, emptyRoute()] }))
  }

  function toggleRouteEnabled(index) {
    setForm((prev) => {
      const next = structuredClone(prev)
      next.routes[index].enabled = next.routes[index].enabled === false
      return next
    })
  }

  function removeRoute(index) {
    setForm((prev) => ({
      ...prev,
      routes: prev.routes.length <= 1 ? prev.routes : prev.routes.filter((_, i) => i !== index),
    }))
  }

  function handleSubmit(e) {
    e.preventDefault()
    onSubmit(formToPayload(form))
  }

  return (
    <form className="customer-form" onSubmit={handleSubmit}>
      <div className="form-grid">
        <label>
          Customer ID (slug)
          <input
            value={form._id}
            onChange={(e) => update('_id', e.target.value)}
            disabled={!isNew || busy}
            required
            pattern="[A-Za-z0-9][A-Za-z0-9_-]*"
            placeholder="uhd"
          />
        </label>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={form.enabled}
            onChange={(e) => update('enabled', e.target.checked)}
            disabled={busy}
          />
          Enabled
        </label>
        <label>
          Upstream protocol
          <select
            value={form.upstream.protocol}
            onChange={(e) => update('upstream.protocol', e.target.value)}
            disabled={busy}
          >
            <option value="https">https</option>
            <option value="http">http</option>
          </select>
        </label>
        <label>
          Upstream host
          <input
            value={form.upstream.host}
            onChange={(e) => update('upstream.host', e.target.value)}
            required
            disabled={busy}
            placeholder="e.uhd.edu.vn"
          />
        </label>
        <label>
          Upstream port
          <input
            type="number"
            value={form.upstream.port}
            onChange={(e) => update('upstream.port', e.target.value)}
            disabled={busy}
          />
        </label>
        <label>
          Upstream base path (optional)
          <input
            value={form.upstream.path}
            onChange={(e) => update('upstream.path', e.target.value)}
            disabled={busy}
            placeholder="/api/app/v2"
            title="Prepended to every route's path below when forwarding to upstream, e.g. route &quot;/foo&quot; -> upstream &quot;/api/app/v2/foo&quot;. Leave empty when the upstream has no shared path prefix."
          />
        </label>
        <label>
          Client API key (key-auth)
          <input
            value={form.auth.apiKey}
            onChange={(e) => update('auth.apiKey', e.target.value)}
            required
            disabled={busy}
            placeholder="uhd-key-changeme"
          />
        </label>
        <label>
          Rate limit / minute (optional)
          <input
            type="number"
            value={form.rateLimit.minute}
            onChange={(e) => update('rateLimit.minute', e.target.value)}
            disabled={busy}
            placeholder="60"
            min="1"
          />
        </label>
        <label>
          Rate limit policy
          <select
            value={form.rateLimit.policy}
            onChange={(e) => update('rateLimit.policy', e.target.value)}
            disabled={busy || form.rateLimit.minute === ''}
          >
            <option value="local">local</option>
            <option value="redis">redis</option>
          </select>
        </label>
      </div>

      <div className="routes-block">
        <div className="routes-header">
          <h3>Routes</h3>
          <button type="button" className="btn secondary" onClick={addRoute} disabled={busy}>
            Add route
          </button>
        </div>
        <div className="table-wrap">
          <table className="routes-table">
            <thead>
              <tr>
                <th>Path</th>
                <th>Methods</th>
                <th>Upstream auth header name</th>
                <th>Upstream auth header value</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {form.routes.map((route, i) => {
                const enabled = route.enabled !== false
                return (
                  <tr key={i} className={enabled ? '' : 'disabled-row'}>
                    <td>
                      <input
                        value={route.path}
                        onChange={(e) => updateRoute(i, 'path', e.target.value)}
                        required
                        disabled={busy}
                        placeholder="/ds-search"
                      />
                    </td>
                    <td>
                      <input
                        value={route.methods}
                        onChange={(e) => updateRoute(i, 'methods', e.target.value)}
                        disabled={busy}
                        placeholder="GET, POST"
                        title="Comma-separated HTTP methods. Leave empty to match any method. Required whenever two routes on this customer share the same path — Kong has no other way to tell them apart."
                      />
                    </td>
                    <td>
                      <input
                        value={route.upstreamAuthHeader.name}
                        onChange={(e) =>
                          updateRoute(i, 'upstreamAuthHeader.name', e.target.value)
                        }
                        disabled={busy}
                        placeholder="Authorization"
                      />
                    </td>
                    <td>
                      <input
                        value={route.upstreamAuthHeader.value}
                        onChange={(e) =>
                          updateRoute(i, 'upstreamAuthHeader.value', e.target.value)
                        }
                        disabled={busy}
                        placeholder="Bearer …"
                      />
                    </td>
                    <td className="actions">
                      <button
                        type="button"
                        className="btn secondary small"
                        disabled={busy}
                        onClick={() => toggleRouteEnabled(i)}
                      >
                        {enabled ? 'Disable' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        className="btn danger small"
                        onClick={() => removeRoute(i)}
                        disabled={busy || form.routes.length <= 1}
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
      </div>

      <div className="form-actions">
        <button type="button" className="btn secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? 'Saving…' : isNew ? 'Create customer' : 'Save changes'}
        </button>
      </div>
    </form>
  )
}
