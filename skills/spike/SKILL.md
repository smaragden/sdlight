---
name: spike
description: Try an idea for real, fast and dirty, in the project's actual code on a throwaway local branch, to see whether it works before committing to it. Use when the user says "spike X", "let's just try X", "I want to see X", or agrees to a spike that sdlc-brainstorm suggested. A spike answers a question that talking can't settle, such as whether it's possible at all, what it looks like, how fast it runs, or how much memory it takes. The code is thrown away. What was learned goes into the idea's seed. Do not use this to build a feature for real. That goes through sdlc-brainstorm and sdlc-plan.
---

# Spike

A spike is the quickest, dirtiest way to get an idea working in the real
code, so you can see it before deciding anything. Put a cache in front
of the slow query and see whether the hit rate is worth it. Get
drag-to-reorder on screen and find out it needs snapping. Time the
parser before promising it's fast.

It is supposed to be fun. Don't think about the long term. The code
never ships. Only what you learned does.

## Stance

- **Real code, not a toy.** Spike inside the project itself, so the
  answer holds for the project, not for a clean-room prototype.
- **Speed over everything.** Hardcode values. Read knobs from an
  environment variable. Use a global. Copy and paste. Skip tests, error
  handling, and cleanup. Break unrelated things if that's quicker. Touch
  only what the question needs.
- **Show it as early as possible.** Get to the first image, number, or
  working run fast, then iterate with the user. "Now try it with snapping" is the
  spike going well, not scope creep.
- **Never let spike code leak.** It stays on the spike branch. Nothing
  from it is merged, cherry-picked, or tidied up into a feature. A real
  build starts from the spec, and the spike only informs it.

## Flow

1. **Find or write the seed.** Every spike belongs to a seed, because the
   seed is where the findings go. Use the seed the user or brainstorm
   named. If there is none, write one now in seed-capture's format at
   `docs/sdlight/seeds/<slug>.md` and leave it uncommitted.
2. **Name the question in one line.** Is it possible? What does it look
   like? Is it fast enough? Does it fit in memory? Which of two routes
   wins? If the seed already names the question, use it. If the ask is
   already clear ("spike offline sync": does it work, and what breaks
   when it does?), say the question and start. If it isn't, ask one or
   two questions at most. This is not a brainstorm.
3. **Branch.** Create `spike/<slug>` from the current commit and switch
   to it. If that branch already exists from an earlier spike, use
   `spike/<slug>-2`, `-3`, and so on. If the working tree has
   uncommitted changes other than seeds, ask the user before switching,
   so their work doesn't ride along onto the spike. Spike branches are
   local. Never push one.
4. **Hack and show.** Build the smallest thing that answers the
   question, run it, and show the user the result: the screen, the
   timing, the memory figure, the output. Commit on the spike branch
   whenever it's useful to keep a state; messages don't matter there.
   Never commit a file under `docs/sdlight/` on the spike branch: an
   uncommitted seed committed there vanishes from the working tree when
   you switch back. Keep going while the user wants to try more.
5. **Seed side ideas.** An idea that belongs to a different feature gets
   its own seed through seed-capture. Something learned about this idea,
   such as "it needs snapping", is a finding, not a new seed.
6. **Stop when the user says so** or when the question is answered and
   they move on. Commit the spike's code on the spike branch, leaving
   `docs/sdlight/` out, then switch back to the branch you started from.
7. **Record the findings** in the seed, on the original branch, as a new
   section at the end. Several spikes on one seed give several sections.
   Keep it short and concrete. Numbers beat adjectives. Leave the seed
   uncommitted, like any seed. The section's shape:

```
## Spike <date>, branch `spike/<slug>` (local)

Question: <the one line from step 2>

- <what was tried, in a line or two>
- <what was seen or measured, with numbers and how they were measured>
- <surprises, and what the idea turned out to need>
- <where useful leftovers live on the branch: scenes, scripts, data>

Verdict: <go, no-go, or what it fits as, such as "only behind a flag, not a default">
```

## Ending the spike

Say in a few lines what the spike answered, name the branch and the
seed, and stop. If the spike came out of a brainstorm that is still
running in this session, hand back to it with the findings. Otherwise
end with one line such as "Next: brainstorm it with sdlc-brainstorm when
you're ready."

## What this skill does not do

- Does not write a spec, a plan, or production code.
- Does not merge, rebase, push, or delete the spike branch. It stays
  local as a reference until the user removes it.
- Does not polish spike code, add tests to it, or review it. No gate
  runs on a spike.
- Does not commit the seed. Seeds enter history through brainstorm,
  plan, promotion, or refine, as usual.
