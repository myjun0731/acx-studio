'use strict'
// The runner records the host of the session that runs each command (CLAUDECODE=1 from Claude Code, CODEX_* from Codex).
// These tests may themselves run inside either host: start every runner they spawn without those markers, so a test
// sets the host it means (--host, or the variable in its own env).
for (const k of Object.keys(process.env)) if (k === 'CLAUDECODE' || /^CODEX_/.test(k)) delete process.env[k]
