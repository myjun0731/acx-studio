---
name: security-review
description: Security review checklist and patterns for adding authentication, handling user input, managing secrets, creating API endpoints, or implementing payment and sensitive features.
metadata:
  hosts: [claude]
  origin: ECC
---

# Security Review Skill

This skill ensures all code follows security best practices and identifies potential vulnerabilities.

## When to Activate

- Implementing authentication or authorization
- Handling user input or file uploads
- Creating new API endpoints
- Working with secrets or credentials
- Implementing payment features
- Storing or transmitting sensitive data
- Integrating third-party APIs

## Security Checklist

### 1. Secrets Management

#### FAIL: NEVER Do This
```typescript
const apiKey = "sk-proj-xxxxx"  // Hardcoded secret
const dbPassword = "password123" // In source code
```

#### PASS: ALWAYS Do This
```typescript
const apiKey = process.env.OPENAI_API_KEY
const dbUrl = process.env.DATABASE_URL

// Verify secrets exist
if (!apiKey) {
  throw new Error('OPENAI_API_KEY not configured')
}
```

Environment variables are the minimum bar (never in source). In cloud production, prefer a secrets manager
with rotation and audit, injecting values at runtime -- env vars can leak through process listings, logs
and crash dumps. See `cloud-infrastructure-security.md` §2.

#### Verification Steps
- [ ] No hardcoded API keys, tokens, or passwords
- [ ] All secrets in environment variables or a secrets manager (secrets manager preferred in production)
- [ ] `.env.local` in .gitignore
- [ ] No secrets in git history
- [ ] Production secrets in hosting platform (Vercel, Railway)

### 2. Input Validation

Schema validation and file upload validation code: [references/input-validation.md](references/input-validation.md).

#### Verification Steps
- [ ] All user inputs validated with schemas
- [ ] File uploads restricted (size, extension, server-side content/magic-byte check -- never `file.type` alone)
- [ ] Uploads renamed by the server and stored outside the webroot (or on separate storage)
- [ ] No direct use of user input in queries
- [ ] Whitelist validation (not blacklist)
- [ ] Error messages don't leak sensitive info

### 3. SQL Injection Prevention

FAIL/PASS code for parameterized queries: [references/injection.md](references/injection.md).

#### Verification Steps
- [ ] All database queries use parameterized queries
- [ ] No string concatenation in SQL
- [ ] ORM/query builder used correctly
- [ ] Supabase queries use the query builder's filter methods (parameterized), never string-built filters

### 3a. Code & Command Injection

`eval`, `new Function`, string-form `setTimeout`/`setInterval`, and `vm` (which is not a sandbox) run strings as code. With user input that is remote code execution. `child_process.exec` passes its command to a shell, so interpolated input can run arbitrary commands.

FAIL/PASS code for parsing data and passing arguments as an array: [references/injection.md](references/injection.md).

#### Verification Steps
- [ ] No `eval`, `new Function`, string `setTimeout`/`setInterval`, or `vm` on user-influenced data
- [ ] No `exec`/`execSync` or `shell: true` with interpolated input; use `execFile`/`spawn` with an argument array
- [ ] Arguments validated so they cannot start with `-` (option injection)

### 3b. Server-Side Request Forgery (SSRF)

Any server-side fetch of a user-supplied URL (webhooks, link previews, image import, "proxy" endpoints) can reach internal services and cloud metadata (`169.254.169.254`). Deny-lists are easy to bypass; prefer an allowlist and build the request from fixed parts.

FAIL/PASS code for host allowlisting, fixed scheme, and no redirects: [references/injection.md](references/injection.md).

#### Verification Steps
- [ ] Every server-side fetch of user-influenced URLs checks an allowlist of hosts and schemes
- [ ] Redirects disabled or re-validated on every hop
- [ ] Private, loopback, link-local and metadata addresses unreachable (app check plus network egress rules)
- [ ] Fetched content not reflected to the client as `text/html`

### 4. Authentication & Authorization

JWT handling, signing and verification, authorization checks, and Supabase Row Level Security code: [references/auth.md](references/auth.md).

#### Verification Steps
- [ ] Tokens stored in httpOnly cookies (not localStorage)
- [ ] JWT secret is random and at least 256 bits; verification pins `algorithms`, checks `iss`/`aud`, and enforces expiry (`maxAge`, or `exp` required)
- [ ] Authorization checks before sensitive operations (deny when the user or role is missing)
- [ ] Row Level Security enabled in Supabase
- [ ] Role-based access control implemented
- [ ] Session management secure

### 5. XSS Prevention

HTML sanitizing, server-rendered output encoding, and Content Security Policy code: [references/xss-csrf.md](references/xss-csrf.md).

#### Verification Steps
- [ ] User-provided HTML sanitized
- [ ] Server-rendered output encoded for its context; untrusted text served as `text/plain` or JSON, not `text/html`
- [ ] CSP headers configured
- [ ] No unvalidated dynamic content rendering
- [ ] React's built-in XSS protection used

