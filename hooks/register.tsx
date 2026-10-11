import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Seed, SeedStage, Vault } from '../types'

// The Claude Code side of what extensions/seed-counter.ts does on Pi: a
// status line with the seed count, /seeds, and /browse-seeds.

const SEEDS_DIR = 'docs/sdlight/seeds'
const SPECS_DIR = 'docs/sdlight/specs'
const FEATURES_DIR = 'docs/sdlight/features'
const PANE = 'sdlight-seeds'
// Table rows and preview rows the pane always occupies. Fixed so it keeps a
// constant height as you move between seeds of different lengths.
const LIST_ROWS = 10
const PREVIEW_ROWS = 14
// From this many body columns the preview sits beside the table.
const SIDE_BY_SIDE = 110
// Age bands for the freshness bar: fresh under two weeks, stale from two months.
const FRESH_DAYS = 14
const STALE_DAYS = 60
const DAY_MS = 24 * 60 * 60 * 1000

const vault = atom({ plugin: 'sdlight', key: 'vault' } as const, {
  seeds: [],
  specs: 0,
  features: 0,
} as Vault)
const highlight = atom({ plugin: 'sdlight', key: 'highlight' } as const, '')

type SeedStatus =
  | { kind: 'no-seeds' }
  // total: seed files in the vault. uncommitted: repo-relative paths of
  // seeds not yet committed, or null when cwd isn't a git work tree.
  | { kind: 'ok'; total: number; uncommitted: string[] | null }

/** Split a leading YAML frontmatter block (--- ... ---) from the rest. */
function splitFrontmatter(content: string): { fields: Map<string, string[]>; body: string } {
  const fields = new Map<string, string[]>()
  const match = content.match(/^---\n([\s\S]*?)\n---\n?/)
  if (!match) return { fields, body: content.trim() }
  // Enough YAML for seed frontmatter: `key: value`, `key: [a, b]`, and
  // `key:` followed by `- item` lines.
  let current: string | undefined
  for (const line of match[1]!.split('\n')) {
    const item = line.match(/^\s+-\s+(.+)$/)
    if (item && current) {
      fields.get(current)!.push(item[1]!.trim())
      continue
    }
    const pair = line.match(/^([\w-]+):\s*(.*)$/)
    if (!pair) continue
    current = pair[1]!
    const value = pair[2]!.trim()
    const list = value.match(/^\[(.*)\]$/)
    fields.set(
      current,
      list
        ? list[1]!.split(',').map(v => v.trim()).filter(Boolean)
        : value ? [value] : [],
    )
  }
  return { fields, body: content.slice(match[0].length).trim() }
}

