# Authentication and Authorization Code

#### JWT Token Handling
```typescript
// FAIL: WRONG: localStorage (vulnerable to XSS)
localStorage.setItem('token', token)

// PASS: CORRECT: httpOnly cookies
res.setHeader('Set-Cookie',
  `token=${token}; HttpOnly; Secure; SameSite=Strict; Max-Age=3600`)
```

#### JWT Signing and Verification
HMAC secrets must be random and long (at least 256 bits for HS256), never a human-chosen string like
`"dev-secret-123"`. Pin the accepted algorithm so `alg: none` or algorithm confusion cannot be used, and
check issuer, audience and expiry. `jwt.verify` only checks `exp` when the token has one, so a token
signed without `exp` never expires: pass `maxAge`, which bounds the token's age from its `iat` claim and
rejects tokens that have no `iat` (or reject tokens whose `exp` is missing).

```typescript
import jwt from 'jsonwebtoken'
// Generate once: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
const secret = process.env.JWT_SECRET
if (!secret || Buffer.byteLength(secret) < 32) {
  throw new Error('JWT_SECRET missing or too short')
}

const claims = jwt.verify(token, secret, {
  algorithms: ['HS256'],          // never accept 'none' or unexpected algorithms
  issuer: 'https://auth.example.com',
  audience: 'my-api',
  maxAge: '15m',                  // rejects tokens with no iat or an iat older than 15m, so a token without exp still expires
})                                 // throws on bad signature, wrong iss/aud, or expired token
```

#### Authorization Checks
```typescript
export async function deleteUser(userId: string, requesterId: string) {
  // ALWAYS verify authorization first
  const requester = await db.users.findUnique({
    where: { id: requesterId }
  })

  // Unknown requester must be denied, not crash with a TypeError
  if (!requester || requester.role !== 'admin') {
    return NextResponse.json(
      { error: 'Forbidden' },
      { status: 403 }
    )
  }

  // Proceed with deletion
  await db.users.delete({ where: { id: userId } })
}
```

#### Row Level Security (Supabase)
```sql
-- Enable RLS on all tables
ALTER TABLE users ENABLE ROW LEVEL SECURITY;

-- Users can only view their own data
CREATE POLICY "Users view own data"
  ON users FOR SELECT
  USING (auth.uid() = id);

-- Users can only update their own data
CREATE POLICY "Users update own data"
  ON users FOR UPDATE
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- RLS limits rows, not columns: keep privilege columns (role, id) out of user reach
REVOKE UPDATE ON users FROM anon, authenticated;
GRANT UPDATE (name, avatar_url) ON users TO authenticated;  -- only self-editable columns
```

Without the column grant, any signed-in user can run `update({ role: 'admin' })` on their own row and pass
the admin check above. Store roles in a table users cannot write (or in `app_metadata`), never in a
self-updatable row.
