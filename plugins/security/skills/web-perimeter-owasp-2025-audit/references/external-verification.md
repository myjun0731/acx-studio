# Optional External Verification Commands

By default, perform all checks locally using the `curl` workflows above so private or staging hostnames never leave the local environment. If the user explicitly authorizes third-party scanning for a public domain, pin the exact CLI version and note that its dependencies float (`@stealthmark/cli@0.1.6` depends on `@stealthmark/core ^0.1.5`), so pinning the CLI alone does not fix what runs. Install it in a private `mktemp -d` directory (removed afterwards) with a lockfile and install scripts disabled, pin the dependency too, review the installed code before running it, and treat the result as third-party output:

```bash
# Opt-in only (requires user approval for external package execution / domain disclosure):
SM_DIR="$(mktemp -d)" && trap 'cd / && rm -rf -- "${SM_DIR:?}"' EXIT && cd "$SM_DIR" && npm init -y >/dev/null
npm i --ignore-scripts --save-exact @stealthmark/cli@0.1.6 @stealthmark/core@0.1.6
npm ls --all          # review the resolved tree (and node_modules/@stealthmark) before running
./node_modules/.bin/stealthmark audit https://example.com
cd / && rm -rf -- "${SM_DIR:?}" && trap - EXIT   # private per-run directory, removed after the audit
```
