---
name: laravel-security
description: Laravel security best practices — authentication, authorization, Eloquent safety, CSRF, XSS prevention, API security, and secure deployment configurations. Use when reviewing Laravel auth, Eloquent safety, CSRF, XSS, API security, or deployment configuration.
metadata:
  hosts: [claude]
  origin: ECC
---

# Laravel Security Best Practices

Comprehensive security guidelines for Laravel applications to protect against common vulnerabilities.

## When to Activate

- Setting up Laravel authentication and authorization (Sanctum, Passport, Jetstream, Breeze)
- Implementing user roles, permissions, and policies
- Configuring production security settings and environment variables
- Reviewing Laravel applications for security vulnerabilities
- Deploying Laravel applications to production
- Writing secure Eloquent queries and migrations

## Production Configuration

### Essential Production Settings

```php
// config/app.php
'env' => env('APP_ENV', 'production'),
'debug' => (bool) env('APP_DEBUG', false), // CRITICAL: Never true in production
'key' => env('APP_KEY'), // Must be set: php artisan key:generate

// config/session.php
'secure' => env('SESSION_SECURE_COOKIE', true),
'http_only' => true,
'same_site' => 'lax',

// Verify APP_KEY is set at boot
// bootstrap/app.php or a service provider
if (empty(config('app.key'))) {
    throw new RuntimeException('APP_KEY is not set. Run: php artisan key:generate');
}
```

### Environment File Security

```bash
# NEVER commit .env to version control
# .gitignore already includes .env by default

# Use .env.example with placeholders instead
DB_PASSWORD=
APP_KEY=
SANCTUM_TOKEN_PREFIX=
```

```php
// Validate required variables at boot
// In AppServiceProvider::boot()
$requiredKeys = ['app.key', 'database.connections.mysql.database', 'database.connections.mysql.username'];
foreach ($requiredKeys as $key) {
    if (empty(config($key))) {
        throw new RuntimeException("Missing required config key: {$key}");
    }
}
```

### HTTPS Enforcement

```php
// AppServiceProvider::boot() or middleware
if (app()->environment('production')) {
    URL::forceScheme('https');
    request()->server->set('HTTPS', 'on');
}

// bootstrap/app.php — trusted proxies (load balancers), inside ->withMiddleware()
// Use specific IP ranges — * trusts all, allowing X-Forwarded-* spoofing
// AWS: '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'
$middleware->trustProxies(at: ['10.0.0.0/8', '172.16.0.0/12']);

// Force HTTPS in production via middleware
// app/Http/Middleware/ForceHttps.php
public function handle($request, Closure $next)
{
    if (!$request->secure() && app()->environment('production')) {
        return redirect()->secure($request->getRequestUri());
    }
    return $next($request);
}
```

## Authentication

Moved to [references/auth.md](references/auth.md).

## Authorization

Moved to [references/auth.md](references/auth.md).

## Eloquent Security

Moved to [references/eloquent-and-validation.md](references/eloquent-and-validation.md).

## CSRF Protection

### Default Protection

```php
// Laravel CSRF is enabled by default for the `web` middleware group
// (ValidateCsrfToken on Laravel 11/12; PreventRequestForgery on Laravel 13+, configured in bootstrap/app.php)

// All POST/PUT/PATCH/DELETE forms must include @csrf
```

```blade
<form method="POST" action="/posts">
    @csrf
    <input type="text" name="title">
    <button type="submit">Create</button>
</form>
```

### Excluding Routes (Carefully)

```php
// bootstrap/app.php, inside ->withMiddleware()
// Only exclude routes that have external CSRF protection (webhooks, etc.)
// Laravel 13+: $middleware->preventRequestForgery(except: [...]); validateCsrfTokens() still works there but is deprecated
$middleware->validateCsrfTokens(except: [
    'stripe/*', // Stripe webhooks use their own signature verification
    // Avoid blanket 'api/*' — stateful Sanctum routes need CSRF.
    // Exclude only specific stateless webhook/endpoint routes.
]);
```

### CSRF with JavaScript