/** The slugs an umbrella spec's Stages section lists, in order. */
function parseStages(spec: string): string[] {
  const section = spec.match(/^## Stages[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)
  if (!section) return []
  const slugs: string[] = []
  for (const line of section[1]!.split('\n')) {
    const item = line.match(/^\s*\d+\.\s+`?([\w.-]+)`?/)
    if (item) slugs.push(item[1]!)
  }
  return slugs
}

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

const slugOf = (name: string) => name.slice(0, -'.md'.length)

/**
 * The seed files that have uncommitted changes in the working tree (new,
 * untracked, staged, or modified), or null when cwd isn't a git work tree.
 * Deletions are not counted.
 */
async function uncommittedSeeds($: EngineInterface): Promise<string[] | null> {
  try {
    const inside = await $.process.run(['git', 'rev-parse', '--is-inside-work-tree'])
    if (inside.exitCode !== 0) return null
    const { exitCode, stdout } = await $.process.run([
      'git', 'status', '--porcelain=v1', '--untracked-files=all', '--', SEEDS_DIR,
    ])
    if (exitCode !== 0) return null

    const files = new Set<string>()
    for (const line of stdout.split('\n')) {
      if (!line.trim()) continue
      // Format: "XY <path>" where XY is a two-char status code.
      const index = line[0]
      const worktree = line[1]
      let path = line.slice(3).trim()
      // Renames render as "old -> new"; keep the new path.
      const arrow = path.indexOf(' -> ')
      if (arrow !== -1) path = path.slice(arrow + 4)
      // Strip surrounding quotes git adds for paths with special chars.
      if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1)
      if (!path.endsWith('.md')) continue
      // Skip pure deletions: the seed is gone, not pending.
      if (index === 'D' || worktree === 'D') continue
      files.add(path)
    }
    return [...files].sort()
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

/** Close the browser and start a brainstorm on the chosen seed. */
async function brainstorm($: EngineInterface, seed: Seed): Promise<void> {
  await $.ui.close({ id: PANE })
  // The skill is listed as a slash command, namespaced by the plugin.
  const commands = await $.command.list()
  const command =
    commands.find(c => c.name.endsWith(':sdlc-brainstorm'))?.name ??
    'sdlight:sdlc-brainstorm'
  await $.command.run({ command, args: seed.path })
}

/** Jump the selection to a uniformly random seed. Never starts a brainstorm. */
async function pickRandom($: EngineInterface): Promise<void> {
  const { seeds } = await read($, vault)
  const pick = seeds[Math.floor(Math.random() * seeds.length)]
  if (!pick) return
  await update($, highlight, () => pick.slug)
  await $.ui.focus({ requestId: PANE, key: pick.slug })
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

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'seeds',
      description: 'Show the seed vault and any uncommitted seeds (docs/sdlight/seeds/)',
    })
    await $.command.register({
      name: 'browse-seeds',
      description: 'Browse seeds and take one to brainstorming',
    })
    const started = await next(e)
    await refresh($)
    return started
  })

  // Keep the count current after each turn, since the agent (or a skill)
  // may have just written a new seed file.
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    await refresh($)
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
    await update($, highlight, () => loaded.seeds[0]!.slug)
    await $.ui.open({
      id: PANE,
      title: 'Seeds',
      focus: true,
      closeOnEscape: true,
      holdToasts: true,
      // Header, table, preview and footer when stacked.
      rows: 5 + LIST_ROWS + 1 + PREVIEW_ROWS + 2,
    })
    return {}
  })

  // The preview follows the focus ring: whichever seed it lands on.
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const moved = await next(e)
    const slug = e.element
    if (moved.deny === undefined && slug !== undefined) {
      const { seeds } = await read($, vault)
      if (seeds.some(seed => seed.slug === slug)) await update($, highlight, () => slug)
    }
    return moved
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Markdown } = $.ui.resolve(e)
    const { seeds, specs, features } = await read($, vault)
    const current = await read($, highlight)
    const index = Math.max(0, seeds.findIndex(seed => seed.slug === current))
    const seed = seeds[index]
    const bySlug = new Set(seeds.map(one => one.slug))

    const width = e.props.bodyColumns
    const isWide = width >= SIDE_BY_SIDE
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
    const barWidth = Math.max(10, Math.min(40, width - 40))
    const share = (n: number) => (n === 0 ? 0 : Math.max(1, Math.round((n / seeds.length) * barWidth)))
    const header = (
      <Box flexDirection="column" borderStyle="round" borderColor="claude" paddingX={1}>
        <Box flexDirection="row" gap={2}>
          <Text bold color="claude">🌱 Seed vault</Text>
          <Text bold>{plural(seeds.length, 'seed')}</Text>
          {uncommitted > 0
            ? <Text color="warning">● {uncommitted} uncommitted</Text>
            : <Text color="success">all committed</Text>}
          {staged > 0 && <Text color="suggestion">{plural(staged, 'umbrella stage')}</Text>}
          <Text dimColor>{plural(links, 'related link')}</Text>
          <Text dimColor>{plural(specs, 'spec')} open · {features} shipped</Text>
        </Box>
        <Box flexDirection="row" gap={2}>
          <Text>
            <Text color="success">{'█'.repeat(share(fresh))}</Text>
            <Text color="warning">{'█'.repeat(share(aging))}</Text>
            <Text color="error">{'█'.repeat(share(stale))}</Text>
          </Text>
          <Text dimColor>
            <Text color="success">■</Text> fresh {fresh}  <Text color="warning">■</Text> aging {aging}
            {'  '}<Text color="error">■</Text> stale {stale}
          </Text>
        </Box>
      </Box>
    )

    // Table: a window of rows that keeps the selection in the middle, so
    // the ring always has a neighbour to move to.
    const col = columns(tableWidth - 2)
    const start = Math.min(
      Math.max(0, index - Math.floor(LIST_ROWS / 2)),
      Math.max(0, seeds.length - LIST_ROWS),
    )
    const shown = seeds.slice(start, start + LIST_ROWS)
    const table = (
      <Box flexDirection="column" width={tableWidth} paddingX={1}>
        <Text dimColor bold>
          {fit('', col.mark)}
          {fit('SEED', col.slug)}
          {fit('AGE', col.age)}
          {col.rel > 0 ? fit('REL', col.rel) : ''}
          {col.umbrella > 0 ? fit('UMBRELLA', col.umbrella) : ''}
        </Text>
        {shown.map(one => (
          <Button
            key={one.slug}
            plain
            autoFocus={one.slug === seed?.slug ? true : undefined}
            onPress={() => void brainstorm($, one)}
          >
            {one.isUncommitted
              ? <Text color="warning">{fit('●', col.mark)}</Text>
              : <Text dimColor>{fit('○', col.mark)}</Text>}
            {fit(one.slug, col.slug - 1)}{' '}
            <Text
              color={one.ageDays >= STALE_DAYS ? 'error' : one.ageDays >= FRESH_DAYS ? 'warning' : undefined}
              dimColor={one.ageDays < FRESH_DAYS}
            >
              {fit(age(one.ageDays), col.age)}
            </Text>
            {col.rel > 0 && (
              <Text dimColor={one.related.length === 0}>
                {fit(one.related.length === 0 ? '-' : String(one.related.length), col.rel)}
              </Text>
            )}
            {col.umbrella > 0 && (
              <Text color="suggestion">
                {fit(one.stage ? `${one.stage.umbrella} ${one.stage.index}/${one.stage.stages.length}` : '', col.umbrella)}
              </Text>
            )}
          </Button>
        ))}
        {Array.from({ length: LIST_ROWS - shown.length }, () => <Text> </Text>)}
        <Text dimColor>
          {seeds.length > LIST_ROWS ? `${index + 1} of ${seeds.length}` : ' '}
        </Text>
      </Box>
    )

    // Preview: the selected seed as a card.
    const stage = seed?.stage
    const behind = stage?.stages.slice(0, stage.index - 1).filter(one => !one.isShipped).length ?? 0
    const preview = seed && (
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor="subtle"
        paddingX={1}
        width={previewWidth}
        height={isWide ? LIST_ROWS + 2 : PREVIEW_ROWS}
        overflow="hidden"
      >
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
        <Markdown text={seed.body || '_(empty seed)_'} />
      </Box>
    )

    const footer = (
      <Box flexDirection="row" gap={2} paddingX={1}>
        <Text dimColor>up/down move · enter brainstorm · esc close</Text>
        <Button key="random" plain hotkey="r" onPress={() => void pickRandom($)}>
          random
        </Button>
      </Box>
    )

    return (
      <Box flexDirection="column">
        {header}
        <Box flexDirection={isWide ? 'row' : 'column'} gap={isWide ? 1 : 0}>
          {table}
          {preview}
        </Box>
        {footer}
      </Box>
    )
  })
}
