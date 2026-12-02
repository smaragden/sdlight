import type { Gate, Stage, Verdict } from '../types'

// What the progress mod reads out of plans, git and skill calls, and how its
// bar is laid out. Pure functions only: the engine follows `$` into
// functions of the hooks module's own file, never across an import.

const GATES: Record<string, Gate> = {
  'sdlc-brainstorm': 'brainstorm',
  'sdlc-plan': 'plan',
  'sdlc-plan-review': 'plan-review',
  'sdlc-step-review': 'step-review',
  'sdlc-final-review': 'final-review',
  'sdlc-promote': 'promote',
}

/** The pipeline gate a skill name stands for, plugin prefix or not. */
export function gateOf(skill: string): Gate | undefined {
  return GATES[skill.slice(skill.lastIndexOf(':') + 1)]
}

/** Whether a skill name is the spike skill, plugin prefix or not. */
export function isSpike(skill: string): boolean {
  return skill.slice(skill.lastIndexOf(':') + 1) === 'spike'
}

/** The slug of a spec file a path names, if it names one. */
export function specSlugOf(path: string): string | undefined {
  return path.match(/docs\/sdlight\/specs\/([\w.-]+)\.md$/)?.[1]
}

/**
 * What a pipeline skill call answered, read off the Skill tool's result:
 * a fork's own answer, a fork launched in the background (its answer comes
 * when its agent stops), or nothing to read a verdict from. An inline
 * skill's result is its instructions, never a verdict.
 */
export type SkillAnswer =
  | { kind: 'answered'; text: string }
  | { kind: 'background'; agentId: string }
  | { kind: 'none' }

export function skillAnswer(
  result: { status?: string; result?: string; agentId?: string; background?: boolean } | undefined,
): SkillAnswer {
  if (result?.status !== 'forked') return { kind: 'none' }
  if (result.background) return result.agentId ? { kind: 'background', agentId: result.agentId } : { kind: 'none' }
  return { kind: 'answered', text: result.result ?? '' }
}

/** The verdict a review answered: the first line that leads with one. */
export function verdictOf(text: string): Verdict | undefined {
  const match = text.match(/^[\s*`#>-]*(PASS|FAIL|HOLD|GAPS)\b/m)
  return match ? (match[1] as Verdict) : undefined
}

/**
 * The feature a skill's arguments name: a vault path's slug, else the
 * longest known slug that appears in them as a whole word.
 */
export function slugFromArgs(args: string, known: readonly string[]): string | undefined {
  const path = args.match(/docs\/sdlight\/(?:seeds|specs|plans|features)\/([\w.-]+)\.md/)
  if (path) return path[1]
  const words = new Set(args.split(/[^\w.-]+/))
  return [...known].sort((a, b) => b.length - a.length).find(slug => words.has(slug))
}

/**
 * The step number a step review's arguments name: after the word "step",
 * else a bare number at the end, as in `big-feature 3`.
 */
export function stepFromArgs(args: string): number | undefined {
  const match = args.match(/\bstep\s*#?\s*(\d+)/i) ?? args.match(/(?:^|\s)#?(\d+)\s*$/)
  return match ? Number(match[1]) : undefined
}

/**
 * How many steps a plan has: the items of its Steps section. Numbered
 * headings (`### Step 1. Title`, `### 1. Title`) win when there are any, so
 * a numbered list inside a step isn't counted. Otherwise the top-level
 * numbered list (`1. **Title**`, `1. Title`, `1) Title`).
 */
export function countSteps(plan: string): number {
  const section = plan.match(/^## Steps[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)
  if (!section) return 0
  const headed = section[1]!.match(/^###\s+(?:Step\s+)?\d+\b/gim)?.length ?? 0
  if (headed > 0) return headed
  return section[1]!.match(/^\d+[.)]\s+\S/gm)?.length ?? 0
}

/**
 * Feature docs by the day git first added them, newest first, from
 * `git log --diff-filter=A --format=%x01%cs --name-only -- <features dir>`.
 */
export function shippedFrom(log: string): { slug: string; date: string }[] {
  const shipped = new Map<string, string>()
  for (const entry of log.split('\x01')) {
    const [date, ...files] = entry.trim().split('\n')
    for (const file of files) {
      const slug = file.match(/([^/]+)\.md$/)?.[1]
      // The log runs newest first; a doc added twice keeps its latest add.
      if (slug && date && !shipped.has(slug)) shipped.set(slug, date.trim())
    }
  }
  return [...shipped].map(([slug, date]) => ({ slug, date }))
}

/** The bar's segments, in pipeline order, with their share of its width. */
export const SEGMENTS: readonly { stage: Stage; label: string; weight: number }[] = [
  { stage: 'spec', label: 'spec', weight: 1 },
  { stage: 'plan', label: 'plan', weight: 1 },
  { stage: 'plan-review', label: 'review', weight: 1 },
  { stage: 'build', label: 'build', weight: 5 },
  { stage: 'final-review', label: 'final', weight: 1 },
  { stage: 'promote', label: 'promote', weight: 1 },
]

/**
 * How full each segment is for a feature at `stage`: the ones before it
 * full, the build segment by steps done, the rest empty.
 */
export function segmentFill(stage: Stage, steps: number, done: number): number[] {
  const at = SEGMENTS.findIndex(segment => segment.stage === stage)
  return SEGMENTS.map((segment, i) => {
    if (i < at) return 1
    if (i === at && segment.stage === 'build' && steps > 0) return Math.min(1, done / steps)
    return 0
  })
}

/** The share of the whole pipeline a feature has behind it, 0 to 1. */
export function overall(fill: readonly number[]): number {
  const total = SEGMENTS.reduce((sum, segment) => sum + segment.weight, 0)
  return SEGMENTS.reduce((sum, segment, i) => sum + segment.weight * fill[i]!, 0) / total
}

/**
 * Split `width` cells between the segments by weight, largest remainders
 * first, so the widths add up to exactly `width`.
 */
export function segmentWidths(width: number): number[] {
  const total = SEGMENTS.reduce((sum, segment) => sum + segment.weight, 0)
  const exact = SEGMENTS.map(segment => (segment.weight / total) * width)
  const widths = exact.map(Math.floor)
  let left = width - widths.reduce((sum, w) => sum + w, 0)
  const order = exact.map((w, i) => ({ i, rest: w - Math.floor(w) })).sort((a, b) => b.rest - a.rest)
  for (const { i } of order) {
    if (left <= 0) break
    widths[i]! += 1
    left -= 1
  }
  return widths
}

/** A run of bar cells: behind the feature, under way, or still ahead. */
export type Span = { text: string; tone: 'done' | 'current' | 'ahead' }

/**
 * The bar for a feature at `stage`, `width` cells wide, as runs of cells:
 * full cells for the pipeline behind it, the current segment filled as far
 * as it has got, and light cells for what is ahead.
 */
export function barSpans(stage: Stage, steps: number, done: number, width: number): Span[] {
  const fill = segmentFill(stage, steps, done)
  const at = SEGMENTS.findIndex(segment => segment.stage === stage)
  const spans: Span[] = []
  const push = (text: string, tone: Span['tone']) => {
    if (!text) return
    const last = spans.at(-1)
    if (last?.tone === tone) last.text += text
    else spans.push({ text, tone })
  }
  segmentWidths(width).forEach((cells, i) => {
    const full = Math.round(fill[i]! * cells)
    push('█'.repeat(full), i < at ? 'done' : 'current')
    push((i === at ? '▒' : '░').repeat(cells - full), i === at ? 'current' : 'ahead')
  })
  return spans
}
