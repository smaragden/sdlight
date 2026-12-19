# Model routing

Brainstorm, plan, promote, and refine run in the current session on all
three hosts. Reviewers follow the read limits in their skills.

## Claude Code

Claude Code reads the `model` and `context` settings in each skill.

| Review | Model | Context |
|---|---|---|
| Plan and step | `sonnet` | fresh (`context: fork`) |
| Final | session model | fresh (`context: fork`) |

## Codex

During a build, sdlc-plan asks for a new subagent at each gate and
retry. Codex chooses the reviewer model from its agent settings. The
parent waits for the verdict, tracks retries, and handles promotion.

To request separate reviews explicitly, say "Plan csv-export. Use fresh
subagents for the reviews." If Codex cannot start a reviewer without
the parent conversation, it tells you and runs the checks in the
current session. A missing verdict never clears a gate.

## Pi

Pi ignores the Claude Code settings and runs each review in the
current session on the session model.
