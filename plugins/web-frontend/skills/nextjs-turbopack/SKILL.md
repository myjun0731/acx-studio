---
name: nextjs-turbopack
description: Next.js 16+ and Turbopack guidance — incremental bundling, file-system caching, faster dev startup and HMR, Turbopack vs webpack tradeoffs, and the middleware.ts to proxy.ts rename. Use when developing or debugging Next.js 16+ apps, slow dev startup or hot reload, or choosing a bundler.
metadata:
  hosts: [claude, codex]
  origin: ECC
---

# Next.js and Turbopack

Next.js 16+ uses Turbopack by default for both `next dev` and `next build`: an incremental bundler written in Rust that significantly speeds up dev startup, hot updates and production builds.

## When to Use

- **Turbopack (default)**: Use for day-to-day development and production builds. Faster cold start, HMR and builds, especially in large apps.
- **Webpack (opt-out)**: Use only if you hit a Turbopack bug or rely on a custom webpack setup. Opt out per command with `next dev --webpack` / `next build --webpack`.
- **Production**: From Next.js 16, `next build` also runs on Turbopack unless you pass `--webpack`.

Use when: developing or debugging Next.js 16+ apps, diagnosing slow dev startup or HMR, or optimizing production bundles.

## How It Works

- **Turbopack**: Incremental bundler for Next.js dev. Uses file-system caching so restarts are much faster (e.g. 5–14x on large projects).
- **Default in dev and build**: From Next.js 16, `next dev` and `next build` run with Turbopack unless `--webpack` is passed.
- **File-system caching**: Restarts reuse previous work; cache is typically under `.next`; no extra config needed for basic use.
- **Bundle Analyzer (Next.js 16.1+)**: Experimental Bundle Analyzer to inspect output and find heavy dependencies; enable via config or experimental flag (see Next.js docs for your version).

## Examples

### Commands

```bash
next dev
next build
next start
```

### Usage

Run `next dev` for local development with Turbopack. Use the Bundle Analyzer (see Next.js docs) to optimize code-splitting and trim large dependencies. Prefer App Router and server components where possible.

## Middleware File Naming

Next.js 16 introduced `proxy.ts` as the middleware filename, replacing the older `middleware.ts` convention:

- **Next.js 16+**: use `proxy.ts` at the project root (runs on the Node.js runtime; export a `proxy` function)
- **Pre-Next.js 16**: use `middleware.ts` at the project root
- **`middleware.ts` in Next.js 16**: still works, but is deprecated and kept only for Edge runtime use cases

The filename change is tied to the **Next.js version**, not to which bundler (Turbopack or webpack) is in use. Always check the official docs for the version you are reviewing.

**Do not flag `proxy.ts` as a misnamed or missing middleware file in Next.js 16 projects.** The file is correct and intentional. Do not suggest renaming it to `middleware.ts`: that moves the code onto a deprecated, Edge-only convention. In a Next.js 16 project, flag an existing `middleware.ts` as deprecated (migrate to `proxy.ts` unless it needs the Edge runtime).

Reference: [Next.js proxy docs](https://nextjs.org/docs/app/getting-started/proxy)

## Best Practices

- Stay on a recent Next.js 16.x for stable Turbopack and caching behavior.
- If dev is slow, ensure you're on Turbopack (default) and that the cache isn't being cleared unnecessarily.
- For production bundle size issues, use the official Next.js bundle analysis tooling for your version.
