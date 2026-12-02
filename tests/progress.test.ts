import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import {
  barSpans,
  countSteps,
  gateOf,
  segmentWidths,
  shippedFrom,
  slugFromArgs,
  stepFromArgs,
  verdictOf,
} from '../hooks/progress'
import { parseStages } from '../hooks/vault'

const RUN = {
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: true, columns: 160 },
} as const
const BAND = {
  hasSurvey: false,
  isCollapsed: false,
  isWorking: false,
  maxRows: 6,
  bodyColumns: 81,
  scroll: { offset: 0, bodyRows: 6 },
  view: {},
} as const
const PANE = {
  title: 'Progress',
  isFocused: false,
  bodyColumns: 100,
  placement: 'dock',
  scroll: { offset: 0, bodyRows: 40 },
  view: {},
} as const

const PLAN = `---
plan: big-feature
---

# Plan: Big feature

## Steps

1. **One.** Do it.
2. **Two.** Do it.
3. **Three.** Do it.
4. **Four.** Do it.
5. **Five.** Do it.

## Decisions
`

// On branch big-feature: its plan is committed with two code commits
// after it. small-idea has a spec and no plan; holdouts is an umbrella
// whose first stage has shipped.
const FILES: Record<string, string> = {
  'docs/sdlight/seeds/a.md': '---\nseed: a\n---\n\nA.\n',
  'docs/sdlight/specs/big-feature.md': '# Spec: Big\n',
  'docs/sdlight/specs/small-idea.md': '# Spec: Small\n',
  'docs/sdlight/specs/holdouts.md': '# Spec: Holdouts\n\n## Stages\n\n1. matte\n2. catcher\n',
  'docs/sdlight/plans/big-feature.md': PLAN,
  'docs/sdlight/plans/matte.md': PLAN,
  'docs/sdlight/features/matte.md': '# Matte\n',
}

/** What the Skill tool answers for a forked skill. */
const forked = (result: string) => ({
  success: true,
  commandName: 'sdlc-step-review',
  status: 'forked' as const,
  agentId: 'agent-1',
  result,
})

/**
 * The vault above (or `files`, which a test may change as it goes), git on
 * `branch` (big-feature), a store in memory.
 */
