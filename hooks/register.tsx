import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Seed } from '../types'

// The Claude Code side of what extensions/seed-counter.ts does on Pi: a
// status line with the seed count, /seeds, and /browse-seeds.

const SEEDS_DIR = 'docs/sdlight/seeds'
const PANE = 'sdlight-seeds'
// Rows the seed list and the preview always occupy. Fixed so the pane keeps
// a constant height as you move between seeds of different lengths.
const LIST_ROWS = 10
const PREVIEW_ROWS = 10

const seeds = atom({ plugin: 'sdlight', key: 'seeds' } as const, [] as Seed[])
const highlight = atom({ plugin: 'sdlight', key: 'highlight' } as const, '')

type SeedStatus =
  | { kind: 'no-seeds' }
  // total: seed files in the vault. uncommitted: repo-relative paths of
  // seeds not yet committed, or null when cwd isn't a git work tree.
  | { kind: 'ok'; total: number; uncommitted: string[] | null }

/** Strip a leading YAML frontmatter block (--- ... ---) and return the rest. */
function stripFrontmatter(content: string): string {
  const match = content.match(/^---\n[\s\S]*?\n---\n?/)
  return (match ? content.slice(match[0].length) : content).trim()
}

/** Names of the .md seed files, sorted. [] when the directory is missing. */
async function seedNames($: EngineInterface): Promise<string[]> {
  try {
    const entries = await $.fs.list(SEEDS_DIR)
    return entries
      .filter(entry => entry.kind === 'file' && entry.name.endsWith('.md'))
      .map(entry => entry.name)
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

/** Every seed under docs/sdlight/seeds/ as { slug, path, body }, by slug. */
async function listSeeds($: EngineInterface): Promise<Seed[]> {
  const names = await seedNames($)
  return Promise.all(
    names.map(async name => {
      const path = `${SEEDS_DIR}/${name}`
      return {
        slug: name.slice(0, -'.md'.length),
        path,
        body: stripFrontmatter(await $.fs.read(path)),
      }
    }),
  )
}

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

async function seedStatus($: EngineInterface): Promise<SeedStatus> {
  const total = (await seedNames($)).length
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
  const list = await read($, seeds)
  const pick = list[Math.floor(Math.random() * list.length)]
  if (!pick) return
  await update($, highlight, () => pick.slug)
  await $.ui.focus({ requestId: PANE, key: pick.slug })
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
    const list = await listSeeds($)
    if (list.length === 0) return { text: 'No seeds to browse.' }
    await update($, seeds, () => list)
    await update($, highlight, () => list[0]!.slug)
    await $.ui.open({
      id: PANE,
      title: 'Browse seeds',
      focus: true,
      closeOnEscape: true,
      holdToasts: true,
      // List, hint row, blank, preview.
      rows: LIST_ROWS + PREVIEW_ROWS + 3,
    })
    return {}
  })

  // The preview follows the focus ring: whichever seed it lands on.
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const moved = await next(e)
    const slug = e.element
    if (moved.deny === undefined && slug !== undefined) {
      const list = await read($, seeds)
      if (list.some(seed => seed.slug === slug)) await update($, highlight, () => slug)
    }
    return moved
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, seeds)
    const current = await read($, highlight)
    const index = Math.max(0, list.findIndex(seed => seed.slug === current))
    // Keep the selection in the middle of the window so the ring always has
    // a neighbour to move to while there are more seeds beyond it.
    const start = Math.min(
      Math.max(0, index - Math.floor(LIST_ROWS / 2)),
      Math.max(0, list.length - LIST_ROWS),
    )
    const shown = list.slice(start, start + LIST_ROWS)
    const seed = list[index]

    return (
      <Box flexDirection="column">
        {shown.map(one => (
          <Button
            key={one.slug}
            plain
            autoFocus={one.slug === seed?.slug ? true : undefined}
            onPress={() => void brainstorm($, one)}
          >
            {one.slug}
          </Button>
        ))}
        <Box flexDirection="row" gap={1}>
          <Text dimColor>
            {list.length > LIST_ROWS ? `(${index + 1}/${list.length}) ` : ''}
            up/down navigate • enter brainstorm • esc cancel •
          </Text>
          <Button key="random" plain dimColor hotkey="r" onPress={() => void pickRandom($)}>
            random
          </Button>
        </Box>
        <Box height={PREVIEW_ROWS} overflow="hidden" paddingX={1} marginTop={1}>
          <Text wrap="wrap">{seed?.body ?? ''}</Text>
        </Box>
      </Box>
    )
  })
}
