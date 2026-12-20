# ACX Studio

- Edit source plugins under plugins/. Regenerate Codex manifests and copies with node scripts/gen_codex.cjs.
- Run node scripts/sync_runner.cjs --check and node scripts/gen_codex.cjs --check. Keep host metadata synchronized using python scripts/hosts.py.
- Use the runner state commands for SDLC writes. Preserve approval, export, budget and command guard checks.
- Keep secrets and internal project data out of the repository. Use temporary fixtures for tests.
- Build and test the Studio package in apps/studio. Check both hosts before release.