function host(
  on: On,
  branch: string | (() => string) = 'big-feature',
  files: Record<string, string> = FILES,
  specCommit: () => string = () => 'spec1',
) {
  const seen = { opened: [] as string[] }
  mock.store(on)
  on('session.cwd', async () => ({ value: '/work/project' }))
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
  on('process.run', async (_$, e) => {
    const args = e.argv.slice(1).join(' ')
    const stdout =
      args === 'branch --show-current' ? `${typeof branch === 'string' ? branch : branch()}\n`
      : args.startsWith('log --diff-filter=A --format=%x01%cs') ? '\x012026-10-01\n\ndocs/sdlight/features/matte.md\n'
      : args.startsWith('log -1 --format=%H --diff-filter=A HEAD -- docs/sdlight/plans/big-feature.md') ? 'abc123\n'
      : args.startsWith('log -1 --format=%H --diff-filter=A HEAD -- docs/sdlight/specs/big-feature.md') ? `${specCommit()}\n`
      : args.startsWith('rev-list --count') ? '2\n'
      : ''
    return {
      value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    }
  })
  on('ui.open', async (_$, e) => {
    seen.opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  return seen
}

describe('progress board and band', () => {
  test('/progress opens a board of the workflow', async ($, on) => {
    const seen = host(on)
    await $.command.run({ ...RUN, command: 'progress' })
    expect(seen.opened).toEqual(['sdlight-progress'])
    const ui = await $.ui.mount({
      plugin: 'sdlight',
      surface: 'terminal',
      component: 'Pane',
      requestId: 'sdlight-progress',
      props: PANE,
    })
    expect(await ui.find({ type: 'Text', text: '1 awaiting a plan' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '1 in flight' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'building, step 3 of 5' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '1 of 2 stages shipped' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'spec ready, say "plan small-idea"' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '2026-10-01' })).toBeDefined()
  })

  test('the band shows the checked-out feature as a bar', async ($, on) => {
    host(on)
    await $.command.run({ ...RUN, command: 'progress' })
    const band = await $.ui.mount({ plugin: 'sdlight', surface: 'terminal', component: 'AbovePrompt', props: BAND })
    // spec, plan and review behind it (3 of 10), build 2 of 5 steps (2 of 10).
    expect(await band.find({ type: 'Text', text: '50%' })).toBeDefined()
    expect(await band.find({ type: 'Text', text: 'building, step 3 of 5' })).toBeDefined()
  })

  // The band reads the verdict back from the store, through the board.
  test('a step review verdict is kept and shows on the band', async ($, on) => {
    host(on)
    on('tool.call', { tool: 'Skill' }, async () => ({ result: forked('FAIL\n1. tests missing'), text: '' }))
    await $.command.run({ ...RUN, command: 'progress' })
    await $.tool.call({
      tool: 'Skill',
      tool_use_id: 'toolu_1',
      skill: 'sdlight:sdlc-step-review',
      args: 'docs/sdlight/plans/big-feature.md step 3',
    })
    const band = await $.ui.mount({ plugin: 'sdlight', surface: 'terminal', component: 'AbovePrompt', props: BAND })
    expect(await band.find({ type: 'Text', text: /step 3 FAIL/ })).toBeDefined()
  })

  // A forked review sent to the background answers later, when its agent
  // stops: until then the band says it is running.
  test('a review in the background is kept when its agent stops', async ($, on) => {
    host(on)
    on('tool.call', { tool: 'Skill' }, async () => ({
      result: { ...forked('Launched in the background'), agentId: 'agent-7', background: true },
      text: '',
    }))
    on('classic.SubagentStop', async () => ({}))
    await $.command.run({ ...RUN, command: 'progress' })
    await $.tool.call({ tool: 'Skill', tool_use_id: 'toolu_1', skill: 'sdlight:sdlc-step-review', args: 'big-feature 3' })
    const band = await $.ui.mount({ plugin: 'sdlight', surface: 'terminal', component: 'AbovePrompt', props: BAND })
    expect(await band.find({ type: 'Text', text: 'reviewing step 3' })).toBeDefined()

    const stop = (agent_id: string, last_assistant_message: string) =>
      $.classic.SubagentStop({
        agent_id,
        agent_type: 'fork',
        agent_transcript_path: '',
        stop_hook_active: false,
        last_assistant_message,
      })
    await stop('agent-other', 'PASS')
    expect(await band.find({ type: 'Text', text: 'reviewing step 3' })).toBeDefined()
    await stop('agent-7', 'FAIL\n1. tests missing')
    expect(await band.find({ type: 'Text', text: 'building, step 3 of 5' })).toBeDefined()
    expect(await band.find({ type: 'Text', text: /step 3 FAIL/ })).toBeDefined()
  })

  // A verdict belongs to the feature whose spec it was kept for, not to a
  // later one that reuses its name.
  test('a verdict kept for an earlier feature of the same name is dropped', async ($, on) => {
    const repo = { spec: 'spec1' }
    host(on, 'big-feature', FILES, () => repo.spec)
    on('tool.call', { tool: 'Skill' }, async () => ({ result: forked('PASS'), text: '' }))
    await $.command.run({ ...RUN, command: 'progress' })
    await $.tool.call({ tool: 'Skill', tool_use_id: 'toolu_1', skill: 'sdlight:sdlc-final-review', args: 'big-feature' })
    const band = await $.ui.mount({ plugin: 'sdlight', surface: 'terminal', component: 'AbovePrompt', props: BAND })
    expect(await band.find({ type: 'Text', text: 'promoting' })).toBeDefined()

    repo.spec = 'spec2'
    await $.command.run({ ...RUN, command: 'progress' })
    expect(await band.find({ type: 'Text', text: 'promoting' })).toBeUndefined()
    expect(await band.find({ type: 'Text', text: 'building, step 3 of 5' })).toBeDefined()
  })

  // The band fits whatever slot it gets: never wider than its columns, and
  // the bar only when a second row fits.
  test('the band fits a narrow, short slot', async ($, on) => {
    host(on)
    await $.command.run({ ...RUN, command: 'progress' })
    const narrow = await $.ui.mount({
      plugin: 'sdlight',
      surface: 'terminal',
      component: 'AbovePrompt',
      props: { ...BAND, bodyColumns: 15 },
    })
    const bar = await narrow.find({ type: 'Text', text: /^[█▒░]+$/ })
    expect(bar?.text.length).toBe(14)
    await narrow.unmount()
    const short = await $.ui.mount({
      plugin: 'sdlight',
      surface: 'terminal',
      component: 'AbovePrompt',
      props: { ...BAND, maxRows: 1 },
    })
    expect(await short.find({ type: 'Text', text: '50%' })).toBeDefined()
    expect(await short.find({ type: 'Text', text: /[█▒░]/ })).toBeUndefined()
  })

  // An inline skill's result is its instructions, which quote the verdicts.
  test('an answer that is not a fork\'s is no verdict', async ($, on) => {
    host(on)
    on('tool.call', { tool: 'Skill' }, async () => ({
      result: { success: true, commandName: 'sdlc-final-review', status: 'inline' as const },
      text: '- `PASS` when every criterion has evidence',
    }))
    on('command.run', { command: 'sdlight:sdlc-final-review' }, async () => ({ text: 'PASS' }))
    await $.command.run({ ...RUN, command: 'progress' })
    await $.tool.call({ tool: 'Skill', tool_use_id: 'toolu_1', skill: 'sdlight:sdlc-final-review', args: 'big-feature' })
    await $.command.run({ ...RUN, command: 'sdlight:sdlc-final-review', args: 'big-feature' })
    const band = await $.ui.mount({ plugin: 'sdlight', surface: 'terminal', component: 'AbovePrompt', props: BAND })
    expect(await band.find({ type: 'Text', text: /PASS/ })).toBeUndefined()
    expect(await band.find({ type: 'Text', text: 'promoting' })).toBeUndefined()
  })

  // A feature promoted by hand, its spec gone and its feature doc written,
  // leaves the band even though no promote skill ran.
  test('a feature promoted without the promote skill leaves the band', async ($, on) => {
    const files = { ...FILES }
    host(on, 'main', files)
    on('ui.render', { component: 'AbovePrompt' }, async ($, e) => $.ui.resolve(e).Box({}))
    on('tool.call', { tool: 'Skill' }, async () => ({ result: undefined, text: 'Launched in the background' }))
    on('tool.call', { tool: 'Bash' }, async () => ({
      result: { stdout: '', stderr: '', interrupted: false },
      text: '',
    }))
    await $.command.run({ ...RUN, command: 'progress' })
    await $.tool.call({ tool: 'Skill', tool_use_id: 'toolu_1', skill: 'sdlight:sdlc-final-review', args: 'big-feature' })
    const band = await $.ui.mount({ plugin: 'sdlight', surface: 'terminal', component: 'AbovePrompt', props: BAND })
    expect(await band.find({ type: 'Text', text: 'big-feature' })).toBeDefined()

    delete files['docs/sdlight/specs/big-feature.md']
    files['docs/sdlight/features/big-feature.md'] = '# Big\n'
    await $.tool.call({
      tool: 'Bash',
      tool_use_id: 'toolu_2',
      command: 'git rm -q docs/sdlight/specs/big-feature.md && git commit -qm promote',
    })
    expect(await band.find({ type: 'Text', text: 'big-feature' })).toBeUndefined()
  })

  // Promote runs inline: its call returns once the skill is loaded, before
  // anything is promoted, so the feature stays until the vault shows it shipped.
  test('a feature stays on the band while promote is under way', async ($, on) => {
    const files = { ...FILES }
    host(on, 'main', files)
    on('ui.render', { component: 'AbovePrompt' }, async ($, e) => $.ui.resolve(e).Box({}))
    on('tool.call', { tool: 'Skill' }, async () => ({ result: undefined, text: '' }))
    on('tool.call', { tool: 'Bash' }, async () => ({
      result: { stdout: '', stderr: '', interrupted: false },
      text: '',
    }))
    await $.command.run({ ...RUN, command: 'progress' })
    await $.tool.call({ tool: 'Skill', tool_use_id: 'toolu_1', skill: 'sdlight:sdlc-promote', args: 'big-feature' })
    const band = await $.ui.mount({ plugin: 'sdlight', surface: 'terminal', component: 'AbovePrompt', props: BAND })
    expect(await band.find({ type: 'Text', text: 'big-feature' })).toBeDefined()

    delete files['docs/sdlight/specs/big-feature.md']
    files['docs/sdlight/features/big-feature.md'] = '# Big\n'
    await $.tool.call({
      tool: 'Bash',
      tool_use_id: 'toolu_2',
      command: 'git rm -q docs/sdlight/specs/big-feature.md && git commit -qm promote',
    })
    expect(await band.find({ type: 'Text', text: 'big-feature' })).toBeUndefined()
  })

  test('a brainstorm that names no known feature starts fresh', async ($, on) => {
    host(on, 'main')
    on('ui.render', { component: 'AbovePrompt' }, async ($, e) => $.ui.resolve(e).Box({}))
    on('tool.call', { tool: 'Skill' }, async () => ({ result: undefined, text: '' }))
    await $.command.run({ ...RUN, command: 'progress' })
    await $.tool.call({ tool: 'Skill', tool_use_id: 'toolu_1', skill: 'sdlight:sdlc-plan', args: 'small-idea' })
    const band = await $.ui.mount({ plugin: 'sdlight', surface: 'terminal', component: 'AbovePrompt', props: BAND })
    expect(await band.find({ type: 'Text', text: 'small-idea' })).toBeDefined()
    await $.tool.call({ tool: 'Skill', tool_use_id: 'toolu_2', skill: 'sdlight:sdlc-brainstorm', args: '#76' })
    expect(await band.find({ type: 'Text', text: 'small-idea' })).toBeUndefined()
  })

  test('the checked-out feature wins over one the session left', async ($, on) => {
    host(on)
    on('tool.call', { tool: 'Skill' }, async () => ({ result: undefined, text: '' }))
    await $.command.run({ ...RUN, command: 'progress' })
    await $.tool.call({ tool: 'Skill', tool_use_id: 'toolu_1', skill: 'sdlight:sdlc-plan', args: 'small-idea' })
    const band = await $.ui.mount({ plugin: 'sdlight', surface: 'terminal', component: 'AbovePrompt', props: BAND })
    expect(await band.find({ type: 'Text', text: 'big-feature' })).toBeDefined()
  })

  // Brainstormed on main, its spec committed on a new branch, then back to
  // main for something else: the band lets the feature go.
  test('a feature left behind on another branch leaves the band', async ($, on) => {
    const files: Record<string, string> = { ...FILES, 'docs/sdlight/seeds/new-idea.md': '---\nseed: new-idea\n---\n\nNew.\n' }
    const repo = { branch: 'main' }
    host(on, () => repo.branch, files)
    on('ui.render', { component: 'AbovePrompt' }, async ($, e) => $.ui.resolve(e).Box({}))
    on('tool.call', { tool: 'Skill' }, async () => ({ result: undefined, text: '' }))
    on('tool.call', { tool: 'Bash' }, async () => ({
      result: { stdout: '', stderr: '', interrupted: false },
      text: '',
    }))
    const bash = (command: string) => $.tool.call({ tool: 'Bash', tool_use_id: `toolu_${command}`, command })
    await $.command.run({ ...RUN, command: 'progress' })
    await $.tool.call({
      tool: 'Skill',
      tool_use_id: 'toolu_1',
      skill: 'sdlight:sdlc-brainstorm',
      args: 'docs/sdlight/seeds/new-idea.md',
    })
    const band = await $.ui.mount({ plugin: 'sdlight', surface: 'terminal', component: 'AbovePrompt', props: BAND })
    expect(await band.find({ type: 'Text', text: 'brainstorming the spec' })).toBeDefined()

    files['docs/sdlight/specs/new-idea.md'] = '# Spec: New idea\n'
    repo.branch = 'new-idea'
    await bash('git switch -q -c new-idea && git commit -qm spec')
    expect(await band.find({ type: 'Text', text: 'awaiting a plan' })).toBeDefined()

    delete files['docs/sdlight/specs/new-idea.md']
    repo.branch = 'main'
    await bash('git switch -q main')
    expect(await band.find({ type: 'Text', text: 'new-idea' })).toBeUndefined()

    // Back on its branch, the session picks it up again.
    files['docs/sdlight/specs/new-idea.md'] = '# Spec: New idea\n'
    repo.branch = 'new-idea'
    await $.tool.call({ tool: 'Skill', tool_use_id: 'toolu_2', skill: 'sdlight:sdlc-plan', args: 'new-idea' })
    expect(await band.find({ type: 'Text', text: 'writing the plan' })).toBeDefined()
  })

  // A brainstorm ends with a spec, a seed gone, a spike, or the session
  // moving on to other files; none of those may leave it on the band.
  describe('a brainstorm leaves the band when it ends', () => {
    const SEED = 'docs/sdlight/seeds/quick-idea.md'
    function brainstormHost(on: On) {
      const files: Record<string, string> = { ...FILES, [SEED]: '---\nseed: quick-idea\n---\n\nQuick.\n' }
      host(on, 'main', files)
      on('ui.render', { component: 'AbovePrompt' }, async ($, e) => $.ui.resolve(e).Box({}))
      on('tool.call', { tool: 'Skill' }, async () => ({ result: undefined, text: '' }))
      on('tool.call', { tool: 'Bash' }, async () => ({
        result: { stdout: '', stderr: '', interrupted: false },
        text: '',
      }))
      on('tool.call', { tool: 'Write' }, async (_$, e) => {
        if (e.tool === 'Write') files[e.file_path.replace('/work/project/', '')] = e.content
        return { result: undefined, text: '' }
      })
      return files
    }
    async function startBrainstorm($: Engine) {
      await $.command.run({ ...RUN, command: 'progress' })
      await $.tool.call({ tool: 'Skill', tool_use_id: 'toolu_1', skill: 'sdlight:sdlc-brainstorm', args: SEED })
      const band = await $.ui.mount({ plugin: 'sdlight', surface: 'terminal', component: 'AbovePrompt', props: BAND })
      expect(await band.find({ type: 'Text', text: 'brainstorming the spec' })).toBeDefined()
      return band
    }

    test('a spec written under another name takes over', async ($, on) => {
      const files = brainstormHost(on)
      const band = await startBrainstorm($)
      await $.tool.call({
        tool: 'Write',
        tool_use_id: 'toolu_2',
        file_path: '/work/project/docs/sdlight/specs/better-name.md',
        content: '# Spec: Better name\n',
      })
      delete files[SEED]
      await $.tool.call({ tool: 'Bash', tool_use_id: 'toolu_3', command: `git rm -q ${SEED} && git commit -qm spec` })
      expect(await band.find({ type: 'Text', text: 'quick-idea' })).toBeUndefined()
      expect(await band.find({ type: 'Text', text: 'better-name' })).toBeDefined()
      expect(await band.find({ type: 'Text', text: 'awaiting a plan' })).toBeDefined()
    })

    test('a seed deleted with no spec of its name', async ($, on) => {
      const files = brainstormHost(on)
      const band = await startBrainstorm($)
      delete files[SEED]
      await $.tool.call({ tool: 'Bash', tool_use_id: 'toolu_2', command: `git rm -q ${SEED}` })
      expect(await band.find({ type: 'Text', text: 'quick-idea' })).toBeUndefined()
    })

    test('a hand-off to a spike', async ($, on) => {
      brainstormHost(on)
      const band = await startBrainstorm($)
      await $.tool.call({ tool: 'Skill', tool_use_id: 'toolu_2', skill: 'sdlight:spike', args: SEED })
      expect(await band.find({ type: 'Text', text: 'quick-idea' })).toBeUndefined()
    })

    test('an edit outside the vault', async ($, on) => {
      brainstormHost(on)
      const band = await startBrainstorm($)
      await $.tool.call({ tool: 'Write', tool_use_id: 'toolu_2', file_path: '/work/project/src/x.ts', content: '' })
      expect(await band.find({ type: 'Text', text: 'quick-idea' })).toBeUndefined()
    })
  })

  test('nothing under way leaves the band to others', async ($, on) => {
    host(on, 'main')
    on('ui.render', { component: 'AbovePrompt' }, async ($, e) => $.ui.resolve(e).Box({}))
    await $.command.run({ ...RUN, command: 'progress' })
    const band = await $.ui.mount({ plugin: 'sdlight', surface: 'terminal', component: 'AbovePrompt', props: BAND })
    expect(await band.find({ type: 'Text', text: /%$/ })).toBeUndefined()
  })
})

describe('progress helpers', () => {
  test('skill names map to gates, plugin prefix or not', () => {
    expect(gateOf('sdlight:sdlc-step-review')).toBe('step-review')
    expect(gateOf('sdlc-plan')).toBe('plan')
    expect(gateOf('commit')).toBeUndefined()
  })

  test('a verdict is the first line that leads with one', () => {
    expect(verdictOf('PASS')).toBe('PASS')
    expect(verdictOf('Checked the diff.\n**GAPS**\n- check 2')).toBe('GAPS')
    expect(verdictOf('Nothing to say about a PASSING test')).toBeUndefined()
  })

  test('arguments name a slug by path or by a known slug, and a step', () => {
    expect(slugFromArgs('review docs/sdlight/plans/big-feature.md', [])).toBe('big-feature')
    expect(slugFromArgs('plan big-feature please', ['big', 'big-feature'])).toBe('big-feature')
    expect(slugFromArgs('nothing here', ['big'])).toBeUndefined()
    expect(stepFromArgs('plan x, Step 4')).toBe(4)
    expect(stepFromArgs('big-feature 3')).toBe(3)
    expect(stepFromArgs('big-feature #3')).toBe(3)
    expect(stepFromArgs('feature-2')).toBeUndefined()
  })

  test('an umbrella lists its stages bare, numbered or bulleted', () => {
    expect(parseStages('## Stages\nholdout-matte\nholdout-background\n\n## Acceptance criteria\n1. Matte additivity: x\n')).toEqual([
      'holdout-matte',
      'holdout-background',
    ])
    expect(parseStages('## Stages\n\n1. `a`\n- b\n\nSome prose here.\n')).toEqual(['a', 'b'])
  })

  test('steps are counted in any numbered plan style', () => {
    expect(countSteps(PLAN)).toBe(5)
    expect(countSteps('## Steps\n\n### Step 1. A\n\n### Step 2. B\n\n## Risks\n1. **Not a step**\n')).toBe(2)
    expect(countSteps('## Steps\n\n### 1. A\n1. sub\n2. sub\n\n### 2. B\n\n## Risks\n')).toBe(2)
    expect(countSteps('## Steps\n\n1. Add the helper\n   - verify: test\n2) Wire the command\n\n## Risks\n')).toBe(2)
    expect(countSteps('## Steps\n\nDo it all at once.\n')).toBe(0)
    expect(countSteps('# No steps')).toBe(0)
  })

  test('shipped dates come from the latest add of each feature doc', () => {
    const log = '\x012026-10-05\n\ndocs/sdlight/features/b.md\n\x012026-09-01\n\ndocs/sdlight/features/a.md\ndocs/sdlight/features/b.md\n'
    expect(shippedFrom(log)).toEqual([
      { slug: 'b', date: '2026-10-05' },
      { slug: 'a', date: '2026-09-01' },
    ])
  })

  test('the bar fills exactly its width', () => {
    for (const width of [10, 37, 80, 123]) {
      expect(segmentWidths(width).reduce((sum, w) => sum + w, 0)).toBe(width)
      const spans = barSpans('build', 5, 2, width)
      expect(spans.map(span => span.text).join('')).toHaveLength(width)
    }
    expect(barSpans('spec', 0, 0, 10).map(span => span.tone)).toEqual(['current', 'ahead'])
  })
})
