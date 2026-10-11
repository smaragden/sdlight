import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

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
 * beta as untracked, and a record of the calls the plugin makes. The engine
 * hands the fs hooks paths resolved against the session's cwd.
 */
function host(on: On) {
  const seen = { status: [] as (string | undefined)[], runs: [] as string[] }
  mock.clock(on, { now: NOW })
  on('fs.list', async (_$, e) => ({
    value: Object.keys(FILES)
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
    value: Object.entries(FILES).find(([path]) => e.path.endsWith(path))?.[1] ?? '',
  }))
  on('process.run', async (_$, e) => ({
    value: {
      exitCode: 0,
      stdout: e.argv[1] === 'status' ? '?? docs/sdlight/seeds/beta.md\n' : 'true\n',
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
        const alpha = await ui.find({ type: 'Button', key: 'alpha' })
        expect(alpha?.text).toMatch(/alpha\s+2d\s+-\s+big 1\/2/)
        expect((await ui.find({ type: 'Button', key: 'beta' }))?.text).toMatch(/beta\s+2mo\s+2/)
        // Preview of alpha: its stage track and its body as markdown.
        expect(await ui.find({ type: 'Text', text: /stage 1 of 2/ })).toBeDefined()
        expect(await ui.find({ type: 'Text', text: '✓ shipped-one' })).toBeDefined()
        expect(await ui.find({ type: 'Markdown', text: /First idea/ })).toBeDefined()
        await ui.unmount()
      }
    }
  })

  test('pressing a seed brainstorms it', async ($, on) => {
    const seen = host(on)
    await $.command.run({ ...RUN, command: 'browse-seeds' })
    const ui = await $.ui.mount({
      plugin: 'sdlight',
      surface: 'terminal',
      component: 'Pane',
      requestId: PANE,
      props: paneProps(120),
    })
    await ui.press({ key: 'beta' })
    expect(seen.runs.at(-1)).toBe('sdlight:sdlc-brainstorm docs/sdlight/seeds/beta.md')
  })
})
