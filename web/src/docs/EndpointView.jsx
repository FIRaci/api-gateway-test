import { useState } from 'react'
import { buildCurl, buildUrl, pretty } from './curl'

function ParamTable({ title, rows, showRequired }) {
  if (!rows?.length) return null
  return (
    <section className="doc-section">
      {title && <h3>{title}</h3>}
      <div className="param-list">
        {rows.map((p) => (
          <div className="param-row" key={p.name}>
            <div className="param-name">
              {p.name}
              {p.type && <span className="param-type">{p.type}</span>}
              {showRequired && p.required && <span className="param-required">required</span>}
            </div>
            <div className="param-meta">
              {p.value !== undefined && p.value !== '' && <div className="param-value">{String(p.value)}</div>}
              {p.description && <div className="param-desc">{p.description}</div>}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

function CopyButton({ text }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      className="copy-btn"
      onClick={async () => {
        await navigator.clipboard?.writeText(text)
        setDone(true)
        setTimeout(() => setDone(false), 1200)
      }}
    >
      {done ? 'Copied' : 'Copy'}
    </button>
  )
}

export default function EndpointView({ doc }) {
  const examples = doc.examples || []
  const [exIndex, setExIndex] = useState(0)
  const [tab, setTab] = useState('body')
  const example = examples[exIndex]
  const method = String(doc.method).toUpperCase()
  const query = doc.query || []
  const optional = query.filter((q) => !q.required).map((q) => q.name)
  const required = query.filter((q) => q.required).map((q) => q.name)
  const curl = buildCurl(doc, example)
  const res = example?.response
  const hasBody = res && res.body !== undefined && res.body !== null && res.body !== ''
  const resHeaders = Object.entries(res?.headers || {})
  const usesAuth = doc.auth && doc.requiresAuth !== false

  return (
    <div className="endpoint-view">
      <div className="endpoint-left">
        <h2 className="endpoint-title">
          <span className={`method m-${method}`}>{method}</span> {doc.name}
        </h2>
        <div className="url-box">{buildUrl(doc, example)}</div>
        <p className="endpoint-path">
          {method} <code>{doc.path}</code>
        </p>
        {doc.description && <p className="endpoint-desc">{doc.description}</p>}
        {required.length > 0 && (
          <p className="endpoint-desc">
            Required query: {required.map((n) => <code key={n}>{n}</code>)}
          </p>
        )}
        {optional.length > 0 && (
          <p className="endpoint-desc">
            Optional query: {optional.map((n) => <code key={n}>{n}</code>)}
          </p>
        )}

        <section className="doc-section">
          <h3>
            AUTHORIZATION <span className="muted-inline">{usesAuth ? 'API Key' : 'No Auth'}</span>
          </h3>
          <p className="muted">
            {usesAuth
              ? `${doc.auth.description || 'Send your API key'} (${doc.auth.in === 'query' ? 'query' : 'header'}: ${doc.auth.name || 'apikey'})`
              : 'This endpoint does not require authorization.'}
          </p>
        </section>

        <ParamTable title="PARAMS" rows={query} showRequired />
        <ParamTable title="HEADERS" rows={doc.headers} showRequired />
        {doc.body && (
          <section className="doc-section">
            <h3>
              BODY <span className="muted-inline">{doc.body.contentType || 'application/json'}</span>
            </h3>
            {doc.body.description && <p className="muted">{doc.body.description}</p>}
            <ParamTable title="" rows={doc.body.fields} showRequired />
            {doc.body.example !== undefined && (
              <pre className="code-block light">{pretty(doc.body.example)}</pre>
            )}
          </section>
        )}
      </div>

      <aside className="endpoint-right">
        <div className="right-head">
          <h4>Example Request</h4>
          {examples.length > 0 && (
            <select
              value={exIndex}
              onChange={(e) => {
                setExIndex(Number(e.target.value))
                setTab('body')
              }}
            >
              {examples.map((ex, i) => (
                <option key={i} value={i}>
                  {ex.name || `Example ${i + 1}`}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="code-card">
          <div className="code-card-bar">
            <span className="code-lang">curl</span>
            <CopyButton text={curl} />
          </div>
          <pre className="code-block">{curl}</pre>
        </div>

        <div className="right-head">
          <h4>Example Response</h4>
          {res?.status && (
            <span className={`status s-${String(res.status)[0]}xx`}>{res.status}</span>
          )}
        </div>
        <div className="tabs">
          <button type="button" className={tab === 'body' ? 'on' : ''} onClick={() => setTab('body')}>
            Body
          </button>
          <button type="button" className={tab === 'headers' ? 'on' : ''} onClick={() => setTab('headers')}>
            Headers ({resHeaders.length})
          </button>
        </div>
        <div className="code-card response-card">
          {tab === 'body' ? (
            hasBody ? (
              <pre className="code-block">{pretty(res.body)}</pre>
            ) : (
              <div className="empty-response">
                <strong>No response body</strong>
                <span>This request doesn&apos;t return any response body</span>
              </div>
            )
          ) : resHeaders.length ? (
            <pre className="code-block">{resHeaders.map(([k, v]) => `${k}: ${v}`).join('\n')}</pre>
          ) : (
            <div className="empty-response">
              <strong>No headers</strong>
            </div>
          )}
        </div>
      </aside>
    </div>
  )
}