### 6. CSRF Protection

CSRF token and SameSite cookie code: [references/xss-csrf.md](references/xss-csrf.md).

#### Verification Steps
- [ ] CSRF tokens on state-changing operations
- [ ] SameSite=Lax or Strict on session cookies, as defense in depth alongside tokens (not instead of them)
- [ ] No state changes on GET
- [ ] Double-submit cookie pattern (if used) is the signed variant, bound to the session -- not the naive one

### 7. Rate Limiting

API and expensive-operation rate limiting code: [references/rate-limiting-and-data-exposure.md](references/rate-limiting-and-data-exposure.md).

#### Verification Steps
- [ ] Rate limiting on all API endpoints
- [ ] Stricter limits on expensive operations
- [ ] IP-based rate limiting
- [ ] User-based rate limiting (authenticated)

### 8. Sensitive Data Exposure

Logging and error message code: [references/rate-limiting-and-data-exposure.md](references/rate-limiting-and-data-exposure.md).

#### Verification Steps
- [ ] No passwords, tokens, or secrets in logs
- [ ] Error messages generic for users
- [ ] Detailed errors only in server logs
- [ ] No stack traces exposed to users

### 9. Blockchain Security (Solana)

Wallet and transaction verification code: [references/solana.md](references/solana.md).

#### Verification Steps
- [ ] Wallet signatures verified
- [ ] Transaction details validated
- [ ] Balance checks before transactions
- [ ] No blind transaction signing

### 10. Dependency Security

#### Regular Updates
```bash
# Check for vulnerabilities
npm audit

# Fix automatically fixable issues
npm audit fix

# Update dependencies
npm update

# Check for outdated packages
npm outdated
```

#### Lock Files
```bash
# ALWAYS commit lock files
git add package-lock.json

# Use in CI/CD for reproducible builds
npm ci  # Instead of npm install
```

#### Verification Steps
- [ ] Dependencies up to date
- [ ] No known vulnerabilities (npm audit clean)
- [ ] Lock files committed
- [ ] Dependabot enabled on GitHub
- [ ] Regular security updates

## Security Testing

Example tests for authentication, authorization, input validation, and rate limiting: [references/security-tests.md](references/security-tests.md).

## Pre-Deployment Security Checklist

Before ANY production deployment:

- [ ] **Secrets**: No hardcoded secrets; env vars at minimum, secrets manager preferred in production
- [ ] **Input Validation**: All user inputs validated
- [ ] **SQL Injection**: All queries parameterized
- [ ] **Code/Command Injection**: No `eval`/`new Function`/`vm` on user data; no shell `exec` with interpolated input
- [ ] **SSRF**: Outbound fetches of user-supplied URLs allowlisted, redirects disabled, internal/metadata IPs blocked
- [ ] **XSS**: User content sanitized; server output context-encoded, untrusted text not served as `text/html`
- [ ] **CSRF**: Protection enabled
- [ ] **Authentication**: Proper token handling; strong random JWT secret, algorithm pinned
- [ ] **Authorization**: Role checks in place
- [ ] **Rate Limiting**: Enabled on all endpoints
- [ ] **HTTPS**: Enforced in production
- [ ] **Security Headers**: CSP, X-Frame-Options configured
- [ ] **Error Handling**: No sensitive data in errors
- [ ] **Logging**: No sensitive data logged
- [ ] **Dependencies**: Up to date, no vulnerabilities
- [ ] **Row Level Security**: Enabled in Supabase
- [ ] **CORS**: Properly configured
- [ ] **File Uploads**: Validated (size, extension, magic bytes), renamed, stored outside webroot
- [ ] **Wallet Signatures**: Verified (if blockchain)

## References

Code examples for each checklist section. Read the file for the area you are reviewing or implementing.

- [references/input-validation.md](references/input-validation.md) — schema validation, file upload validation (section 2).
- [references/injection.md](references/injection.md) — SQL injection, code/command injection, SSRF (sections 3, 3a, 3b).
- [references/auth.md](references/auth.md) — JWT handling, signing/verification, authorization checks, Supabase RLS (section 4).
- [references/xss-csrf.md](references/xss-csrf.md) — HTML sanitizing, server-rendered output, CSP, CSRF tokens, SameSite cookies (sections 5, 6).
- [references/rate-limiting-and-data-exposure.md](references/rate-limiting-and-data-exposure.md) — rate limiting, logging, error messages (sections 7, 8).
- [references/solana.md](references/solana.md) — wallet and transaction verification (section 9).
- [references/security-tests.md](references/security-tests.md) — automated security test examples.

## Resources

- [OWASP Top 10](https://owasp.org/www-project-top-ten/)
- [Next.js Security](https://nextjs.org/docs/security)
- [Supabase Security](https://supabase.com/docs/guides/auth)
- [Web Security Academy](https://portswigger.net/web-security)

---

**Remember**: Security is not optional. One vulnerability can compromise the entire platform. When in doubt, err on the side of caution.
