---
name: recursive-research
description: Deep recursive research with a self-regulating loop that runs until PhD level. Applies to any domain (science, technology, business, art, humanities). Uses WDM + Munger Inversion for autonomous decisions, tiering of reliable sources, and checkpointing to disk to survive context limits.
license: MIT
metadata:
  hosts: [claude, codex]
  origin: Anjos2/recursive-research
  version: "1.0.0"
  author: Joseph Huayhualla (@Anjos2)
  repository: https://github.com/Anjos2/recursive-research
---

# Skill: Deep Recursive Research (v2.0)

Self-regulated research that iterates until it reaches **PhD level** on a research seed (root topic). It works in any domain: formal, natural and social sciences, humanities, arts, technology, business.

> **Language and identifiers.** Every question and message this skill tells you to say to the user is written here in English; ask and write them in the user's language. The on-disk folder and file names (`memoria/investigaciones/<slug>/`, `estado.md`, `hilos.md`, `fuentes-tier-*.md`, `fuentes-rechazadas.md`, `hallazgos.md`, `ciclo-N.md`, `sintesis.md`, `acciones.md`, `gaps.md`) are the skill's original Spanish identifiers; keep them exactly as written so `--resume` and `--list` find existing research.

## When to use

- You want to go deep on a topic up to expert level
- You need to understand a new field in order to make informed decisions
- You are preparing a technical document, paper, proposal or study
- You want to identify the state of the art + knowledge gaps

## Principles

1. **Ask before researching** — the skill questions the user about seed, mode and sources BEFORE starting
2. **Reliable sources with transparent tiering** — automatically rejects unreliable sources
3. **WDM + Munger Inversion** in every non-trivial autonomous decision
4. **Self-regulating loop** — no fixed iterations; a measurable criterion for closing
5. **Defensive checkpointing** — saves to disk every cycle; survives compaction / session close
6. **Preventive pause** — detects proximity to the context limit and suggests pausing before a forced close

---

## Full flow

### Phase 0 — Initial questions (the skill asks)

When `/recursive-research` is invoked, the skill asks the user, in order:

1. **Research seed**: "What topic do you want to research?" (free text)
2. **Mode**: `web` / `local` / `mixed`
3. **If it includes local**: "Which local paths should I research?" (comma-separated list of paths)
4. **Prioritized sources** (optional): preferred authors, domains, publications
5. **Excluded sources** (optional)
6. **Hard cap on cycles** (default: 20; configurable)

The skill presents a summary and waits for confirmation before starting.

---

### Phase 1 — Workspace preparation

1. Generate a `slug` from the seed (kebab-case, max. 40 characters)
2. Verify / create `memoria/investigaciones/<slug>/` in the current working directory
   - **If `memoria/` does NOT exist, create it**, explaining: *"The `memoria/` folder does not exist in the project. I am creating it because the skill needs to consolidate findings to disk every cycle — that is what lets the research resume in new sessions."*
3. Create the initial files:
   - `estado.md` — metadata, progress, metrics
   - `hilos.md` — tree of seed threads + sub-threads
   - `fuentes-tier-1.md`, `fuentes-tier-2.md`, `fuentes-tier-3.md`, `fuentes-rechazadas.md`
   - `hallazgos.md` — consolidation of findings

---

### Phase 2 — Identify seed threads

Generate **3-5 seed threads** (distinct angles on the topic).

**Apply WDM to thread selection**:

| Criterion | Weight | What it evaluates |
|---|---|---|
| Conceptual coverage | 4 | Does it cover a distinct dimension of the topic? |
| Diversity of perspectives | 3 | Does it bring different voices / schools? |
| Source accessibility | 3 | Do Tier 1/2 sources exist for this thread? |
| Relevance to the user | 4 | Does it align with the goal that motivated the research? |

Evaluate 5-8 candidate threads, select the top 3-5.

**Munger Inversion on the chosen threads**:
- Which important thread am I ignoring?
- Which missing perspective would make my research partial?
- Which school / dissenting voice does not appear?

If the inversion reveals a missing critical thread, add it and re-run WDM.

**Examples by domain** (NOT just code):

