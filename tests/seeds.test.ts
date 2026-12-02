import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { filterSeeds, unwrap } from '../hooks/vault'
import type { Seed } from '../types'

const PANE = 'sdlight-seeds'
const RUN = {
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: true, columns: 160 },
} as const
const paneProps = (bodyColumns: number) =>
  ({
    title: 'Seeds',
    isFocused: true,
    bodyColumns,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  }) as const

// Two seeds and an umbrella spec: alpha is stage 1 of "big", whose stage 2
// has shipped; beta is untracked, older, and related to alpha.
const FILES: Record<string, string> = {
  'docs/sdlight/seeds/alpha.md':
    '---\nseed: alpha\ncreated: 2026-10-09\n---\n\nFirst idea, with `code`.\n',
  'docs/sdlight/seeds/beta.md':
    '---\nseed: beta\ncreated: 2026-08-01\nrelated: [alpha, gone]\n---\n\nSecond idea.\n',
  'docs/sdlight/specs/big.md': '# Spec: Big\n\n## Stages\n\n1. alpha\n2. shipped-one\n\n## Other\n',
  'docs/sdlight/features/shipped-one.md': '# Shipped\n',
}
const NOW = Date.parse('2026-10-11')

/**
 * Stands in for the host beneath the plugin: the vault above, git reporting
 * beta as untracked (under `prefix`, the folder cwd is below the repo root),
 * and a record of the calls the plugin makes. The engine hands the fs
 * hooks paths resolved against the session's cwd.
 */
