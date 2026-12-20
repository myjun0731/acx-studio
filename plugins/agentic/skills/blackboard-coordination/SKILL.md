---
name: blackboard-coordination
description: Coordinate several agents through a shared blackboard file instead of a supervisor that relays summaries. Use for open-ended research or large codebase exploration with no fixed workflow, or when a hub-and-spoke orchestrator loses detail or becomes the bottleneck.
license: MIT
metadata:
  hosts: [claude, codex]
  origin: personal
---

# Blackboard Coordination

In a supervisor (hub-and-spoke) setup every finding passes through one orchestrator: it
assigns work, receives a summary, and re-describes the state to the next agent. Detail is lost
at each hop and the orchestrator's context becomes the bottleneck.

A blackboard inverts this. The problem state lives in one shared, structured record. Specialist
agents read the board, contribute where they can, and write back. A small controller decides
who goes next; it does not carry the knowledge itself.

## When to use / not

Use when:
- the path is not known up front (root-cause hunts, open research, mapping an unfamiliar codebase);
- several specialists can each add a partial piece (a schema reader, a log reader, a call-graph tracer);
- findings from one specialist change what another should look at.

Do not use when:
- the work is a fixed pipeline: a workflow or a plain task list is cheaper;
- items are independent and only need fan-out and merge: see `parallel-execution-optimizer`;
- one agent can hold the whole problem in context.

## The board

Keep it in one file (`.agent/board.md` or JSON) that every contributor reads in full. Typed
entries, each with an id, an author and evidence:

```text
## Goal
Why does checkout time out for EU users only? Done when a cause is confirmed by a reproduction.

## Facts            (verified, with evidence)
F1 [log-reader] EU requests hit region eu-2; p99 latency 9.8s vs 0.4s elsewhere. evidence: logs/eu2.txt:120-160
F2 [config-reader] eu-2 uses the read replica db-eu-r1. evidence: deploy/eu2.yaml:44
F3 [config-reader] eu-2 connection pool size is 50, same as other regions. evidence: deploy/eu2.yaml:51

## Hypotheses       (open | supported | refuted)
H1 [tracer] replica lag forces retries in CartService.load. open. needs: replica lag metric
H2 [config-reader] connection pool size 5 on eu-2. refuted by F3

## Open questions
Q1 Is the timeout in the app or the gateway? owner: none

## Decisions / answer
(empty until the controller closes the goal)
```

Rules for the board:
- Append or update entries; never rewrite another contributor's entry. Refute it with a new one.
- A fact needs evidence a reader can check (file:line, command and output path, URL).
- Keep it short. Large material goes to files referenced by path, not into the board.
- Writes are serialized: one contributor writes at a time, or each writes its own section file
  that the controller merges. Never let two agents edit the same file concurrently.

## Specialists (knowledge sources)

Each specialist has a trigger (the board condition under which it can help) and a scope:

| Specialist | Triggers when | Writes |
|---|---|---|
| log-reader | a hypothesis names a service or time window | facts with log excerpts |
| config-reader | a fact names a host, region or component | facts from config and deploy files |
| tracer | a fact names a code path | hypotheses with call chains |
| skeptic | a hypothesis reaches "supported" | refutations or a confirmation test |

A specialist reads the whole board, does one bounded unit of work, writes its entries, and exits.
It does not message other specialists; the board is the only channel.

## Controller

The controller is cheap and does not reason about the domain in depth. Each cycle:
1. Read the board.
2. List specialists whose trigger matches; pick the one most likely to resolve an open question
   or test the strongest open hypothesis. Run independent ones in parallel only if each writes
   its own section file.
3. Check stop rules.

Stop when any of these holds:
- the goal's done condition is met and a skeptic pass found no refutation;
- two consecutive cycles added no new fact or status change (stalled: report the open questions);
- the cycle or cost budget is spent.

## In Claude Code

- The board is a file in the repo or the scratch directory; subagents are the specialists.
  Give each subagent the board path (read only), its own section file
  (`.agent/board/<specialist>.md`, written by that subagent alone), its trigger and scope.
  Parallel subagents must never edit the shared board file: Edit fails with "modified since
  read" when another agent changed it, and Write silently drops the other agent's entries.
- The controller merges the section files into the board between cycles; it is the only writer
  of the board file itself.
- The main session is the controller. It reads the board, not the subagents' full transcripts.
- For a scripted run, a workflow can loop: read board, choose specialists, run them, merge sections.
  Because parallel agents cannot see each other's writes until the cycle ends, merge between cycles.

## Failure modes

- Board bloat: specialists paste raw output. Enforce evidence-by-path.
- Echo chamber: hypotheses get "supported" by restating each other. Require independent evidence and a skeptic.
- Controller drift: the controller starts doing specialist work and becomes a supervisor again.
- Write races: two agents edit the same file. Use per-specialist section files merged by the controller.

Related: `iterative-retrieval` (one agent refining its own context), `team-agent-orchestration`
(owned work items rather than shared state), `research:codebase-map` (if the research plugin is installed; fixed partition-then-integrate exploration).
