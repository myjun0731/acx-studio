---
name: lats-tree-search
description: "Language Agent Tree Search (LATS): explore candidate actions as a tree, score them, and backtrack from dead ends with recorded lessons instead of repairing one linear attempt. Use for algorithm design, hard bugs or plans where an early wrong choice cannot be recovered and accuracy outweighs cost."
license: MIT
metadata:
  hosts: [claude, codex]
  origin: personal
---

# LATS Tree Search

A linear agent (ReAct, or Reflexion-style retry) commits to its first plausible step. When
that step is wrong, every later step builds on it, and retrying from the end rarely fixes the
root. LATS keeps several partial attempts alive as a tree, scores them, and can return to an
earlier branch point with a written lesson about what failed.

## When it is worth it

Use when all of these hold:
- an early decision constrains everything after it (algorithm choice, data model, migration order);
- there is a value signal better than the model's own confidence: tests, a checker, a benchmark,
  a reproducer, or an independent judge with a rubric;
- correctness matters more than 3 to 10 times the cost and latency of a single attempt.

Do not use when:
- a single attempt plus tests usually succeeds: retry is cheaper;
- there is no way to score a partial attempt (the search degenerates into random sampling);
- the steps have external side effects that cannot be undone in a branch.

For a one-shot comparison of design options without deep search, `arch:design-approaches` (if
the arch plugin is installed) is enough. For a go/no-go call between known options, use `council`.

## The cycle

Each node is a state: the actions taken so far and what they produced. Repeat until a node
passes the goal check or the budget runs out.

1. **Select.** Pick the most promising unexplored node. Balance value and exploration (UCT is
   the usual rule: average value plus a bonus for rarely visited nodes). A simple rule works:
   highest value among nodes with fewer than k children, ties broken by fewer visits.
2. **Expand.** Generate n distinct next actions from that node (n = 2 to 5). Make them differ
   in approach, not wording: ask for alternatives that a reviewer would call different strategies.
3. **Evaluate.** Score each child. Prefer external signals (tests passed, checker output,
   benchmark) and use a model judge only for what cannot be executed. Record the score and the
   evidence.
4. **Simulate (optional).** For a promising child, run it forward a few cheap steps to see if it
   reaches the goal, instead of trusting its first score.
5. **Reflect.** When a branch fails, write one or two sentences on why ("assumed input is sorted;
   test 7 has duplicates"). Store the reflection on the node and pass it to future expansions so
   siblings do not repeat the mistake.
6. **Backpropagate.** Update the values of the node's ancestors so selection moves away from
   regions that keep failing.

## Budgets and stop rules

Set all three before starting:
- max nodes expanded (for example 12) and max depth;
- max cost or wall-clock;
- a goal check that is machine-decidable where possible.

Stop on the first node that passes the goal check and an independent verification, or return the
best node with its score, the failed branches and their reflections when the budget runs out.
Never report the best-scoring node as "solved" if it did not pass the goal check.

## Claude Code recipe

- **Nodes as worktrees.** Each code-changing branch runs in its own git worktree, so siblings
  cannot overwrite each other and a dead branch is deleted, not reverted.
- **Children start from the parent's code, not the root.** A new worktree (including the one a
  worktree-isolated subagent gets) starts from the repository HEAD, and a parent's uncommitted
  edits do not follow it. So when a node is evaluated, commit its state to a branch
  `lats/<node-id>`, and create each child with `git worktree add <path> -b lats/<child-id>
  lats/<parent-id>`. Give a subagent that path to work in rather than relying on automatic
  worktree isolation. Passing the parent state only as prompt text is not enough: the child's
  tests would then run without the parent's code.
- **Expansion as parallel subagents.** One subagent per child, each given its worktree path (on
  the parent's branch), the reflections collected so far, and an instruction to take a strategy
  different from its siblings.
- **Evaluation as commands.** Run the test suite, a benchmark or a reproducer in each worktree
  and record the result in a tree file.
- **Tree file.** Keep `.agent/lats-tree.md` with one line per node: id, parent, branch, action
  summary, score, evidence path, status (open, dead, passed) and reflection. The main session
  reads this, not the subagents' transcripts.

```text
n0           lats/n0 root                        -                       open
n1 <- n0     lats/n1 hash map, O(n)        tests 9/12  logs/n1.txt open
n2 <- n0     lats/n2 sort + two pointers   tests 12/12 logs/n2.txt passed?  -> verify
n3 <- n0     lats/n3 brute force           timeout     logs/n3.txt dead  reflect: n=1e5 exceeds limit
n1a <- n1    lats/n1a hash map + dedup     tests 11/12 logs/n1a.txt open (worktree from lats/n1)
```

For a fully scripted search, a dynamic workflow can run the select-expand-evaluate loop with
`parallel()` for expansion. Keep the tree in the workflow's own state and cap the node count.

## Failure modes

- Fake diversity: children are paraphrases of one idea. Require named, different strategies.
- Judge-only scoring: a model judge rewards confident text. Tie value to executable checks.
- Unbounded search: no node cap, cost grows with branching factor to the depth.
- Lost lessons: reflections are written but not fed into later expansions.
- Side effects in branches: a branch touched shared state (a database, a remote) and could not
  be discarded. Keep branches inside isolated copies.

Related: `loop-design-check` (goal and runaway design for any loop), `recursive-decision-ledger`
(recording repeated trials), `santa-method` (two-reviewer verification of the chosen result).