| Domain | Seed | Typical threads |
|---------|---------|---------------|
| Science | Cancer immunotherapy | Molecular mechanisms / Clinical trials / History and evolution / Controversies and limitations / Commercial status |
| Art | Minimalism in 20th-century music | Key composers / Techniques / Historical-cultural context / Criticism and reception / Emblematic works |
| Business | B2B SaaS monetization models | Pricing strategies / Financial metrics / Documented cases / Legal framework / B2B buying psychology |
| Humanities | Modern applied Stoic philosophy | Primary sources (Epictetus, Seneca, Aurelius) / Contemporary interpretations / Practical applications / Philosophical critiques / Empirical psychological evidence |
| Technology | Hexagonal architecture in microservices | Theoretical foundations / Implementations by language / Real cases / Trade-offs and critiques / Tools |

---

### Phase 3 — Detect available tools

Before the first cycle, detect the available MCPs and order them by preference:

**Preference (highest to lowest speed/effectiveness)**:

1. **AI-optimized scraping MCPs**: Firecrawl (`firecrawl_scrape`, `firecrawl_crawl`, `firecrawl_search`, `firecrawl_extract`) — structured text, fast
2. **Official documentation MCPs**: Context7 (`query-docs`) — when the source is a library/framework
3. **Native tools**: `WebSearch`, `WebFetch` — universal fallback
4. **Real-browser navigation MCPs (Chrome DevTools)**: DEPRIORITIZED — only if the content explicitly requires JS execution (SPAs without SSR, content behind auth)

Reason: AI scrapers are 10-50× faster than real browsers and return already-structured text.

---

### Phase 4 — Suggested seed sources

The skill presents the user with a list of seed sources **pre-loaded by domain** so that they **confirm, add or reject** them:

