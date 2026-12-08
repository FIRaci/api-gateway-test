// Validation for the API documentation JSON imported for ONE route (API).
// Shape (see web/public/docs-sample.json):
// {
//   name, method, path, description,
//   baseUrl,                                   // gateway URL used in curl/URL box
//   auth: { in: 'header'|'query', name, description, example },
//   requiresAuth (default true),
//   headers: [{ name, value, description, required }],
//   query:   [{ name, value, description, required }],
//   body:    { contentType, description, fields: [{ name, type, required, description }], example },
//   examples: [{ name, request: { query, body }, response: { status, headers, body } }]
// }

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

function checkParamList(list, label, errors) {
  if (list === undefined) return
  if (!Array.isArray(list)) {
    errors.push(`${label} must be an array`)
    return
  }
  list.forEach((p, i) => {
    if (!isObj(p) || !p.name) errors.push(`${label}[${i}].name is required`)
  })
}

export function validateRouteDocs(doc) {
  const errors = []
  if (!isObj(doc)) return ['Docs must be a JSON object (one API)']
  if (!doc.name || typeof doc.name !== 'string') errors.push('name is required')
  if (!METHODS.includes(String(doc.method || '').toUpperCase())) {
    errors.push(`method must be one of ${METHODS.join(', ')}`)
  }
  if (!doc.path || !String(doc.path).startsWith('/')) errors.push('path must start with /')
  if (doc.baseUrl !== undefined && typeof doc.baseUrl !== 'string') errors.push('baseUrl must be a string')
  if (doc.auth !== undefined && !isObj(doc.auth)) errors.push('auth must be an object')
  if (doc.auth?.in && !['header', 'query'].includes(doc.auth.in)) {
    errors.push('auth.in must be "header" or "query"')
  }
  checkParamList(doc.headers, 'headers', errors)
  checkParamList(doc.query, 'query', errors)
  if (doc.body !== undefined && !isObj(doc.body)) errors.push('body must be an object')
  checkParamList(doc.body?.fields, 'body.fields', errors)
  if (doc.examples !== undefined) {
    if (!Array.isArray(doc.examples)) errors.push('examples must be an array')
    else {
      doc.examples.forEach((ex, j) => {
        if (!isObj(ex)) return errors.push(`examples[${j}] must be an object`)
        const status = ex.response?.status
        if (status !== undefined && !(Number.isInteger(status) && status >= 100 && status <= 599)) {
          errors.push(`examples[${j}].response.status must be an HTTP status code`)
        }
      })
    }
  }
  return errors
}
