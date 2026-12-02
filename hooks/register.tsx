import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderElement, RenderInput } from 'claude-code'

import type { Activity, Board, Feature, Gate, PendingReview, Review, Seed, SeedStage, Stage, Vault } from '../types'
import {
  SEGMENTS,
  barSpans,
  countSteps,
  gateOf,
  isSpike,
  overall,
  segmentFill,
  segmentWidths,
  shippedFrom,
  skillAnswer,
  slugFromArgs,
  specSlugOf,
  stepFromArgs,
  verdictOf,
} from './progress'
import type { SkillAnswer, Span } from './progress'
import type { Match } from './vault'
import { filterSeeds, parseStages, slugOf, splitFrontmatter, uncommittedFrom, unwrap } from './vault'

// sdlight's mods for Claude Code. A plugin has one hooks module, and the
// engine follows `$` and `on` only within it, so every mod lives here, each
// in its own section, with its pure helpers in a file of its own:
//
// - Seeds (./vault): the Claude Code side of extensions/seed-counter.ts on
//   Pi, a status line with the seed count, /seeds, and /browse-seeds.
// - Progress (./progress): /progress, a board of the whole workflow, and a
//   progress bar above the prompt for the feature under way.

// ---------------------------------------------------------------- Seeds

const SEEDS_DIR = 'docs/sdlight/seeds'
const SPECS_DIR = 'docs/sdlight/specs'
const FEATURES_DIR = 'docs/sdlight/features'
const PLANS_DIR = 'docs/sdlight/plans'
const DAY_MS = 24 * 60 * 60 * 1000
const PANE = 'sdlight-seeds'
const FILTER = 'filter'
const RANDOM = 'random'
const CONFIRM = 'confirm-brainstorm'
const CANCEL = 'cancel-brainstorm'
const row = (slot: number) => `row-${slot}`
// Most rows the preview takes when stacked under the table. Fixed so the
// pane keeps its height as you move between seeds of different lengths.
const PREVIEW_ROWS = 14
// Table rows the pane asks for when it opens inline above the prompt.
const INLINE_ROWS = 8
// From this many body columns the preview sits beside the table.
const SIDE_BY_SIDE = 110
// Age bands: fresh under two weeks, stale from two months.
const FRESH_DAYS = 14
const STALE_DAYS = 60

const vault = atom({ plugin: 'sdlight', key: 'vault' } as const, {
  seeds: [],
  specs: 0,
  features: 0,
} as Vault)
const filter = atom({ plugin: 'sdlight', key: 'filter' } as const, '')
const offset = atom({ plugin: 'sdlight', key: 'offset' } as const, 0)
const cursor = atom({ plugin: 'sdlight', key: 'cursor' } as const, 0)
const confirming = atom({ plugin: 'sdlight', key: 'confirming' } as const, '')

// The rows are drawn under fixed keys (row-0, row-1, ...) and the list
// scrolls under them, so the focus ring never chases a row that moved. The
// focus hook needs to know how many rows the last drawing had, and where the
// ring is; neither is state a drawing may write, so they live here. A reload
// starts them over, and the next drawing sets them again.
let drawnRows = 0
let pageRows = INLINE_ROWS
let ringAt: string | undefined
// Where the ring was when the confirmation took it, to hand it back on Cancel.
let ringBeforeConfirm: string | undefined

/** The .md files in a vault directory, sorted. [] when it is missing. */
async function markdownFiles($: EngineInterface, dir: string) {
  try {
    const entries = await $.fs.list(dir)
    return entries
      .filter(entry => entry.kind === 'file' && entry.name.endsWith('.md'))
      .sort((a, b) => a.name.localeCompare(b.name))
  } catch {
    return []
  }
}

/**
 * The seed files with uncommitted changes in the working tree, relative to
 * cwd, or null when cwd isn't a git work tree.
 */
async function uncommittedSeeds($: EngineInterface): Promise<string[] | null> {
  try {
    const inside = await $.process.run(['git', 'rev-parse', '--is-inside-work-tree', '--show-prefix'])
    if (inside.exitCode !== 0) return null
    // Porcelain paths start at the repo root; cwd may be a folder below it.
    const prefix = inside.stdout.split('\n')[1]?.trim() ?? ''
    const { exitCode, stdout } = await $.process.run([
      'git', 'status', '--porcelain=v1', '--untracked-files=all', '--', SEEDS_DIR,
    ])
    if (exitCode !== 0) return null
    return uncommittedFrom(stdout)
      .filter(path => path.startsWith(prefix))
      .map(path => path.slice(prefix.length))
  } catch {
    // git missing or not runnable: treat as no work tree.
    return null
  }
}

/** Read every seed with what the vault says about it: git, umbrella, links. */
async function loadVault($: EngineInterface): Promise<Vault> {
  const [seedFiles, specFiles, featureFiles, uncommitted, now] = await Promise.all([
    markdownFiles($, SEEDS_DIR),
    markdownFiles($, SPECS_DIR),
    markdownFiles($, FEATURES_DIR),
    uncommittedSeeds($),
    $.clock.now(),
  ])
  const shipped = new Set(featureFiles.map(file => slugOf(file.name)))
  const pending = new Set(uncommitted ?? [])

  // A stage's umbrella is the spec whose Stages section lists its slug.
  const stageOf = new Map<string, SeedStage>()
  for (const file of specFiles) {
    const stages = parseStages(await $.fs.read(`${SPECS_DIR}/${file.name}`))
    const track = stages.map(slug => ({ slug, isShipped: shipped.has(slug) }))
    stages.forEach((slug, i) =>
      stageOf.set(slug, { umbrella: slugOf(file.name), index: i + 1, stages: track }),
    )
  }

  const seeds = await Promise.all(
    seedFiles.map(async (file): Promise<Seed> => {
      const slug = slugOf(file.name)
      const path = `${SEEDS_DIR}/${file.name}`
      const { fields, body } = splitFrontmatter(await $.fs.read(path))
      const created = fields.get('created')?.[0]
      const since = created ? Date.parse(created) : NaN
      const born = Number.isNaN(since) ? file.mtimeMs : since
      return {
        slug,
        path,
        body,
        created,
        ageDays: Math.max(0, Math.floor((now - born) / DAY_MS)),
        related: fields.get('related') ?? [],
        isUncommitted: pending.has(path),
        stage: stageOf.get(slug),
        words: body.split(/\s+/).filter(Boolean).length,
      }
    }),
  )
  seeds.sort((a, b) => a.ageDays - b.ageDays || a.slug.localeCompare(b.slug))
  return { seeds, specs: specFiles.length, features: featureFiles.length }
}

