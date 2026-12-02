import type { Seed } from '../types'

// What the hooks module reads out of the seed vault's files, and matching
// seeds against the browser's filter. Pure functions only: the engine follows
// `$` into functions of the hooks module's own file, never across an import.


/** Split a leading YAML frontmatter block (--- ... ---) from the rest. */
export function splitFrontmatter(content: string): { fields: Map<string, string[]>; body: string } {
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

/**
 * The slugs an umbrella spec's Stages section lists, in order: one per
 * line, bare or as a numbered or bulleted item, in backticks or not.
 */
export function parseStages(spec: string): string[] {
  const section = spec.match(/^## Stages[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)
  if (!section) return []
  const slugs: string[] = []
  for (const line of section[1]!.split('\n')) {
    const item = line.match(/^\s*(?:\d+[.)]\s+|[-*+]\s+)?`?([a-z0-9][\w.-]*)`?\s*$/)
    if (item) slugs.push(item[1]!)
  }
  return slugs
}

/**
 * Join the hard-wrapped lines of each paragraph, so the preview wraps the
 * text to its own width instead of breaking where the file did. Lists,
 * headings, quotes, tables and code are left as written.
 */
export function unwrap(markdown: string): string {
  const out: string[] = []
  let isFenced = false
  let isJoinable = false
  for (const line of markdown.split('\n')) {
    const isFence = /^\s*(```|~~~)/.test(line)
    if (isFence) isFenced = !isFenced
    const isPlain =
      !isFence && !isFenced && line.trim() !== '' &&
      !/^\s*([-*+]\s|\d+[.)]\s|#|>|\||    |\t)/.test(line)
    if (isPlain && isJoinable && out.length > 0) {
      out[out.length - 1] += ` ${line.trim()}`
    } else {
      out.push(line)
    }
    // A list item's own continuation lines join it too.
    isJoinable =
      !isFence && !isFenced && line.trim() !== '' &&
      !/^\s*(#|\||>)/.test(line) && !/^(    |\t)/.test(line)
  }
  return out.join('\n')
}

export const slugOf = (name: string) => name.slice(0, -'.md'.length)

/**
 * The seed files `git status --porcelain=v1` reports as new, untracked,
 * staged, or modified. Deletions are not counted.
 */
export function uncommittedFrom(porcelain: string): string[] {
  const files = new Set<string>()
  for (const line of porcelain.split('\n')) {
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
}

/** A seed that passed the filter: where its slug matched, and how well. */
export type Match = { seed: Seed; hits: number[]; score: number }

/**
 * Score `term` as a subsequence of `text`, fzf style: every character must
 * appear in order; runs of consecutive characters and characters that start
 * a word score higher. Tries each place the first character occurs and
 * keeps the best. Null when `term` is not a subsequence.
 */
function fuzzy(term: string, text: string): { score: number; hits: number[] } | null {
  let best: { score: number; hits: number[] } | null = null
  for (let start = text.indexOf(term[0]!); start !== -1; start = text.indexOf(term[0]!, start + 1)) {
    const hits = [start]
    for (let i = 1, at = start + 1; i < term.length; i++, at++) {
      at = text.indexOf(term[i]!, at)
      if (at === -1) break
      hits.push(at)
    }
    if (hits.length < term.length) break
    let score = 0
    hits.forEach((at, i) => {
      score += 1
      if (at === 0 || /[-_ ./]/.test(text[at - 1]!)) score += 4
      if (i > 0 && hits[i - 1] === at - 1) score += 3
    })
    // A shorter span is a tighter match.
    score -= (hits.at(-1)! - start - term.length + 1) * 0.1
    if (!best || score > best.score) best = { score, hits }
  }
  return best
}

/**
 * The seeds that match every space-separated term of `query`, best first.
 * A term matches the slug fuzzily, or else the body as plain text, which
 * scores lower. An empty query keeps every seed in vault order.
 */
export function filterSeeds(seeds: readonly Seed[], query: string): Match[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return seeds.map(seed => ({ seed, hits: [], score: 0 }))
  const matches: Match[] = []
  for (const seed of seeds) {
    const slug = seed.slug.toLowerCase()
    const body = seed.body.toLowerCase()
    const hits = new Set<number>()
    let score = 0
    let isMatch = true
    for (const term of terms) {
      const found = fuzzy(term, slug)
      if (found) {
        score += found.score
        found.hits.forEach(at => hits.add(at))
      } else if (body.includes(term)) {
        score += 0.5
      } else {
        isMatch = false
        break
      }
    }
    if (isMatch) matches.push({ seed, hits: [...hits].sort((a, b) => a - b), score })
  }
  // Array sort is stable, so equal scores keep vault order (newest first).
  return matches.sort((a, b) => b.score - a.score)
}
