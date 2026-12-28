/**
 * The prompt `/init` puts in the composer: an agent reads the project and drafts or updates its
 * `AGENTS.md`, showing the proposed change before writing. It is plain composer text — there is
 * no server-side `/init` handler.
 */
export const INIT_PROMPT = `Read this repository and draft or update an AGENTS.md at its root so coding agents can work here correctly.

Start by reading what already exists: AGENTS.md, README, CLAUDE.md, package manifests, build and test configuration, CI workflows, existing docs and tests. If AGENTS.md already exists, keep what is accurate and change only what is missing, wrong or outdated.

Cover only what an agent needs and can verify from the repository:
- what this project is and how it is laid out
- the exact setup, build, test, lint and typecheck commands, including how to run a focused test
- the architecture and where the key entry points live
- project conventions and patterns to follow or avoid
- what verification is required before a change is done
- gotchas such as generated files, protected paths or other constraints

Keep it short, concrete and specific to this repository — no generic advice. Do not invent commands without checking them. Show me the proposed AGENTS.md or the diff before writing it.`;
