/** Where a stage seed sits in its umbrella spec's Stages list. */
export type SeedStage = {
  /** Slug of the umbrella spec whose Stages section lists this seed. */
  umbrella: string
  /** 1-based position of this seed in that list. */
  index: number
  /** Every stage in order; shipped when its feature doc exists. */
  stages: { slug: string; isShipped: boolean }[]
}

export type Seed = {
  /** Filename without .md, used as the seed's title. */
  slug: string
  /** Repo-relative path, e.g. docs/sdlight/seeds/foo.md. */
  path: string
  /** Content beneath the frontmatter block. */
  body: string
  /** The frontmatter `created` date as written, when there is one. */
  created?: string
  /** Whole days since `created`, or since the file changed without one. */
  ageDays: number
  /** Slugs from the frontmatter `related:` list. */
  related: string[]
  /** New, untracked, staged, or modified in the working tree. */
  isUncommitted: boolean
  /** Present when the seed is a stage of an umbrella spec. */
  stage?: SeedStage
  words: number
}

/** The vault as /browse-seeds read it when it opened. */
export type Vault = {
  /** Newest first. */
  seeds: Seed[]
  /** Specs in docs/sdlight/specs/, brainstormed but not yet shipped. */
  specs: number
  /** Feature docs in docs/sdlight/features/. */
  features: number
}

declare module 'claude-code' {
  interface PluginState {
    sdlight: {
      vault: Vault
      /** What the browse pane's filter field holds. */
      filter: string
      /** Index, among the filtered seeds, of the first row drawn. */
      offset: number
      /** Which drawn row the browse pane's selection is on. */
      cursor: number
      /** Slug of the seed the pane asks to confirm brainstorming, or ''. */
      confirming: string
    }
  }
}