type SeedStatus =
  | { kind: 'no-seeds' }
  // total: seed files in the vault. uncommitted: cwd-relative paths of
  // seeds not yet committed, or null when cwd isn't a git work tree.
  | { kind: 'ok'; total: number; uncommitted: string[] | null }

async function seedStatus($: EngineInterface): Promise<SeedStatus> {
  const total = (await markdownFiles($, SEEDS_DIR)).length
  if (total === 0) return { kind: 'no-seeds' }
  return { kind: 'ok', total, uncommitted: await uncommittedSeeds($) }
}

function statusText(status: SeedStatus): string | undefined {
  if (status.kind !== 'ok') return undefined // no seeds, show nothing
  const u = status.uncommitted?.length ?? 0
  if (u === 0) return `🌱 seeds: ${status.total}`
  return `🌱 seeds: ${status.total} (${u} uncommitted)`
}

async function refresh($: EngineInterface): Promise<SeedStatus> {
  const status = await seedStatus($)
  $.ui.status(statusText(status)) // undefined clears it
  return status
}

const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n))

/** The window over the filtered seeds: which rows show, and which is selected. */
function windowOf(matches: readonly Match[], at: number, slot: number, rows: number) {
  const start = clamp(at, 0, Math.max(0, matches.length - rows))
  const shown = matches.slice(start, start + rows)
  const selected = clamp(slot, 0, Math.max(0, shown.length - 1))
  return { start, shown, selected, match: shown[selected] }
}

/** The browser's current window, read from state. */
async function currentWindow($: EngineInterface, rows: number) {
  const [{ seeds }, query, at, slot] = await Promise.all([
    read($, vault), read($, filter), read($, offset), read($, cursor),
  ])
  const matches = filterSeeds(seeds, query)
  return { matches, seeds, query, ...windowOf(matches, at, slot, rows) }
}

/**
 * Move the pane's focus ring, best effort: a site not holding the keys
 * refuses, and a surface without a ring (the test kit) has nothing to move.
 */
async function focusOn($: EngineInterface, key: string): Promise<void> {
  try {
    await $.ui.focus({ requestId: PANE, key })
  } catch {
    // Nothing to do: the selection state is already right.
  }
}

/**
 * Ask before brainstorming: the footer turns into a confirmation for the
 * seed, and the ring moves onto its Brainstorm button.
 */
async function askBrainstorm($: EngineInterface, seed: Seed | undefined): Promise<void> {
  if (!seed) return
  ringBeforeConfirm = ringAt
  await update($, confirming, () => seed.slug)
  await focusOn($, CONFIRM)
}

/** Drop the confirmation and hand the ring back where it was. */
async function cancelBrainstorm($: EngineInterface): Promise<void> {
  await update($, confirming, () => '')
  if (ringBeforeConfirm) await focusOn($, ringBeforeConfirm)
}

/** Close the browser and start a brainstorm on the confirmed seed. */
async function brainstorm($: EngineInterface): Promise<void> {
  const slug = await read($, confirming)
  const seed = (await read($, vault)).seeds.find(one => one.slug === slug)
  if (!seed) return
  await update($, confirming, () => '')
  await $.ui.close({ id: PANE })
  // The skill is listed as a slash command, namespaced by the plugin.
  const commands = await $.command.list()
  const command =
    commands.find(c => c.name.endsWith(':sdlc-brainstorm'))?.name ??
    'sdlight:sdlc-brainstorm'
  await $.command.run({ command, args: seed.path })
}

/** Jump the selection to a random seed among those the filter keeps. */
async function pickRandom($: EngineInterface): Promise<void> {
  const { matches } = await currentWindow($, pageRows)
  if (matches.length === 0) return
  const pick = Math.floor(Math.random() * matches.length)
  const start = clamp(pick - Math.floor(pageRows / 2), 0, Math.max(0, matches.length - pageRows))
  await update($, offset, () => start)
  await update($, cursor, () => pick - start)
  await focusOn($, row(pick - start))
}

/** `text` cut or padded to exactly `width` cells. */
function fit(text: string, width: number): string {
  if (width <= 0) return ''
  if (text.length > width) return `${text.slice(0, Math.max(0, width - 1))}…`
  return text.padEnd(width)
}

