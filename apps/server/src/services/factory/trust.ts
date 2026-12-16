import type {
  FactoryItem,
  FactoryLimits,
  GithubAuthorAssociation,
  GithubLabelApplication,
} from "@codeden/contracts";

/**
 * Who the factory works for (§10.1). On a public repository anyone can open an issue, so the
 * factory only takes on issues from trusted authors by itself: the logins in `trustedAuthors`
 * and the account CodeDen uses on GitHub. Everything else is listed as ignored until a person
 * lets it in, and work let in that way is never merged automatically. Labels are no signal
 * of trust: issue templates can apply them for anyone.
 */

/** Trusted logins, lower-cased (GitHub logins are case-insensitive). */
export function trustedLogins(
  limits: Pick<FactoryLimits, "trustedAuthors">,
  viewer: string | null,
): Set<string> {
  const logins = new Set(limits.trustedAuthors.map((l) => l.toLowerCase()));
  if (viewer) logins.add(viewer.toLowerCase());
  return logins;
}

/** Whether an issue's author is trusted. An unknown author never is. */
export function isTrustedAuthor(author: string | null, trusted: ReadonlySet<string>): boolean {
  if (!author) return false;
  return trusted.has(author.replace(/^@/, "").toLowerCase());
}

/** The repository's owner, members of the organization that owns it, and collaborators. */
const WRITE_ACCESS: ReadonlySet<GithubAuthorAssociation> = new Set([
  "owner",
  "member",
  "collaborator",
]);

/**
 * Whether an author's association with the repository (of an issue, a review or a comment)
 * gives them write access. Unknown (absent or null) never does.
 */
export function hasWriteAccess(association: GithubAuthorAssociation | null | undefined): boolean {
  return association != null && WRITE_ACCESS.has(association);
}

/**
 * The labels among `current` whose latest applier is trusted: write access to the repository,
 * the account CodeDen uses on GitHub, or one of `trusted` (lower-cased logins) — the same rule
 * as for commenters (`comment-trust.ts`). A label whose last word is an untrusted applier, or
 * one no application explains, does not count: on a public repository anyone can put a label on
 * an issue, and a label must never steer who builds the work or how it splits.
 */
export function trustedLabels(
  current: readonly string[],
  applications: readonly GithubLabelApplication[],
  trusted: ReadonlySet<string>,
): string[] {
  const last = new Map<string, GithubLabelApplication>();
  for (const a of applications) last.set(a.label.trim().toLowerCase(), a);
  return current.filter((label) => {
    const application = last.get(label.trim().toLowerCase());
    return (
      application?.applied === true &&
      (hasWriteAccess(application.association) || isTrustedAuthor(application.login, trusted))
    );
  });
}

/**
 * Whether the factory may merge an item by itself: auto-merge is on and the work is trusted.
 * Work from an untrusted author that a person (or the PM) let in always waits for a human.
 */
export function mayAutoMerge(
  item: Pick<FactoryItem, "trust">,
  limits: Pick<FactoryLimits, "autoMerge">,
): boolean {
  return limits.autoMerge && item.trust === "trusted";
}