```html
<meta name="csrf-token" content="{{ csrf_token() }}">

<script>
// Axios example (Laravel ships with Axios)
axios.defaults.headers.common['X-CSRF-TOKEN'] = document.querySelector(
    'meta[name="csrf-token"]'
).getAttribute('content');

// Fetch example
fetch('/posts', {
    method: 'POST',
    headers: {
        'X-CSRF-TOKEN': document.querySelector('meta[name="csrf-token"]').getAttribute('content'),
        'Content-Type': 'application/json',
    },
    body: JSON.stringify(data),
});
</script>
```

## XSS Prevention

Moved to [references/xss.md](references/xss.md).

## Input Validation

Moved to [references/eloquent-and-validation.md](references/eloquent-and-validation.md).

## API Security

Moved to [references/api-and-uploads.md](references/api-and-uploads.md).

## File Upload Security

Moved to [references/api-and-uploads.md](references/api-and-uploads.md).

## Dependencies and Secrets

### Composer Security

```bash
# Always audit dependencies in CI
composer audit

# Pin major versions in composer.json
"laravel/framework": "^11.0",
"spatie/laravel-permission": "^6.0"

# Check for abandoned packages (use =fail in CI)
composer audit --abandoned=report

# Keep lock file in version control (it pins exact versions)
# Run `composer update` deliberately, never in CI/CD
```

### Secret Management

```bash
# .env file (NEVER commit)
# .gitignore includes .env by default

APP_KEY=base64:abc123...
DB_PASSWORD=secure_password
STRIPE_KEY=sk_live_...
SANCTUM_TOKEN_PREFIX=myapp_

# For production: use a secret manager and inject the values as environment variables of the real
# application process (PHP-FPM pool, Octane/RoadRunner worker, container env) at deploy time.
# Do not run `php artisan serve` in production — it is the built-in development server.
```

```php
// Validate secrets at boot (AppServiceProvider::boot)
$secrets = ['services.stripe.key', 'services.stripe.webhook_secret'];
foreach ($secrets as $key) {
    if (empty(config($key))) {
        Log::critical("Missing secret: {$key}");
    }
}
```

## Queue Security

Moved to [references/queues-and-logging.md](references/queues-and-logging.md).

## Logging Security Events

Moved to [references/queues-and-logging.md](references/queues-and-logging.md).

## Quick Security Checklist

| Check | Description |
|-------|-------------|
| `APP_DEBUG=false` | Never run with debug enabled in production |
| `APP_KEY` set | Always run `php artisan key:generate` |
| HTTPS enforced | Force HTTPS in production via middleware or proxy |
| `$fillable` whitelisted | Never use `$guarded = []` |
| CSRF active | `@csrf` on all state-changing forms |
| Sanctum/Passport configured | API authentication with token abilities/scopes |
| Rate limiting applied | Throttle API and auth endpoints |
| Input validation | FormRequest with specific rules, never `$request->all()` |
| File upload restrictions | Validate MIME types, size, dimensions |
| `composer audit` in CI | Check dependencies for known vulnerabilities |
| `password_hash` / `password_verify` | Use Laravel's built-in hashing (bcrypt/Argon2) |
| Session regeneration on login | Call `$request->session()->regenerate()` |
| Security headers middleware | CSP, X-Frame-Options, X-Content-Type-Options |
| Logged security events | Audit log for auth failures, role changes, suspicious activity |
| `.env` not committed | Verify `.gitignore` includes `.env` |

## Related Skills

- `laravel-patterns` — Laravel architecture, routing, Eloquent, and API patterns
- (if the build plugin is installed) `build:backend-patterns` — General backend API and database patterns
- `laravel-tdd` — Laravel testing with PHPUnit and Pest

## References

- [references/auth.md](references/auth.md) — read when implementing login, Sanctum/session auth, policies, gates, or role checks
- [references/eloquent-and-validation.md](references/eloquent-and-validation.md) — read when guarding mass assignment, raw queries, or Form Request validation
- [references/xss.md](references/xss.md) — read when escaping Blade output or rendering user HTML
- [references/api-and-uploads.md](references/api-and-uploads.md) — read when securing API tokens, rate limits, CORS, or file uploads
- [references/queues-and-logging.md](references/queues-and-logging.md) — read when handling sensitive data in queued jobs or logging security events
