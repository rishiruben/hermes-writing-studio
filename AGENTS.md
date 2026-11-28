<!-- BEGIN multi-agent-git -->
# Multi-Agent GitHub Protocol (`AGENTS.md`)

All AI coding agents (Antigravity, Claude Code, Hermes, or others) working in this repository MUST follow these rules.

## Non-Negotiable Git Rules
1. **Never commit or push directly to `main`.** All changes go through a Pull Request (PR).
2. **Never merge your own PR.** The repo owner is the sole final approver.
3. **Always start from fresh `main`.** Run `git fetch origin && git checkout main && git pull` before branching.
4. **One task = one branch.** Name branches `<agent>/<issue-or-topic>`, e.g.:
   - `antigravity/42-fix-login`
   - `claude/43-add-billing`
   - `hermes/44-refactor-api`
5. **Avoid file collisions locally.** If another agent may be active in this repo on the same machine, work inside a separate `git worktree` rather than editing the primary checkout.
6. **Stay strictly within scope.** Only touch files required for your assigned task or GitHub Issue. Do not drive-by refactor unrelated code.

## Quality & Review Rules
- **Verify before opening a PR:** Run the project's lint, build, and test commands (see below) and include the exact results in the PR description.
- **Link your GitHub Issue:** Reference `Closes #<id>` or `Refs #<id>` in the PR body.
- **Keep PRs small and focused.** If a task grows large, split it into sequential PRs.
- **Cross-agent review:** When asked to review another agent's PR, check for bugs, security issues, missing tests, and unnecessary complexity—never rubber-stamp.
- **Use the `multi-agent-git` skill** for the step-by-step commands to start a task, submit a PR, or review a PR.

## Project-Specific Commands
- **Install:** `npm install`
- **Test:** `npm test`
- **Python Tests:** `npm run test:py`
- **Lint / Typecheck:** `npm run typecheck && npm run lint:desktop`
- **Build:** `npm run build`
<!-- END multi-agent-git -->
