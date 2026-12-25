/**
 * Protected paths (§10.1): the glob matcher lives in the contracts, shared with worktree
 * cleanup, so both read a path the same way.
 */

export { matchesGlob, matchingGlobs, normalGlob } from "@codeden/contracts";
