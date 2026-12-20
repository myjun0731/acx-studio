---
name: acx-doctor
description: Run the bundled acx runner's doctor check. Use when the user asks to run acx doctor or to check the acx runner.
metadata:
  hosts: [claude, codex]
---

# acx-doctor

The acx runner ships inside this plugin at `runner/acx.cjs` (two directories above this skill's directory).
Run it with Node and report its output verbatim:

```bash
node "<this skill's directory>/../../runner/acx.cjs" doctor
```

Do not install anything and do not change any file.
