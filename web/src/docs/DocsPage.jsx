import { useCallback, useEffect, useRef, useState } from 'react'
import { deleteDocs, getDocs, saveDocs } from '../api'
import EndpointView from './EndpointView'
import './docs.css'

const SAMPLE_URL = `${import.meta.env.BASE_URL}docs-sample.json`

// Public, shareable API documentation page for ONE route (Postman-docs style).
// Anyone with the link can read; importing/removing needs an admin session (canEdit).
export default function DocsPage({ id, routeId, canEdit, onBack }) {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const fileRef = useRef(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setData(await getDocs(id, routeId))
      setError('')
    } catch (err) {
      setData(null)
      setError(err.status === 404 ? '' : err.message)
    } finally {
      setLoading(false)
    }
  }, [id, routeId])

  useEffect(() => {
    load()
  }, [load])

  async function handleFile(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setBusy(true)
    setNotice('')
    setError('')
    try {
      let parsed
      try {
        parsed = JSON.parse(await file.text())
      } catch {
        throw new Error('File is not valid JSON')
      }
      await saveDocs(id, routeId, parsed)
      setNotice(`Imported documentation from ${file.name}`)
      await load()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleRemove() {
    if (!window.confirm('Remove the documentation of this API?')) return
    setBusy(true)
    try {
      await deleteDocs(id, routeId)
      setNotice('Documentation removed')
      await load()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function copyLink() {
    await navigator.clipboard?.writeText(window.location.href)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const doc = data?.docs

  return (
    <div className="docs-page">
      <header className="docs-top">
        <div>
          <p className="eyebrow">
            API Documentation · {id} / {routeId}
          </p>
          <h1>{doc?.name || 'Documentation'}</h1>
          {doc?.description && <p className="subtitle">{doc.description}</p>}
        </div>
        <div className="header-actions">
          <button className="btn secondary" onClick={onBack}>
            Back
          </button>
          {doc && (
            <button className="btn secondary" onClick={copyLink}>
              {copied ? 'Link copied' : 'Copy link'}
            </button>
          )}
          <a className="btn secondary" href={SAMPLE_URL} download="docs-sample.json">
            Sample JSON
          </a>
          {canEdit && (
            <>
              <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={handleFile} />
              <button className="btn primary" disabled={busy} onClick={() => fileRef.current?.click()}>
                {doc ? 'Re-import JSON' : 'Import JSON'}
              </button>
            </>
          )}
          {canEdit && doc && (
            <button className="btn danger" disabled={busy} onClick={handleRemove}>
              Remove
            </button>
          )}
        </div>
      </header>

      {error && <div className="banner error">{error}</div>}
      {notice && <div className="banner ok">{notice}</div>}

      {loading ? (
        <p className="muted">Loading documentation…</p>
      ) : !doc ? (
        <div className="panel docs-empty">
          <p>
            <strong>
              No documentation yet for “{id} / {routeId}”.
            </strong>
          </p>
          <p className="muted">
            {canEdit
              ? 'Import a JSON file (download the sample to see the format).'
              : 'Ask an admin to import the API documentation.'}
          </p>
        </div>
      ) : (
        <div className="docs-single">
          <EndpointView doc={doc} />
        </div>
      )}
    </div>
  )
}