function host(on: On, files: Record<string, string> = FILES, prefix = '') {
  const seen = { status: [] as (string | undefined)[], runs: [] as string[] }
  mock.clock(on, { now: NOW })
  on('fs.list', async (_$, e) => ({
    value: Object.keys(files)
      .filter(path => e.path.endsWith(path.slice(0, path.lastIndexOf('/'))))
      .map(path => ({
        name: path.slice(path.lastIndexOf('/') + 1),
        kind: 'file' as const,
        size: 0,
        mtimeMs: 0,
        isLink: false,
      })),
  }))
  on('fs.read', async (_$, e) => ({
    value: Object.entries(files).find(([path]) => e.path.endsWith(path))?.[1] ?? '',
  }))
  on('process.run', async (_$, e) => ({
    value: {
      exitCode: 0,
      stdout: e.argv[1] === 'status' ? `?? ${prefix}docs/sdlight/seeds/beta.md\n` : `true\n${prefix}\n`,
      stderr: '',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }))
  on('ui.status', async (_$, e) => {
    seen.status.push(e.text)
    return { value: undefined }
  })
  on('ui.open', async () => ({ value: { isPlaced: true } }))
  on('ui.close', async () => ({ value: undefined }))
  on('ui.focus', async () => ({}))
  on('command.list', async () => ({
    value: [{ name: 'sdlight:sdlc-brainstorm', description: '', source: 'plugin' }],
  }))
  on('command.run', async (_$, e) => {
    seen.runs.push(`${e.command} ${e.args}`)
    return {}
  })
  return seen
}

describe('seeds', () => {
  test('/seeds names the uncommitted seeds and sets the status line', async ($, on) => {
    const seen = host(on)
    const { text } = await $.command.run({ ...RUN, command: 'seeds' })
    expect(text).toBe(
      '2 seed(s), 1 uncommitted, commit them to keep them:\n  • beta.md',
    )
    expect(seen.status.at(-1)).toBe('🌱 seeds: 2 (1 uncommitted)')
  })

  // git prints paths from the repo root, so a session in a folder below it
  // still matches its seeds.
  test('seeds are matched to git status from a folder below the repo root', async ($, on) => {
    host(on, FILES, 'pkg/')
    const { text } = await $.command.run({ ...RUN, command: 'seeds' })
    expect(text).toBe(
      '2 seed(s), 1 uncommitted, commit them to keep them:\n  • beta.md',
    )
    await $.command.run({ ...RUN, command: 'browse-seeds' })
    const ui = await $.ui.mount({
      plugin: 'sdlight',
      surface: 'terminal',
      component: 'Pane',
      requestId: PANE,
      props: paneProps(140),
    })
    expect(await ui.find({ type: 'Text', text: /1 uncommitted/ })).toBeDefined()
    await ui.unmount()
  })

  test('/browse-seeds shows the vault, the table and the newest seed', async ($, on) => {
    host(on)
    await $.command.run({ ...RUN, command: 'browse-seeds' })
    for (const surface of ['terminal', 'desktop'] as const) {
      for (const columns of [80, 140]) {
        const ui = await $.ui.mount({
          plugin: 'sdlight',
          surface,
          component: 'Pane',
          requestId: PANE,
          props: paneProps(columns),
        })
        // Header stats.
        expect(await ui.find({ type: 'Text', text: '2 seeds' })).toBeDefined()
        expect(await ui.find({ type: 'Text', text: /1 uncommitted/ })).toBeDefined()
        expect(await ui.find({ type: 'Text', text: '1 related link' })).toBeDefined()
        expect(await ui.find({ type: 'Text', text: /1 spec open · 1 shipped/ })).toBeDefined()
        // Table rows, newest first, with age and umbrella stage.
        expect((await ui.find({ type: 'Button', key: 'row-0' }))?.text).toMatch(/alpha\s+2d\s+-\s+big 1\/2/)
        expect((await ui.find({ type: 'Button', key: 'row-1' }))?.text).toMatch(/beta\s+2mo\s+2/)
        // Preview of alpha: its stage track and its body as markdown.
        expect(await ui.find({ type: 'Text', text: /stage 1 of 2/ })).toBeDefined()
        expect(await ui.find({ type: 'Text', text: '✓ shipped-one' })).toBeDefined()
        expect(await ui.find({ type: 'Markdown', text: /First idea/ })).toBeDefined()
        await ui.unmount()
      }
    }
  })

  test('pressing a seed asks first, and Brainstorm starts it', async ($, on) => {
    const seen = host(on)
    await $.command.run({ ...RUN, command: 'browse-seeds' })
    const ui = await $.ui.mount({
      plugin: 'sdlight',
      surface: 'terminal',
      component: 'Pane',
      requestId: PANE,
      props: paneProps(120),
    })
    await ui.press({ key: 'row-1' })
    expect(seen.runs).toEqual([])
    expect(await ui.find({ type: 'Text', text: /Start brainstorming beta\?/ })).toBeDefined()
    await ui.press({ key: 'confirm-brainstorm' })
    expect(seen.runs).toEqual(['sdlight:sdlc-brainstorm docs/sdlight/seeds/beta.md'])
  })

  test('Cancel drops the confirmation and starts nothing', async ($, on) => {
    const seen = host(on)
    await $.command.run({ ...RUN, command: 'browse-seeds' })
    const ui = await $.ui.mount({
      plugin: 'sdlight',
      surface: 'terminal',
      component: 'Pane',
      requestId: PANE,
      props: paneProps(120),
    })
    await ui.press({ key: 'row-0' })
    await ui.press({ key: 'cancel-brainstorm' })
    expect(seen.runs).toEqual([])
    expect(await ui.find({ type: 'Button', key: 'confirm-brainstorm' })).toBeUndefined()
    expect(await ui.find({ type: 'Button', key: 'random' })).toBeDefined()
  })

  test('the filter narrows the table and enter asks to brainstorm the top match', async ($, on) => {
    const seen = host(on)
    await $.command.run({ ...RUN, command: 'browse-seeds' })
    const ui = await $.ui.mount({
      plugin: 'sdlight',
      surface: 'terminal',
      component: 'Pane',
      requestId: PANE,
      props: paneProps(80),
    })
    await ui.input({ key: 'filter', text: 'bt', kind: 'change' })
    expect((await ui.find({ type: 'Button', key: 'row-0' }))?.text).toMatch(/^. beta/)
    expect(await ui.find({ type: 'Button', key: 'row-1' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: '1 of 2' })).toBeDefined()
    await ui.input({ key: 'filter', text: 'bt' })
    expect(seen.runs).toEqual([])
    await ui.press({ key: 'confirm-brainstorm' })
    expect(seen.runs).toEqual(['sdlight:sdlc-brainstorm docs/sdlight/seeds/beta.md'])
  })

  test('moving past the last row scrolls the list', async ($, on) => {
    // 30 seeds, newest first: seed-00 is a day old, seed-29 thirty days.
    const many: Record<string, string> = {}
    for (let i = 0; i < 30; i++) {
      const name = `seed-${String(i).padStart(2, '0')}`
      const created = new Date(NOW - (i + 1) * 86_400_000).toISOString().slice(0, 10)
      many[`docs/sdlight/seeds/${name}.md`] = `---\nseed: ${name}\ncreated: ${created}\n---\n\nIdea ${i}.\n`
    }
    host(on, many)
    await $.command.run({ ...RUN, command: 'browse-seeds' })
    const ui = await $.ui.mount({
      plugin: 'sdlight',
      surface: 'terminal',
      component: 'Pane',
      requestId: PANE,
      props: paneProps(80),
    })
    const rows = (await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('row-')).length
    expect(rows).toBeGreaterThan(5)
    const last = `row-${rows - 1}`
    const focus = (element: string) =>
      $.ui.focus({ component: 'Pane', requestId: PANE, element, origin: { kind: 'person' } })
    await focus(last)
    expect((await focus('random')).deny).toBeDefined()
    expect((await ui.find({ type: 'Button', key: last }))?.text).toMatch(`seed-${String(rows).padStart(2, '0')}`)
    expect(await ui.find({ type: 'Text', text: /^2-\d+ of 30, more below$/ })).toBeDefined()
    expect(await ui.find({ type: 'Markdown', text: `Idea ${rows}.` })).toBeDefined()
    // And back up past the first row.
    await focus('row-0')
    expect((await focus('filter')).deny).toBeDefined()
    expect((await ui.find({ type: 'Button', key: 'row-0' }))?.text).toMatch('seed-00')
  })
  test('the table fits the pane body, so the pane never scrolls', async ($, on) => {
    const many: Record<string, string> = {}
    for (let i = 0; i < 40; i++) many[`docs/sdlight/seeds/s-${i}.md`] = `---\nseed: s-${i}\n---\n\nIdea.\n`
    host(on, many)
    await $.command.run({ ...RUN, command: 'browse-seeds' })
    // Stacked: 8 rows of chrome, the preview takes 40% of the rest.
    for (const [bodyRows, tableRows] of [[30, 14], [20, 7]] as const) {
      const ui = await $.ui.mount({
        plugin: 'sdlight',
        surface: 'terminal',
        component: 'Pane',
        requestId: PANE,
        props: { ...paneProps(80), scroll: { offset: 0, bodyRows } },
      })
      const rows = (await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('row-'))
      expect(rows).toHaveLength(tableRows)
      await ui.unmount()
    }
  })
})

describe('vault', () => {
  const seed = (slug: string, body = ''): Seed =>
    ({ slug, path: '', body, ageDays: 0, related: [], isUncommitted: false, words: 0 })
  const seeds = [
    seed('volume-emission-clamp'),
    seed('hair-chiang-lobe-math', 'Fix the azimuthal lobe.'),
    seed('mesh-light-edit', 'Volume edits re-triangulate.'),
  ]

  test('a fuzzy term matches slugs in order, word starts first', () => {
    expect(filterSeeds(seeds, 'vec').map(m => m.seed.slug)).toEqual(['volume-emission-clamp'])
    expect(filterSeeds(seeds, 'hcl')[0]?.hits).toEqual([0, 5, 12])
  })

  test('a term that misses the slug can match the body, ranked lower', () => {
    expect(filterSeeds(seeds, 'volume').map(m => m.seed.slug)).toEqual([
      'volume-emission-clamp',
      'mesh-light-edit',
    ])
  })

  test('every term must match, and an empty query keeps every seed', () => {
    expect(filterSeeds(seeds, 'hair azimuthal').map(m => m.seed.slug)).toEqual(['hair-chiang-lobe-math'])
    expect(filterSeeds(seeds, 'hair nope')).toEqual([])
    expect(filterSeeds(seeds, '  ')).toHaveLength(3)
  })

  test('unwrap joins soft-wrapped paragraph lines and leaves blocks alone', () => {
    expect(unwrap('one\ntwo\n\n- a\n  more\n- b\n\n```\nx\ny\n```')).toBe(
      'one two\n\n- a more\n- b\n\n```\nx\ny\n```',
    )
  })
})