**General science / papers**:
- arXiv (https://arxiv.org) — preprints in physics, mathematics, CS, biology, economics
- Semantic Scholar (https://www.semanticscholar.org) — citation network
- Google Scholar (https://scholar.google.com)
- Connected Papers (https://www.connectedpapers.com) — visual citation maps
- OpenReview (https://openreview.net) — open reviews in ML

**Medicine / biology**:
- PubMed (https://pubmed.ncbi.nlm.nih.gov)
- Cochrane Library (https://www.cochranelibrary.com) — meta-analyses
- WHO (https://www.who.int)
- ClinicalTrials.gov

**Humanities / social sciences**:
- JSTOR (https://www.jstor.org)
- SSRN (https://www.ssrn.com)
- Project MUSE (https://muse.jhu.edu)

**Code / technology**:
- GitHub (search, topics, experts' starred lists)
- Context7 for official docs (if the MCP is available)
- RFCs (https://www.rfc-editor.org)
- W3C specs (https://www.w3.org/TR/)

**Data / statistics**:
- World Bank (https://data.worldbank.org)
- OECD Data (https://data.oecd.org)
- Our World in Data (https://ourworldindata.org)
- Pew Research (https://www.pewresearch.org)
- Eurostat, INE, and national equivalents

**Art / culture / humanities**:
- Europeana (https://www.europeana.eu)
- Google Arts & Culture (https://artsandculture.google.com)
- Internet Archive (https://archive.org)
- Project Gutenberg (https://www.gutenberg.org)

**General**:
- Wikipedia — as a STARTING POINT. Always jump to the **references** section to reach Tier 1/2
- Wikidata — structured data

**Local sources** (if the user provided paths):
- List the folder structure
- Prioritize `.md`, `.pdf`, `.txt`, `.doc/.docx`, `.html`, `.epub`
- Use the agent's reading tools (Read, Grep, Glob)

---

### Phase 5 — Research cycle (self-regulating LOOP)

Each cycle runs the following sub-steps.

#### 5.1. Pick the thread with the lowest coverage

Compute the current coverage of each thread (`findings_recorded / findings_expected_proxy`). Pick the one with the lowest %.

#### 5.2. WDM + Munger on the sources to use in THIS cycle

**WDM per candidate source**:

| Criterion | Weight | Scale |
|----------|------|--------|
| Authority (Tier) | 5 | Tier 1 = 5 · Tier 2 = 3 · Tier 3 = 2 · Rejected = 0 |
| Relevance to the current thread | 5 | 1-5 by semantic match |
| Accessibility | 3 | 5 = open full text · 3 = abstract + paywall · 1 = blocked |
| Recency appropriate to the field | 2 | Code: recent > old · Classical philosophy: old = relevant |
| Absence of conflict of interest | 3 | 5 = independent · 1 = funded by an interested party |

Select the top 3-5.

**Munger Inversion on the selected sources**:
- Which source am I NOT using that I should? (dissenters, critical schools, silenced voices)
- What bias do all the selected sources share? (only Anglo-Saxon, only from one era, only from one school)
- What documented contrary opinion exists? → Add at least 1 contradicting source if one exists

#### 5.3. Run searches / readings

- Use MCPs in the order of preference detected in Phase 3
- Extract: concrete facts, numerical data, verbatim quotes with attribution, names of new people/works/concepts
- Record in the cycle's working notes

#### 5.4. Apply tiering to each consulted source

**Tier 1 — Maximum confidence**:
- Peer-reviewed papers in indexed journals (Scopus, Web of Science, PubMed, ACM, IEEE)
- Books from academic publishers (MIT Press, Oxford UP, Cambridge UP, Springer)
- Official standards documentation (W3C, IETF/RFC, ISO, IEEE, WHO, FDA, BIS)
- Verifiable primary archives (national museums, university libraries, state archives)
- Raw data from official statistical institutions

**Tier 2 — High confidence**:
- Official repositories of active, recognized projects
- Blogs/publications by citable authors (researchers, professionals with a verifiable track record)
- Talks at recognized conferences (with video and paper)
- Wikipedia *WITH* references to Tier 1/2 (treat it as a reference aggregator)
- Reports from think tanks / consultancies with published methodology (Pew, Gartner, McKinsey Institute)

**Tier 3 — Useful with caution**:
- Blogs with internal citations to Tier 1/2
- Stack Overflow / forums with high votes + citations
- Recorded interviews with identifiable experts
- Industry publications with clear authorship

**Automatic rejection**:
- No identifiable author
- Marketing without empirical data
- Spam / SEO aggregators
- Tutorials that do not cite sources
- Social media without verifiable context
- AI-generated content without documented human oversight

Each consulted source is recorded in the corresponding tier file with: title, URL, author, date, assigned tier, justification.

#### 5.5. Consolidate into a checkpoint

At the end of the cycle, save `memoria/investigaciones/<slug>/ciclo-N.md` with:
- Thread worked on
- Sources consulted (with tier)
- New findings
- Connections with previous threads
- Open questions for upcoming cycles

#### 5.6. Update `estado.md`

- Increment the cycle counter
- Recompute coverage per thread
- Record the saturation metric: `saturation = new_findings_this_cycle / total_accumulated_findings`
- Update the estimate of tool calls and output tokens consumed

#### 5.7. Evaluate the closing criteria — "PhD level" fitness function

All 5 criteria MUST be met:

1. **Coverage ≥80%** in all seed threads
2. **≥3 Tier-1 sources per thread** (or Tier 1+2 combined if the field has few Tier 1 sources)
3. **Saturation ≤5%** for 3 consecutive cycles
4. **Munger Inversion applied to the state of knowledge**: documented what I do NOT know, what the sources contradict, which biases I detected
5. **Cross-thread synthesis**: ≥3 explicit connections between different threads recorded

**Decision**:
- All met → Phase 6 (natural close)
- Cycle cap reached → Phase 6 (forced close with a notice)
- Otherwise → continue to step 5.8

#### 5.8. Preventive pause (context check)

Thresholds:
- `tool_calls_in_session ≥ 150`
- **OR** `approx_output_tokens ≥ 80000`

If either is crossed:

1. Write a full checkpoint (5.5 + 5.6)
2. Emit the message:

```
[PREVENTIVE PAUSE RECOMMENDED]

Current state:
- Cycles completed: N
- Tool calls in session: X (close to the limit)
- Approx. output tokens: Y

Reason: I am approaching the context limit. If I continue, I could lose coherence
when the session is compacted.

The research is saved in:
  memoria/investigaciones/<slug>/

To resume in a new session:
  /recursive-research --resume <slug>

Pause here, or continue 1-2 more cycles? (continue / pause)
```

3. Wait for the reply. If `continue`, keep going. If `pause`, jump to Phase 6 (documented partial close).

If the threshold is not crossed → return to 5.1 for the next cycle.

---

### Phase 6 — Close

Whether it is a natural close (5 criteria met), forced (cycle cap), or partial (manual pause):

1. **`sintesis.md`** — executive synthesis:
   - Summary in plain language (3-5 paragraphs)
   - Findings per thread with cross-references
   - Controversies and contradictions detected
   - Knowledge gaps (what was NOT researched / what remains open)
   - Map of threads followed (tree)

2. **`acciones.md`** — checklist of applicable actions, prioritized by impact

3. **FINAL Munger Inversion on the state of knowledge** (record in `gaps.md`):
   - What do I still not know?
   - Which sources contradicted each other that I did not resolve?
   - What bias does my set of sources have?
   - What question should a critical reviewer ask me that I could not answer?

4. **Ask the user**:

```
[RESEARCH COMPLETED — status: natural / forced / paused]

Seed: <topic>
Cycles run: N / <cap>
Sources consulted: X total (T1: A · T2: B · T3: C · Rejected: D)
PhD status: reached / NOT reached (reasons: ...)

Gaps identified:
  1. ...
  2. ...
  3. ...

Options:
  1. Close here
  2. Go deeper on a specific gap (say which)
  3. Add a new thread and continue
  4. Change mode (web → mixed, etc.)

Which do you prefer?
```

**The research can be infinite** — it only closes by the user's decision.

---

## `--resume` mode

Invocation: `/recursive-research --resume <slug>`

1. Look for `memoria/investigaciones/<slug>/`
2. If it does not exist → clear error, suggest a normal `/recursive-research`
3. If it exists:
   - Read `estado.md` → rebuild the metrics
   - Read the latest `ciclo-N.md` → recent context
   - Read `hilos.md` → current tree
   - Present: "Resuming from cycle N. Next step: [thread X]. Shall I continue?"
4. Continue the loop from Phase 5

---

## `--list` mode

Invocation: `/recursive-research --list`

List all research saved in the current project's `memoria/investigaciones/`:
- Slug · Seed · Cycles completed · Status (open / closed) · Last modified

---

## Anti-patterns to actively reject

1. **Flat search** — repeating queries with synonyms without digging into actual results
2. **Ignoring Munger** — selecting sources only for comfort; the inversion is mandatory
3. **Missing checkpoint** — advancing 5 cycles without dumping to disk
4. **Tier 3 without references** — accepting a blog that does not explicitly cite Tier 1/2
5. **Self-confirmed PhD** — declaring PhD without the 5 criteria measured; if one is missing, do NOT close
6. **Ignoring gaps** — closing without documenting what is not known; the gaps are part of the deliverable
7. **Intellectual condescension** — hiding controversies or contradictions "so as not to muddy the synthesis"; intellectual honesty IS the result
8. **Blindly trusting internal knowledge** — the agent's knowledge may be outdated; always verify against a source

---

## Final structure of generated files

```
memoria/investigaciones/<slug>/
├── estado.md              ← progress, metrics, metadata
├── hilos.md               ← tree of threads and sub-threads with status
├── fuentes-tier-1.md      ← most reliable sources consulted
├── fuentes-tier-2.md      ← high-confidence sources
├── fuentes-tier-3.md      ← sources used with caution
├── fuentes-rechazadas.md  ← sources evaluated and discarded (with reason)
├── hallazgos.md           ← consolidation of discoveries
├── ciclo-01.md            ← checkpoint of cycle 1
├── ciclo-02.md
├── ciclo-N.md
├── sintesis.md            ← executive synthesis (Phase 6)
├── acciones.md            ← checklist of applicable actions
└── gaps.md                ← what is NOT known, controversies, biases
```

---

## Invocation example

```
User: /recursive-research

Skill: What topic do you want to research?
User: Mechanisms of episodic memory in humans

Skill: Mode? (web / local / mixed)
User: mixed

Skill: Local paths?
User: C:/Dropbox/neuroscience-papers

Skill: Prioritized sources / authors? (optional)
User: Endel Tulving, Eleanor Maguire

Skill: Excluded sources? (optional)
User: -

Skill: Cycle cap? (default 20)
User: 25

Skill: Confirmed.
       Seed: "episodic memory in humans"
       Mode: mixed · Local: [C:/Dropbox/neuroscience-papers]
       Prioritize: [Tulving, Maguire] · Cap: 25 cycles

       Applying WDM + Munger to identify seed threads...
       [shows table]

       Selected threads:
       1. Neuroanatomical bases (hippocampus, PFC)
       2. Phenomenology and taxonomy (Tulving et al.)
       3. Disorders and dissociations (amnesia, Alzheimer's)
       4. Computational models
       5. Contemporary cognitive neuroscience

       The `memoria/` folder does not exist. I am creating it — it is needed
       to consolidate each cycle to disk.

       Path: memoria/investigaciones/human-episodic-memory/

       Starting cycle 1 (thread with lowest coverage: 1)...
```

---

## Authorship and license

- **Author:** Joseph Huayhualla ([@Anjos2](https://github.com/Anjos2))
- **License:** MIT — see the repository's `LICENSE` file
- **Repository:** https://github.com/Anjos2/recursive-research

Contributions welcome. If you spot an anti-pattern that is not covered, a better heuristic, or a more robust PhD criterion, open a PR.
