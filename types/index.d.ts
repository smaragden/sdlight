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

/** A pipeline skill, by what it does in the workflow. */
export type Gate = 'brainstorm' | 'plan' | 'plan-review' | 'step-review' | 'final-review' | 'promote'

/** What a review skill answered. */
export type Verdict = 'PASS' | 'FAIL' | 'HOLD' | 'GAPS'

/** Where a feature with a spec stands. */
export type Stage = 'spec' | 'plan' | 'plan-review' | 'build' | 'final-review' | 'promote'

/** The last review a feature had, as the session saw it. */
export type Review = {
  gate: Gate
  verdict: Verdict
  step?: number
  /**
   * The commit that added the feature's spec when the verdict was kept. A
   * later feature of the same name has another, so the verdict isn't its.
   */
  spec: string
}

export type Feature = {
  slug: string
  stage: Stage
  /** Steps in its plan, 0 before there is one. */
  steps: number
  /** Code commits after the plan commit, at most `steps`. */
  done: number
  review?: Review
}

export type Umbrella = { slug: string; stages: { slug: string; isShipped: boolean }[] }

/** The whole workflow in the current checkout. */
export type Board = {
  /** Slugs of the seeds in the vault. */
  seeds: string[]
  /** Specs with no plan yet, umbrellas aside. */
  awaiting: string[]
  /** Features with a plan and no feature doc. */
  inFlight: Feature[]
  umbrellas: Umbrella[]
  /** Newest first, at most a handful; `date` as git wrote it (YYYY-MM-DD). */
  shipped: { slug: string; date: string }[]
  shippedTotal: number
  /** The checked-out branch, '' when detached or outside git. */
  branch: string
}

/** A review running in the background, until its agent stops. */
export type PendingReview = { slug: string; gate: Gate; step?: number }

/** The pipeline skill this session is running, and on what. */
export type Activity = {
  slug: string
  gate: Gate
  isRunning: boolean
  /** The branch the feature was last seen on; leaving it ends a brainstorm. */
  branch: string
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
      /** The workflow board, read at session start and after each turn. */
      board: Board
      /** The feature this session last ran a pipeline skill on, or null. */
      activity: Activity | null
      /** Reviews running in the background, by the id of their agent. */
      reviewing: Record<string, PendingReview>
    }
  }
}
