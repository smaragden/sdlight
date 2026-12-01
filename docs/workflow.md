# Workflow

How far sdlight runs on its own, what it commits, how the project phase
changes its reviews, and when it stops to ask you.

## What runs on its own

The workflow stops after the spec and hands it back to you. Everything
after that runs in sequence without asking: the plan, plan review, the
build, each step review, final review, and promotion. The plan needs no
separate sign-off from you, because plan review checks it against the
spec and final review checks the finished code against the spec again.

Two steps never lead into the next one on their own:

- **Seed capture** saves the idea and stops. Writing down an idea should
  never start building it.
- **The spec.** Brainstorm writes it and stops. You read it and ask for a
  plan when you're ready.

A spike runs as long as you keep trying things, and ends when you say
so.

## Spikes

A spike tests an idea before you commit to it: you see it working in
the real code before anyone writes a spec. It can answer whether the
idea is possible at all, what it looks like, or whether it's fast or
small enough. The agent goes for the quickest, dirtiest route to a
result: hardcoded values, environment variables, no tests.

Ask for one directly ("spike volume caustics"), or say yes when a
brainstorm suggests one. A brainstorm can run the spike in the same
session and carry on from what it found, or stop and leave it for later.

Every spike belongs to a seed. The findings go in a Spike section at the
end of the seed: the question, what was tried, what was seen or measured,
and a verdict. Brainstorm carries them into the spec's Spikes section,
and promotion summarizes them in the feature doc. The plan may reuse a
spike's test scenes or scripts, but never its code.

## Umbrella specs

Some features are too big to ship as one. When a brainstorm finds one,
it proposes splitting it into stages. If you agree, it writes an
umbrella spec: a normal spec for the whole, with a Stages section that
lists the stages in order and acceptance criteria that say when the
whole is done. It also writes one seed per stage.

Each stage then goes through the pipeline as an ordinary feature, from
brainstorm to promotion. Brainstorming a stage reads its umbrella for
context, and warns you if an earlier stage hasn't shipped yet. Planning
the umbrella itself is refused, and you're pointed to the next stage.

The last stage closes the umbrella. Its final review also checks the
umbrella's acceptance criteria, and its promotion deletes the umbrella
spec. Refine then proposes merging the stages' feature docs into one.
Until then, the project doc lists the umbrella under Open threads with
how many stages have shipped and which is next. Umbrellas are one level
deep: a stage that turns out too big adds stages to its umbrella.

## Git

Every skill that writes a file commits it, using
[conventional commit](https://www.conventionalcommits.org) messages. The
one exception is seed capture: it leaves the seed uncommitted unless you
ask it to commit.

Any step can fork a seed when work starts to creep out of scope. Seeds
forked while planning go in the plan commit. Seeds forked while building
stay out of the step commits and are committed at promotion.

- Specs and refine passes commit on your current branch.
- When plan review passes, sdlight creates a branch named after the
  feature and commits the plan there.
- Each step of the plan is one commit on that branch, so step review sees
  exactly one step's diff.
- Promotion is the branch's last commit.
- A spike commits on its own `spike/<slug>` branch. That branch stays
  local and is never merged, pushed, or deleted by sdlight. The seed it
  writes findings into stays uncommitted, like any seed.

sdlight doesn't push or open pull requests unless your project's
`AGENTS.md` says it may. If you ask for a push or a PR without that rule
in place, the agent offers to add the rule first. It never merges a pull
request unless you ask it to at that moment.

## Project phase

`docs/sdlight/PROJECT.md` has one line you set by hand:

```
phase: pre-release
```

The value is `pre-release` or `released`. If the file or the line is
missing, sdlight treats the project as `pre-release`. `sdlc-refine` keeps
the line as it is. Change it to `released` yourself once people depend on
the project.

**In pre-release, breaking changes are fine.** Brainstorm doesn't ask
about backward compatibility or put migrations in the spec. Plan review
treats a compatibility shim nobody asked for as extra work. Final review
never fails a feature for changing earlier behavior.

**In released, documented behavior is a promise.** A spec that changes
behavior described in a feature doc must say so, and say what happens to
existing users. Plan review and final review flag any such change the
spec didn't approve.

## When it stops to ask

sdlight asks you only in these cases:

- The spec's Open questions section isn't empty when planning starts.
- Plan review returns HOLD because the plan lists an assumption only you
  can confirm.
- Plan review returns GAPS for the third time on the same plan.
- Step review returns FAIL for the third time on the same step.
- Final review returns FAIL or HOLD.

Everything else runs without asking, including promotion.
