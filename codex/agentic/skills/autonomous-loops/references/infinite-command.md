# Example command: `.claude/commands/infinite.md`

Save this as `.claude/commands/infinite.md`. The command body uses the arguments placeholder on purpose:
Claude Code replaces it with the text typed after `/infinite` when the command runs. It sits in this
reference file, not in the skill body, because the skill loader would substitute it there too.

```markdown
Parse the following arguments from $ARGUMENTS:
1. spec_file — path to the specification markdown
2. output_dir — where iterations are saved
3. count — integer 1-N or "infinite"

PHASE 1: Read and deeply understand the specification.
PHASE 2: List output_dir, find highest iteration number. Start at N+1.
PHASE 3: Plan creative directions — each agent gets a DIFFERENT theme/approach.
PHASE 4: Deploy sub-agents in parallel (Agent tool). Each receives:
  - Full spec text
  - Current directory snapshot
  - Their assigned iteration number
  - Their unique creative direction
PHASE 5 (infinite mode): Loop in waves of 3-5 until context is low.
```

Invoke it as `/infinite specs/component-spec.md src/ 5` or `/infinite specs/component-spec.md src/ infinite`.
