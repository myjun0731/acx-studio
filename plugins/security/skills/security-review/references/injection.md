# Injection and SSRF Code

#### FAIL: NEVER Concatenate SQL
```typescript
// DANGEROUS - SQL Injection vulnerability
const query = `SELECT * FROM users WHERE email = '${userEmail}'`
await db.query(query)
```

#### PASS: ALWAYS Use Parameterized Queries
```typescript
// Safe - parameterized query
const { data } = await supabase
  .from('users')
  .select('*')
  .eq('email', userEmail)

// Or with raw SQL -- the value goes in the params array, never in the
// string. Use your driver's placeholder syntax (Postgres numbers its
// placeholders, MySQL uses "?").
await db.query(
  'SELECT * FROM users WHERE email = ?',
  [userEmail]
)
```

<!-- Do not write a literal dollar-sign-N placeholder anywhere in this file.
     Invoking this skill with arguments substitutes it away, and the example
     above then renders as concatenated SQL -- the exact anti-pattern this
     section warns against. Use "?" and name the Postgres form in prose. -->

#### FAIL: NEVER Execute User Input
```typescript
const result = eval(req.body.expr)                 // RCE
const fn = new Function('x', req.body.code)        // RCE
exec(`convert ${req.query.file} out.png`)          // shell command injection
```

#### PASS: Parse Data, Pass Arguments as an Array
```typescript
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

// No shell: the file name is a single argv entry, validated against an allowlist pattern
if (!/^[\w.-]+\.png$/.test(fileName) || fileName.startsWith('-')) {
  throw new Error('Invalid file name')
}
await run('convert', [fileName, 'out.png'])
// ImageMagick picks the decoder from the file's content, not its name: also force the input
// format ('png:' + fileName) and restrict coders in policy.xml (MVG, MSL, URL, EPHEMERAL).

// For "calculator" style input, use a parser that accepts only the grammar you
// need (numbers and + - * /), never eval or vm.
```

#### FAIL: Fetch Whatever the Client Sends
```typescript
const upstream = await fetch(req.query.url as string)  // internal hosts, metadata, redirects
res.send(await upstream.text())  // reflects attacker HTML from your origin (text/html)
```

#### PASS: Allowlist Host, Fixed Scheme, No Redirects
```typescript
const ALLOWED_HOSTS = new Set(['api.partner.example', 'images.cdn.example'])

export async function fetchExternal(rawUrl: string) {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new Error('Invalid URL')
  }
  if (url.protocol !== 'https:' || !ALLOWED_HOSTS.has(url.hostname)) {
    throw new Error('Destination not allowed')
  }
  // Rebuild from validated parts (drops userinfo and custom ports) and
  // do not follow redirects to unvalidated destinations.
  return fetch(`https://${url.hostname}${url.pathname}${url.search}`, {
    redirect: 'manual',
  })
}
```

If an allowlist is impossible: resolve DNS, reject private, loopback, link-local and metadata ranges (normalize IPv4-mapped IPv6 first), then connect to the validated IP so a second lookup cannot rebind. On AWS, require IMDSv2.
