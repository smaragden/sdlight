import { describe, expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const PANE = 'sdlight-seeds'
const RUN = {
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: true, columns: 160 },
} as const
const PANE_PROPS = {
  title: 'Browse seeds',
  isFocused: true,
  bodyColumns: 80,
  placement: 'dock',
  scroll: { offset: 0, bodyRows: 30 },
  view: {},
} as const

const FILES: Record<string, string> = {
  'docs/sdlight/seeds/alpha.md': '---\nseed: alpha\n---\n\nFirst idea.\n',
  'docs/sdlight/seeds/beta.md': '---\nseed: beta\n---\n\nSecond idea.\n',
}

/**
 * Stands in for the host beneath the plugin: a vault of two seeds, git
 * reporting beta as untracked, and a record of the calls the plugin makes.
 */
function host(on: On) {
  const seen = { status: [] as (string | undefined)[], runs: [] as string[] }
  on('fs.list', async () => ({
    value: [
      { name: 'beta.md', kind: 'file', size: 0, mtimeMs: 0, isLink: false },
      { name: 'alpha.md', kind: 'file', size: 0, mtimeMs: 0, isLink: false },
      { name: 'notes.txt', kind: 'file', size: 0, mtimeMs: 0, isLink: false },
    ],
  }))
  // The engine hands the hook the path resolved against the session's cwd.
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

  test('/browse-seeds previews the first seed and brainstorms the pressed one', async ($, on) => {
    const seen = host(on)
    await $.command.run({ ...RUN, command: 'browse-seeds' })
    for (const surface of ['terminal', 'desktop'] as const) {
      const ui = await $.ui.mount({
        plugin: 'sdlight',
        surface,
        component: 'Pane',
        requestId: PANE,
        props: PANE_PROPS,
      })
      expect(await ui.find({ type: 'Button', key: 'alpha' })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: 'First idea.' })).toBeDefined()
      await ui.press({ key: 'beta' })
      await ui.unmount()
    }
    expect(seen.runs.at(-1)).toBe(
      'sdlight:sdlc-brainstorm docs/sdlight/seeds/beta.md',
    )
  })
})
