export type Seed = {
  /** Filename without .md, used as the seed's title. */
  slug: string
  /** Repo-relative path, e.g. docs/sdlight/seeds/foo.md. */
  path: string
  /** Content beneath the frontmatter block. */
  body: string
}

declare module 'claude-code' {
  interface PluginState {
    sdlight: {
      /** The seeds the browse pane lists, read when it opens. */
      seeds: Seed[]
      /** Slug of the seed the browse pane previews. */
      highlight: string
    }
  }
}
