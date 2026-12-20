# XSS and CSRF Code

#### Sanitize HTML
```typescript
import DOMPurify from 'isomorphic-dompurify'

// ALWAYS sanitize user-provided HTML
function renderUserContent(html: string) {
  const clean = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ['b', 'i', 'em', 'strong', 'p'],
    ALLOWED_ATTR: []
  })
  return <div dangerouslySetInnerHTML={{ __html: clean }} />
}
```

#### Server-Rendered Output (Express and other non-React responses)

Encode untrusted data for the context it lands in. Express `res.send(string)` defaults to `text/html`, so
reflected input becomes markup on your origin.

```typescript
import escapeHtml from 'escape-html'

// FAIL: WRONG: reflected as HTML
res.send(`<p>Hello ${req.query.name}</p>`)

// PASS: CORRECT: HTML-encode for HTML context, or don't serve it as HTML at all
res.send(`<p>Hello ${escapeHtml(String(req.query.name ?? ''))}</p>`)
res.type('text/plain').send(untrustedText)
res.json(data) // application/json
```

#### Content Security Policy

Start strict and loosen only with a documented removal plan. Do not default to
`'unsafe-inline'` or `'unsafe-eval'`; they neutralize much of CSP's protection
and should be treated as temporary compatibility debt.

```typescript
// next.config.js
const securityHeaders = [
  {
    key: 'Content-Security-Policy',
    value: `
      default-src 'self';
      base-uri 'self';
      object-src 'none';
      frame-ancestors 'none';
      script-src 'self';
      style-src 'self';
      img-src 'self' data: https:;
      font-src 'self';
      connect-src 'self' https://api.example.com;
    `.replace(/\s{2,}/g, ' ').trim()
  }
]
```

#### CSRF Tokens
```typescript
import { csrf } from '@/lib/csrf'

export async function POST(request: Request) {
  const token = request.headers.get('X-CSRF-Token')

  if (!csrf.verify(token)) {
    return NextResponse.json(
      { error: 'Invalid CSRF token' },
      { status: 403 }
    )
  }

  // Process request
}
```

#### SameSite Cookies
SameSite is defense in depth, not a replacement for CSRF tokens. `Strict` also drops the cookie on
top-level navigation from other sites (e.g. links into your app); `Lax` is the usual choice for session
cookies, but still sends them on cross-site top-level navigations (a link or redirect using GET), so GET must
never change state.

```typescript
res.setHeader('Set-Cookie',
  `session=${sessionId}; HttpOnly; Secure; SameSite=Strict`)
```
