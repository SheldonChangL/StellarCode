// DNS-rebinding guard for the local HTTP servers.
//
// The UI binds to 127.0.0.1 and has no authentication, so binding alone is not enough:
// a web page on attacker.example can re-point its own name at 127.0.0.1 and read the
// API with the browser's same-origin blessing. Such a request still carries
// `Host: attacker.example:<port>`, and a cross-site fetch carries a foreign `Origin`, so
// only loopback names on the server's own port are accepted.

const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '[::1]'])

// `host` header value -> { name, port } with a lower-case name, or null when malformed.
function parseHost(value) {
  if (typeof value !== 'string' || !value) return null
  const match = value.trim().toLowerCase().match(/^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::(\d{1,5}))?$/)
  if (!match) return null
  return { name: match[1], port: match[2] == null ? null : Number(match[2]) }
}

// Names the server answers to: loopback, plus the bind address when it is a specific
// (non-wildcard) host, plus any `allowedHosts` the caller configured.
function allowedNames(bindHost, extra = []) {
  const names = new Set(LOOPBACK_NAMES)
  const bind = String(bindHost ?? '').toLowerCase()
  if (bind && !['0.0.0.0', '::', '[::]'].includes(bind)) names.add(bind.includes(':') && !bind.startsWith('[') ? `[${bind}]` : bind)
  for (const name of extra) names.add(String(name).toLowerCase())
  return names
}

function hostMatches(parsed, names, port) {
  if (!parsed || !names.has(parsed.name)) return false
  // Browsers omit the port only for the scheme default.
  return (parsed.port ?? 80) === port
}

// Returns null when the request may proceed, otherwise the reason it is refused.
export function rejectForeignRequest(req, { port, bindHost, allowedHosts = [] } = {}) {
  const names = allowedNames(bindHost, allowedHosts)
  if (!hostMatches(parseHost(req.headers.host), names, port)) return 'FORBIDDEN_HOST'
  const origin = req.headers.origin
  if (origin != null) {
    let parsed = null
    try {
      const url = new URL(origin)
      if (url.protocol === 'http:') parsed = parseHost(url.host)
    } catch {}
    if (!hostMatches(parsed, names, port)) return 'FORBIDDEN_ORIGIN'
  }
  return null
}