function age(days: number): string {
  if (days === 0) return 'today'
  if (days < FRESH_DAYS) return `${days}d`
  if (days < STALE_DAYS) return `${Math.floor(days / 7)}w`
  return `${Math.floor(days / 30)}mo`
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** The table's columns for a given width: which show, and how wide. */
function columns(width: number) {
  const mark = 2
  const ageCol = 6
  const rel = width >= 44 ? 5 : 0
  const umbrella = width >= 64 ? Math.min(24, Math.floor(width * 0.3)) : 0
  const slug = Math.max(8, width - mark - ageCol - rel - umbrella)
  return { mark, slug, age: ageCol, rel, umbrella }
}

/**
 * How tall the table and the stacked preview are: the rows the pane's body
 * holds, less the header (4), the filter (1), the table's head and position
 * lines (2) and the footer (1). Never taller than the body: a pane whose
 * content overflows scrolls, and its scrolling takes the arrow keys away
 * from the list. A short pane shrinks the preview before the table.
 */
function layoutOf(e: RenderInput<'Pane'>, isWide: boolean, hasFilter: boolean) {
  const room = e.props.scroll.bodyRows - 7 - (hasFilter ? 1 : 0)
  if (isWide) return { rows: Math.max(3, room), previewRows: Math.max(3, room) + 2 }
  const previewRows = clamp(Math.floor(room * 0.4), 5, PREVIEW_ROWS)
  return { rows: Math.max(3, room - previewRows), previewRows }
}


// ------------------------------------------------------------- Progress

const PROGRESS = 'sdlight-progress'
// Recently shipped features the board lists.
const SHIPPED_ROWS = 5

const board = atom({ plugin: 'sdlight', key: 'board' } as const, {
  seeds: [],
  awaiting: [],
  inFlight: [],
  umbrellas: [],
  shipped: [],
  shippedTotal: 0,
  branch: '',
} as Board)
const activity = atom({ plugin: 'sdlight', key: 'activity' } as const, null as Activity | null)
const reviewing = atom({ plugin: 'sdlight', key: 'reviewing' } as const, {} as Record<string, PendingReview>)

/** A git command's output, or '' when it fails or git is missing. */
async function git($: EngineInterface, args: string[]): Promise<string> {
  try {
    const { exitCode, stdout } = await $.process.run(['git', ...args])
    return exitCode === 0 ? stdout : ''
  } catch {
    return ''
  }
}

/** Review verdicts are kept across sessions, per project, by feature slug. */
async function reviewsKey($: EngineInterface): Promise<string> {
  return `reviews:${await $.session.cwd()}`
}

async function readReviews($: EngineInterface): Promise<Record<string, Review>> {
  const stored = await $.store.get(await reviewsKey($))
  return (stored ?? {}) as Record<string, Review>
}

/** The commit that added a feature's spec, or '' when none did. */
async function specCommit($: EngineInterface, slug: string): Promise<string> {
  return (await git($, ['log', '-1', '--format=%H', '--diff-filter=A', 'HEAD', '--', `${SPECS_DIR}/${slug}.md`])).trim()
}

async function saveReview($: EngineInterface, slug: string, review: Review): Promise<void> {
  const key = await reviewsKey($)
  const stored = ((await $.store.get(key)) ?? {}) as Record<string, Review>
  await $.store.set(key, { ...stored, [slug]: review })
}

/**
 * Where a planned feature stands. Its plan is committed only once plan
 * review passes, so an uncommitted plan is still in review. After that,
 * each code commit is a step. Only the branch's own commits count: merges
 * and what they bring in from another branch don't, and neither do
 * commits that touch only the vault or are typed docs(sdlight). A fix
 * after a failed step review counts too, and so do the commits of another
 * feature built on the same branch, so `done` is an estimate, capped at
 * the plan's steps.
 */
async function featureOf($: EngineInterface, slug: string, stored?: Review): Promise<Feature> {
  // A verdict kept for an earlier feature of this name is not this one's.
  const review = stored && stored.spec === (await specCommit($, slug)) ? stored : undefined
  const plan = `${PLANS_DIR}/${slug}.md`
  const steps = countSteps(await $.fs.read(plan))
  const added = (await git($, ['log', '-1', '--format=%H', '--diff-filter=A', 'HEAD', '--', plan])).trim()
  if (!added) return { slug, stage: 'plan-review', steps, done: 0, review }
  const commits = Number(
    (await git($, [
      'rev-list', '--count', '--first-parent', '--no-merges',
      '--invert-grep', '--grep=^docs[(]sdlight[)]',
      `${added}..HEAD`, '--', '.', ':(exclude)docs/sdlight',
    ])).trim(),
  )
  const done = Math.min(steps, Number.isFinite(commits) ? commits : 0)
  const isApproved = review?.gate === 'final-review' && review.verdict === 'PASS'
  const stage: Stage = isApproved ? 'promote' : steps > 0 && done >= steps ? 'final-review' : 'build'
  return { slug, stage, steps, done, review }
}

/** The whole workflow as the current checkout and its history hold it. */
async function loadBoard($: EngineInterface): Promise<Board> {
  const [seedFiles, specFiles, planFiles, featureFiles, branch, log, reviews] = await Promise.all([
    markdownFiles($, SEEDS_DIR),
    markdownFiles($, SPECS_DIR),
    markdownFiles($, PLANS_DIR),
    markdownFiles($, FEATURES_DIR),
    git($, ['branch', '--show-current']),
    git($, ['log', '--diff-filter=A', '--format=%x01%cs', '--name-only', 'HEAD', '--', FEATURES_DIR]),
    readReviews($),
  ])
  const shippedSlugs = new Set(featureFiles.map(file => slugOf(file.name)))
  const planned = new Set(planFiles.map(file => slugOf(file.name)))
  const result: Board = {
    seeds: seedFiles.map(file => slugOf(file.name)),
    awaiting: [],
    inFlight: [],
    umbrellas: [],
    shipped: shippedFrom(log).filter(one => shippedSlugs.has(one.slug)).slice(0, SHIPPED_ROWS),
    shippedTotal: featureFiles.length,
    branch: branch.trim(),
  }
  for (const file of specFiles) {
    const slug = slugOf(file.name)
    const stages = parseStages(await $.fs.read(`${SPECS_DIR}/${file.name}`))
    if (stages.length > 0) {
      result.umbrellas.push({
        slug,
        stages: stages.map(stage => ({ slug: stage, isShipped: shippedSlugs.has(stage) })),
      })
    } else if (planned.has(slug)) {
      result.inFlight.push(await featureOf($, slug, reviews[slug]))
    } else {
      result.awaiting.push(slug)
    }
  }
  return result
}

/** Whether the checkout's vault holds a feature: a spec, and no feature doc. */
const holds = (current: Board, slug: string) =>
  current.inFlight.some(one => one.slug === slug) || current.awaiting.includes(slug)

/**
 * Whether the feature this session last ran a skill on is still under way:
 * the checkout's vault holds it, or a brainstorm on its seed is still on
 * the branch it started on, with no spec yet. A feature promoted by hand,
 * left behind by a switch to another branch, or a brainstorm whose seed
 * is gone without a spec of its name, drops out here.
 */
function isUnderWay(current: Board, act: Activity): boolean {
  if (holds(current, act.slug)) return true
  return (
    act.gate === 'brainstorm' &&
    act.branch === current.branch &&
    current.seeds.includes(act.slug) &&
    !current.umbrellas.some(one => one.slug === act.slug) &&
    !current.shipped.some(one => one.slug === act.slug)
  )
}

/**
 * Read the board again. Forget a feature that is no longer under way, and
 * follow one the vault still holds onto the branch it is now on, as when a
 * spec is committed on a new branch.
 */
async function refreshBoard($: EngineInterface): Promise<Board> {
  const loaded = await loadBoard($)
  await update($, board, () => loaded)
  await update($, activity, act =>
    !act || !isUnderWay(loaded, act) ? null
    : act.branch === loaded.branch ? act
    : { ...act, branch: loaded.branch },
  )
  return loaded
}

/** Keep the verdict a review answered, if it led with one. */
async function keepVerdict($: EngineInterface, review: PendingReview, text: string): Promise<void> {
  const verdict = verdictOf(text)
  if (!verdict || !review.gate.endsWith('-review')) return
  await saveReview($, review.slug, {
    gate: review.gate,
    verdict,
    ...(review.gate === 'step-review' ? { step: review.step } : {}),
    spec: await specCommit($, review.slug),
  })
}

/**
 * Note that a pipeline skill started on a feature, and what it answered.
 * The feature is the one its arguments name, else the one this session was
 * already on, else the one whose branch is checked out. `answer` reads what
 * the call answered; a review in the background stays running until its
 * agent stops.
 */
async function trackSkill<R>(
  $: EngineInterface,
  gate: Gate,
  args: string,
  run: () => Promise<R>,
  answer: (ran: R) => SkillAnswer,
): Promise<R> {
  // Fresh, so a slug written or a branch switched to since the turn began
  // is known.
  const current = await refreshBoard($)
  const known = [
    ...current.awaiting,
    ...current.inFlight.map(one => one.slug),
    ...current.umbrellas.map(one => one.slug),
  ]
  // A brainstorm starts something new, so it never inherits a feature.
  const slug =
    slugFromArgs(args, known) ??
    (gate === 'brainstorm' ? undefined : (await read($, activity))?.slug) ??
    (gate === 'brainstorm' ? undefined : current.inFlight.find(one => one.slug === current.branch)?.slug)
  if (!slug) {
    if (gate === 'brainstorm') await update($, activity, () => null)
    return run()
  }
  const { branch } = current
  await update($, activity, () => ({ slug, gate, isRunning: true, branch }))
  const ran = await run()
  const review: PendingReview = { slug, gate, ...(gate === 'step-review' ? { step: stepFromArgs(args) } : {}) }
  const answered = answer(ran)
  if (answered.kind === 'answered') await keepVerdict($, review, answered.text)
  if (answered.kind === 'background') {
    await update($, reviewing, all => ({ ...all, [answered.agentId]: review }))
  }
  // Promote runs inline, so its call returns before anything is promoted.
  // The feature stays on the band until the vault shows it shipped.
  const isRunning = answered.kind === 'background'
  await update($, activity, () => ({ slug, gate, isRunning, branch }))
  await refreshBoard($)
  return ran
}

/** End a brainstorm this session is on; any other activity stays. */
async function endBrainstorm($: EngineInterface): Promise<void> {
  await update($, activity, act => (act?.gate === 'brainstorm' ? null : act))
}

/**
 * A brainstorm that writes a new spec under another name than its seed's
 * goes on as that spec.
 */
async function followNewSpec($: EngineInterface, before: Board, path: string): Promise<void> {
  const slug = specSlugOf(path)
  if (!slug || holds(before, slug) || before.umbrellas.some(one => one.slug === slug)) return
  await update($, activity, act => (act?.gate === 'brainstorm' && act.slug !== slug ? { ...act, slug } : act))
}

/**
 * The feature the band shows: the checked-out branch's when it is in
 * flight, else this session's while the vault says it is under way.
 */
function activeFeature(current: Board, act: Activity | null): (Feature & { gate?: Gate; isRunning?: boolean }) | undefined {
  const checkedOut = current.inFlight.find(one => one.slug === current.branch)
  if (!act || !isUnderWay(current, act) || (checkedOut && checkedOut.slug !== act.slug)) return checkedOut
  const planned = current.inFlight.find(one => one.slug === act.slug)
  if (planned) return { ...planned, gate: act.gate, isRunning: act.isRunning }
  // A spec with no plan waits for one; otherwise the brainstorm writes it.
  const stage: Stage = current.awaiting.includes(act.slug) ? 'plan' : 'spec'
  return { slug: act.slug, stage, steps: 0, done: 0, gate: act.gate, isRunning: act.isRunning }
}

/** What a feature is doing now, in a few words. */
function stageText(feature: Feature & { gate?: Gate; isRunning?: boolean }): string {
  const { stage, steps, done, gate, isRunning } = feature
  // A plan whose steps can't be counted has steps 0: say less, not "0 of 0".
  if (isRunning && gate === 'step-review') return steps > 0 ? `reviewing step ${Math.min(done + 1, steps)}` : 'reviewing a step'
  if (isRunning && gate === 'plan-review') return 'reviewing the plan'
  if (isRunning && gate === 'final-review') return 'final review'
  switch (stage) {
    case 'spec': return 'brainstorming the spec'
    case 'plan': return gate === 'plan' ? 'writing the plan' : 'awaiting a plan'
    case 'plan-review': return 'plan review'
    case 'build': return steps > 0 ? `building, step ${Math.min(done + 1, steps)} of ${steps}` : 'building'
    case 'final-review': return 'final review'
    case 'promote': return 'promoting'
  }
}

/** A review as a short chip: what it reviewed and what it said. */
function reviewText(review: Review): string {
  const what = review.gate === 'step-review'
    ? review.step ? `step ${review.step}` : 'step'
    : review.gate === 'plan-review' ? 'plan' : 'final'
  return `${what} ${review.verdict}`
}

const verdictColor = (review?: Review) =>
  !review ? undefined
  : review.verdict === 'PASS' ? 'success'
  : review.verdict === 'HOLD' ? 'warning'
  : 'error'

/** The color of the segment under way: red after a failed review. */
const currentColor = (feature: Feature) =>
  feature.review && feature.review.verdict !== 'PASS' && feature.stage !== 'promote'
    ? verdictColor(feature.review)!
    : 'claude'

const spanColor = (span: Span, current: string) =>
  span.tone === 'done' ? 'success' : span.tone === 'current' ? current : undefined

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'seeds',
      description: 'Show the seed vault and any uncommitted seeds (docs/sdlight/seeds/)',
    })
    await $.command.register({
      name: 'browse-seeds',
      description: 'Browse and filter seeds, and take one to brainstorming',
    })
    await $.command.register({
      name: 'progress',
      description: 'Show the sdlight workflow: what is in flight, awaiting a plan, and shipped',
    })
    const started = await next(e)
    await refresh($)
    await refreshBoard($)
    return started
  })

  // Keep the count and the board current after each turn, since the agent
  // (or a skill) may have just written a seed, a spec, a plan or a commit.
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    await refresh($)
    await refreshBoard($)
    return done
  })

  on('command.run', { command: 'seeds' }, async $ => {
    const status = await refresh($)
    if (status.kind === 'no-seeds') return { text: 'No seeds yet. 🌱' }
    const uncommitted = status.uncommitted ?? []
    if (uncommitted.length === 0) {
      return { text: `${status.total} seed(s), all committed. 🌱` }
    }
    const list = uncommitted
      .map(f => `  • ${f.replace(`${SEEDS_DIR}/`, '')}`)
      .join('\n')
    return {
      text: `${status.total} seed(s), ${uncommitted.length} uncommitted, commit them to keep them:\n${list}`,
    }
  })

  on('command.run', { command: 'browse-seeds' }, async $ => {
    const loaded = await loadVault($)
    if (loaded.seeds.length === 0) return { text: 'No seeds to browse.' }
    await update($, vault, () => loaded)
    await update($, filter, () => '')
    await update($, offset, () => 0)
    await update($, cursor, () => 0)
    await update($, confirming, () => '')
    ringAt = FILTER
    await $.ui.open({
      id: PANE,
      title: 'Seeds',
      focus: true,
      closeOnEscape: true,
      holdToasts: true,
      // Header, filter, table, preview and footer when inline.
      rows: 4 + 1 + 1 + INLINE_ROWS + 1 + PREVIEW_ROWS + 1,
    })
    return {}
  })

  // The ring walks the filter, the rows and the footer (or the confirmation
  // in its place). Moving past the
  // last row scrolls the list instead while there are seeds below it, and
  // moving above the first row scrolls it back while there are seeds above.
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const target = e.element
    if (e.origin.kind === 'person' && ringAt?.startsWith('row-')) {
      const { matches, start } = await currentWindow($, pageRows)
      const slot = Number(ringAt.slice('row-'.length))
      const afterRows = (await read($, confirming)) ? CONFIRM : RANDOM
      if (target === afterRows && slot === drawnRows - 1 && start + drawnRows < matches.length) {
        await update($, offset, () => start + 1)
        return { deny: 'scrolled the list down' }
      }
      if (target === FILTER && slot === 0 && start > 0) {
        await update($, offset, () => start - 1)
        return { deny: 'scrolled the list up' }
      }
    }
    const moved = await next(e)
    if (moved.deny === undefined) {
      ringAt = target
      if (target?.startsWith('row-')) {
        const slot = Number(target.slice('row-'.length))
        await update($, cursor, () => slot)
      }
    }
    return moved
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const elements = $.ui.resolve(e)
    const { Box, Text, Button, Markdown } = elements
    // Mobile draws no text field, so it browses without the filter.
    const Input = 'Input' in elements ? elements.Input : undefined
    const width = e.props.bodyColumns
    const isWide = width >= SIDE_BY_SIDE
    const { rows, previewRows } = layoutOf(e, isWide, Input !== undefined)
    const { matches, seeds, query, start, shown, selected, match } = await currentWindow($, rows)
    const { specs, features } = await read($, vault)
    pageRows = rows
    drawnRows = shown.length
    const seed = match?.seed
    const bySlug = new Set(seeds.map(one => one.slug))

    const tableWidth = isWide ? Math.floor(width * 0.55) : width
    const previewWidth = isWide ? width - tableWidth - 1 : width

    // Header: the vault at a glance.
    const uncommitted = seeds.filter(one => one.isUncommitted).length
    const staged = seeds.filter(one => one.stage).length
    const links = new Set(
      seeds.flatMap(one =>
        one.related.filter(other => bySlug.has(other)).map(other =>
          [one.slug, other].sort().join(' '),
        ),
      ),
    ).size
    const fresh = seeds.filter(one => one.ageDays < FRESH_DAYS).length
    const stale = seeds.filter(one => one.ageDays >= STALE_DAYS).length
    const aging = seeds.length - fresh - stale
    const barWidth = clamp(width - 40, 10, 40)
    const share = (n: number) => (n === 0 ? 0 : Math.max(1, Math.round((n / seeds.length) * barWidth)))
    const header = (
      <Box flexDirection="column" borderStyle="round" borderColor="claude" paddingX={1}>
        {/* Two lines that cut rather than wrap, so the layout's count holds. */}
        <Text wrap="truncate-end">
          <Text bold color="claude">🌱 Seed vault</Text>{'  '}
          <Text bold>{plural(seeds.length, 'seed')}</Text>{'  '}
          {uncommitted > 0
            ? <Text color="warning">● {uncommitted} uncommitted</Text>
            : <Text color="success">all committed</Text>}{'  '}
          {staged > 0 ? <Text color="suggestion">{plural(staged, 'umbrella stage')}{'  '}</Text> : ''}
          <Text dimColor>{plural(links, 'related link')}  {plural(specs, 'spec')} open · {features} shipped</Text>
        </Text>
        <Text wrap="truncate-end">
          <Text color="success">{'█'.repeat(share(fresh))}</Text>
          <Text color="warning">{'█'.repeat(share(aging))}</Text>
          <Text color="error">{'█'.repeat(share(stale))}</Text>
          {'  '}
          <Text dimColor>
            <Text color="success">■</Text> fresh {fresh}  <Text color="warning">■</Text> aging {aging}
            {'  '}<Text color="error">■</Text> stale {stale}
          </Text>
        </Text>
      </Box>
    )

    const filterRow = Input && (
      <Box flexDirection="row" gap={2} paddingX={1}>
        <Box flexGrow={1}>
          <Input
            key={FILTER}
            label="filter"
            placeholder="fuzzy match slugs, or words in the seed"
            submitLabel="brainstorm"
            autoFocus
            onInput={(value: string) => {
              void update($, confirming, () => '')
              void update($, filter, () => value)
              void update($, offset, () => 0)
              void update($, cursor, () => 0)
            }}
            onSubmit={() => void askBrainstorm($, match?.seed)}
          />
        </Box>
        <Text dimColor>
          {query ? `${matches.length} of ${seeds.length}` : plural(seeds.length, 'seed')}
        </Text>
      </Box>
    )

    // Table: fixed row slots over a scrolling window of the filtered seeds.
    const col = columns(tableWidth - 2)
    const slugCell = (one: Match) => {
      const text = fit(one.seed.slug, col.slug - 1)
      if (one.hits.length === 0) return [text]
      const hits = new Set(one.hits)
      const parts: (string | RenderElement)[] = []
      let run = ''
      let isHit = false
      const flush = () => {
        if (run) parts.push(isHit ? <Text bold color="claude">{run}</Text> : run)
        run = ''
      }
      ;[...text].forEach((char, i) => {
        const hit = hits.has(i) && !(char === '…' && i === text.length - 1)
        if (hit !== isHit) flush()
        isHit = hit
        run += char
      })
      flush()
      return parts
    }
    const table = (
      <Box flexDirection="column" width={tableWidth} paddingX={1}>
        <Text dimColor bold>
          {fit('', col.mark)}
          {fit('SEED', col.slug)}
          {fit('AGE', col.age)}
          {col.rel > 0 ? fit('REL', col.rel) : ''}
          {col.umbrella > 0 ? fit('UMBRELLA', col.umbrella) : ''}
        </Text>
        {shown.map((one, slot) => (
          <Button key={row(slot)} plain onPress={() => void askBrainstorm($, one.seed)}>
            {one.seed.isUncommitted
              ? <Text color="warning">{fit('●', col.mark)}</Text>
              : <Text dimColor>{fit(slot === selected ? '▌' : '○', col.mark)}</Text>}
            {slugCell(one)}{' '}
            <Text
              color={one.seed.ageDays >= STALE_DAYS ? 'error' : one.seed.ageDays >= FRESH_DAYS ? 'warning' : undefined}
              dimColor={one.seed.ageDays < FRESH_DAYS}
            >
              {fit(age(one.seed.ageDays), col.age)}
            </Text>
            {col.rel > 0
              ? <Text dimColor={one.seed.related.length === 0}>
                  {fit(one.seed.related.length === 0 ? '-' : String(one.seed.related.length), col.rel)}
                </Text>
              : ''}
            {col.umbrella > 0
              ? <Text color="suggestion">
                  {fit(one.seed.stage ? `${one.seed.stage.umbrella} ${one.seed.stage.index}/${one.seed.stage.stages.length}` : '', col.umbrella)}
                </Text>
              : ''}
          </Button>
        ))}
        {shown.length === 0 && <Text dimColor>No seed matches "{query}".</Text>}
        {Array.from({ length: Math.max(0, rows - Math.max(1, shown.length)) }, () => <Text> </Text>)}
        <Text dimColor>
          {matches.length > shown.length
            ? `${start + 1}-${start + shown.length} of ${matches.length}${start + shown.length < matches.length ? ', more below' : ''}`
            : ' '}
        </Text>
      </Box>
    )

    // Preview: the selected seed as a card.
    const stage = seed?.stage
    const behind = stage?.stages.slice(0, stage.index - 1).filter(one => !one.isShipped).length ?? 0
    const preview = (
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor="subtle"
        paddingX={1}
        width={previewWidth}
        height={previewRows}
        overflow="hidden"
      >
        {seed
          ? (
            <Box flexDirection="column">
              <Box flexDirection="row" gap={2}>
                <Text bold color="claude">{seed.slug}</Text>
                {seed.isUncommitted
                  ? <Text color="warning">● uncommitted</Text>
                  : <Text dimColor>○ committed</Text>}
              </Box>
              <Text dimColor>
                {seed.created ? `created ${seed.created}` : 'no created date'} · {age(seed.ageDays)} · {plural(seed.words, 'word')}
              </Text>
              {stage && (
                <Box flexDirection="column" marginTop={1}>
                  <Text>
                    <Text color="suggestion">stage {stage.index} of {stage.stages.length}</Text>
                    <Text dimColor> in umbrella </Text>
                    <Text bold>{stage.umbrella}</Text>
                  </Text>
                  <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
                    {stage.stages.map((one, i) =>
                      one.slug === seed.slug
                        ? <Text bold color="claude">● {one.slug}</Text>
                        : one.isShipped
                          ? <Text color="success">✓ {one.slug}</Text>
                          : <Text dimColor>{i + 1}. {one.slug}</Text>,
                    )}
                  </Box>
                  {behind > 0 && (
                    <Text color="warning">{plural(behind, 'earlier stage')} not shipped yet</Text>
                  )}
                </Box>
              )}
              {seed.related.length > 0 && (
                <Box flexDirection="row" flexWrap="wrap" columnGap={1} marginTop={1}>
                  <Text dimColor>related</Text>
                  {seed.related.map(other =>
                    bySlug.has(other)
                      ? <Text color="suggestion">{other}</Text>
                      : <Text dimColor strikethrough>{other}</Text>,
                  )}
                </Box>
              )}
              <Text dimColor>{'─'.repeat(Math.max(0, previewWidth - 4))}</Text>
              <Markdown text={unwrap(seed.body) || '_(empty seed)_'} />
            </Box>
          )
          : <Text dimColor>Nothing to preview.</Text>}
      </Box>
    )

    const asking = await read($, confirming)
    const footer = asking ? (
      <Box flexDirection="row" gap={2} paddingX={1}>
        <Text>
          <Text color="warning">●</Text> Start brainstorming <Text bold color="claude">{asking}</Text>?
        </Text>
        <Button key={CONFIRM} variant="primary" onPress={() => void brainstorm($)}>
          Brainstorm
        </Button>
        <Button key={CANCEL} onPress={() => void cancelBrainstorm($)}>
          Cancel
        </Button>
      </Box>
    ) : (
      <Box flexDirection="row" gap={2} paddingX={1}>
        <Text dimColor>type to filter · up/down move · enter choose · esc close</Text>
        <Button key={RANDOM} plain dimColor onPress={() => void pickRandom($)}>
          random
        </Button>
      </Box>
    )

    return (
      <Box flexDirection="column">
        {header}
        {filterRow}
        <Box flexDirection={isWide ? 'row' : 'column'} gap={isWide ? 1 : 0}>
          {table}
          {preview}
        </Box>
        {footer}
      </Box>
    )
  })


  // ----------------------------------------------------------- Progress

  // Pipeline skills the model calls: note what runs on which feature, and
  // keep the verdict a review answers. A hook that fails passes the call on.
  on('tool.call', { tool: 'Skill' }, async ($, e, next) => {
    // A brainstorm that hands off to a spike stops there, with no spec.
    if (isSpike(e.skill)) await endBrainstorm($)
    const gate = gateOf(e.skill)
    if (!gate) return next(e)
    return trackSkill($, gate, e.args ?? '', () => next(e), ran =>
      skillAnswer(ran.isError || ran.deny !== undefined ? undefined : ran.result))
  }).catch(($, e, next) => next(e))

  // A review in the background answers when its agent stops.
  on('classic.SubagentStop', async ($, e, next) => {
    const done = await next(e)
    const review = (await read($, reviewing))[e.agent_id]
    if (!review) return done
    await update($, reviewing, ({ [e.agent_id]: _, ...rest }) => rest)
    await keepVerdict($, review, e.last_assistant_message ?? '')
    await update($, activity, act =>
      act && act.slug === review.slug && act.gate === review.gate ? { ...act, isRunning: false } : act,
    )
    await refreshBoard($)
    return done
  }).catch(($, e, next) => next(e))

  // Commits, branch switches and vault edits move the band mid-turn: read
  // the board again after each, rather than waiting for the turn to end.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    if (/\bgit\b|docs\/sdlight\//.test(e.command)) await refreshBoard($)
    return ran
  }).catch(($, e, next) => next(e))

  // A brainstorm writes only into the vault: editing anything else means
  // the session has moved on from it.
  on('tool.call', { tool: ['Write', 'Edit'] }, async ($, e, next) => {
    const before = await read($, board)
    const ran = await next(e)
    if (e.tool !== 'Write' && e.tool !== 'Edit') return ran
    if (!e.file_path.includes('docs/sdlight/')) {
      await endBrainstorm($)
    } else {
      await followNewSpec($, before, e.file_path)
      await refreshBoard($)
    }
    return ran
  }).catch(($, e, next) => next(e))

  // The same skills typed as slash commands (/sdlight:sdlc-plan <slug>).
  on('command.run', async ($, e, next) => {
    if (isSpike(e.command)) await endBrainstorm($)
    const gate = gateOf(e.command)
    if (!gate) return next(e)
    // What a typed command prints is no review's answer: no verdict here.
    return trackSkill($, gate, e.args, () => next(e), () => ({ kind: 'none' }))
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'progress' }, async $ => {
    await refreshBoard($)
    await $.ui.open({ id: PROGRESS, title: 'Progress' })
    return {}
  })

  // The progress bar above the prompt, while a feature is under way.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const feature = activeFeature(await read($, board), await read($, activity))
    if (!feature) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    // Never wider than the slot, however narrow.
    const width = Math.max(1, e.props.bodyColumns - 1)
    const percent = Math.round(overall(segmentFill(feature.stage, feature.steps, feature.done)) * 100)
    const current = currentColor(feature)
    const at = SEGMENTS.findIndex(segment => segment.stage === feature.stage)
    const widths = segmentWidths(width)
    return (
      <Box flexDirection="column" width={width}>
        <Box flexDirection="row" justifyContent="space-between">
          <Text wrap="truncate-end">
            <Text bold color="claude">sdlight</Text>{'  '}
            <Text bold>{feature.slug}</Text>{'  '}
            <Text dimColor>{stageText(feature)}</Text>
            {feature.review
              ? <Text color={verdictColor(feature.review)}>{'  '}{reviewText(feature.review)}</Text>
              : ''}
          </Text>
          <Text bold color={current}>{percent}%</Text>
        </Box>
        {e.props.maxRows >= 2 && (
          <Text>
            {barSpans(feature.stage, feature.steps, feature.done, width).map(span => (
              <Text color={spanColor(span, current)} dimColor={span.tone === 'ahead'}>{span.text}</Text>
            ))}
          </Text>
        )}
        {e.props.maxRows >= 3 && (
          <Text>
            {SEGMENTS.map((segment, i) => (
              <Text
                bold={i === at}
                color={i < at ? 'success' : i === at ? current : undefined}
                dimColor={i > at}
              >
                {fit(segment.label, widths[i]!)}
              </Text>
            ))}
          </Text>
        )}
      </Box>
    )
  })

  // The board: everything in the workflow, by where it stands.
  on('ui.render', { component: 'Pane', requestId: PROGRESS }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const current = await read($, board)
    const act = await read($, activity)
    const active = activeFeature(current, act)
    const width = e.props.bodyColumns
    const slugs = [
      ...current.inFlight.map(one => one.slug),
      ...current.umbrellas.map(one => one.slug),
      ...current.awaiting,
      ...current.shipped.map(one => one.slug),
    ]
    const nameWidth = clamp(Math.max(0, ...slugs.map(slug => slug.length)) + 2, 14, Math.floor(width * 0.4))
    const barWidth = clamp(width - nameWidth - 34, 10, 30)
    const title = (text: string) => <Text bold dimColor>{text}</Text>

    const inFlight = current.inFlight.map(one => {
      const feature = active?.slug === one.slug ? active : one
      const color = currentColor(feature)
      return (
        <Box flexDirection="row" gap={1}>
          <Text bold={feature === active} color={feature === active ? 'claude' : undefined}>
            {fit(feature.slug, nameWidth)}
          </Text>
          <Text>
            {barSpans(feature.stage, feature.steps, feature.done, barWidth).map(span => (
              <Text color={spanColor(span, color)} dimColor={span.tone === 'ahead'}>{span.text}</Text>
            ))}
          </Text>
          <Text dimColor>{stageText(feature)}</Text>
          {feature.review && <Text color={verdictColor(feature.review)}>{reviewText(feature.review)}</Text>}
        </Box>
      )
    })

    const umbrellas = current.umbrellas.map(umbrella => {
      const shippedCount = umbrella.stages.filter(stage => stage.isShipped).length
      const nextStage = umbrella.stages.find(stage => !stage.isShipped)
      return (
        <Box flexDirection="column">
          <Box flexDirection="row" gap={1}>
            <Text>{fit(umbrella.slug, nameWidth)}</Text>
            <Text color="suggestion">{shippedCount} of {umbrella.stages.length} stages shipped</Text>
            {nextStage && <Text dimColor>next {nextStage.slug}</Text>}
          </Box>
          <Box flexDirection="row" flexWrap="wrap" columnGap={2} paddingLeft={2}>
            {umbrella.stages.map((stage, i) =>
              stage.isShipped
                ? <Text color="success">✓ {stage.slug}</Text>
                : stage === nextStage
                  ? <Text color="claude">● {stage.slug}</Text>
                  : <Text dimColor>{i + 1}. {stage.slug}</Text>,
            )}
          </Box>
        </Box>
      )
    })

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column" borderStyle="round" borderColor="claude" paddingX={1}>
          <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
            <Text bold color="claude">sdlight progress</Text>
            {current.branch && <Text dimColor>on {current.branch}</Text>}
          </Box>
          <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
            <Text>{plural(current.seeds.length, 'seed')}</Text>
            <Text color={current.awaiting.length > 0 ? 'warning' : undefined} dimColor={current.awaiting.length === 0}>
              {current.awaiting.length} awaiting a plan
            </Text>
            <Text color={current.inFlight.length > 0 ? 'claude' : undefined} dimColor={current.inFlight.length === 0}>
              {current.inFlight.length} in flight
            </Text>
            {current.umbrellas.length > 0 && <Text color="suggestion">{plural(current.umbrellas.length, 'umbrella')}</Text>}
            <Text color="success">{current.shippedTotal} shipped</Text>
          </Box>
        </Box>
        <Box flexDirection="column">
          {title('IN FLIGHT')}
          {inFlight.length > 0 ? inFlight : <Text dimColor>Nothing in flight. Plan a spec to start one.</Text>}
        </Box>
        {umbrellas.length > 0 && (
          <Box flexDirection="column">
            {title('UMBRELLAS')}
            {umbrellas}
          </Box>
        )}
        {current.awaiting.length > 0 && (
          <Box flexDirection="column">
            {title('AWAITING A PLAN')}
            {current.awaiting.map(slug => (
              <Box flexDirection="row" gap={1}>
                <Text>{fit(slug, nameWidth)}</Text>
                <Text dimColor>spec ready, say "plan {slug}"</Text>
              </Box>
            ))}
          </Box>
        )}
        {current.shipped.length > 0 && (
          <Box flexDirection="column">
            {title('RECENTLY SHIPPED')}
            {current.shipped.map(one => (
              <Box flexDirection="row" gap={1}>
                <Text color="success">✓</Text>
                <Text>{fit(one.slug, nameWidth)}</Text>
                <Text dimColor>{one.date}</Text>
              </Box>
            ))}
          </Box>
        )}
      </Box>
    )
  })
}
