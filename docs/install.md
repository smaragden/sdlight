# Install

Claude Code, Codex, and Pi all read the same `skills/` folder.

## Claude Code

```
/plugin marketplace add smaragden/sdlight
/plugin install sdlight@sdlight-marketplace
```

To work on sdlight itself, pass the path to your local clone to
`/plugin marketplace add` instead of `smaragden/sdlight`.

## Codex CLI

Run these commands in a terminal:

```
codex plugin marketplace add smaragden/sdlight
codex plugin add sdlight@sdlight-marketplace
```

For a local install, replace `smaragden/sdlight` with the absolute path
to your clone. Codex reads the existing `.claude-plugin/` marketplace
and caches a copy of the plugin. Reinstall after editing the skills.

Run `codex plugin list` and look for `sdlight@sdlight-marketplace` marked
installed and enabled. Copy the [templates](#templates), then start a
new Codex session in your project. Try "Seed it: export results as CSV."
Expect an uncommitted file under `docs/sdlight/seeds/`.

After you brainstorm the seed and approve the spec, try "Plan
csv-export. Use fresh subagents for the reviews."
See [model routing](model-routing.md) for what happens when subagents
are unavailable. Allow local branch creation and commits when prompted.
A sandbox that blocks git writes can stop the workflow at a commit.

Codex gets the nine skills. The seed browser, status line and progress
board depend on host-specific extensions.

## Pi

From git:

```
pi install git:github.com/smaragden/sdlight
```

From a local clone, installed into the current project only:

```
pi install ../path/to/sdlight -l
```

This writes the package into `.pi/settings.json`. Pi treats project-local
packages as untrusted until you approve them, so the first `pi` run in
that project asks, or you can pass `--approve`.

Pi finds the skills through the `pi.skills` field in `package.json`, and
the seed extension through `pi.extensions`. Pi ignores the `context` and
`model` skill settings, see [model routing](model-routing.md).

## Templates

Copy the templates once per project. All three hosts look for them in
`docs/sdlight/templates/`.

```
mkdir -p docs/sdlight
cp -r path/to/sdlight/templates docs/sdlight/templates
```

See [layout](layout.md) for everything else sdlight writes.
