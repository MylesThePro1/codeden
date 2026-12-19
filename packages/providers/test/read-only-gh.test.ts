import { describe, expect, it } from "vitest";
import { readOnlyCommandDenial } from "../src/policy/read-only";
import { ghApiDenial } from "../src/policy/read-only-gh";

/**
 * The `gh api` forms that make gh send something other than a GET are refused in a read-only
 * session, read the way gh's own option parser reads them (`policy/read-only-gh.ts`), and the
 * ordinary reading forms stay allowed.
 */

const SHELLS = [undefined, "posix", "powershell", "any"] as const;
const denial = (command: string, shell: (typeof SHELLS)[number]) =>
  readOnlyCommandDenial(command, shell ? { shell } : {});

/** Writes that reach the API through a form the whole-word rule doesn't see. */
const API_WRITES = [
  // A field glued to its option, in either case.
  "gh api repos/o/r/issues -ftitle=x",
  "gh api repos/o/r/issues -Ftitle=x",
  "gh api repos/o/r/issues -fbody=@notes.txt",
  // Short options run together, the field last.
  "gh api repos/o/r/issues -iftitle=x",
  "gh api repos/o/r/issues -iFtitle=x",
  "gh api repos/o/r/issues -if title=x",
  "gh api repos/o/r/issues -iF title=x",
  // The method glued, clustered, after `=`, or repeated (the last counts).
  "gh api repos/o/r/issues -XPOST",
  "gh api repos/o/r/issues -X=POST",
  "gh api repos/o/r/issues -iXPOST",
  "gh api repos/o/r/issues -iX DELETE",
  "gh api repos/o/r/issues -X GET -X POST",
  "gh api repos/o/r/issues -XGET -XPATCH",
  "gh api repos/o/r/issues --method GET --method PUT",
  "gh api repos/o/r/issues --method=GET --method=DELETE",
  // Long forms with `=`.
  "gh api repos/o/r/issues --field=title=x",
  "gh api repos/o/r/issues --raw-field=title=x",
  "gh api repos/o/r/issues --input=body.json",
  // Options written before the command's name reach it too.
  "gh -XPOST api repos/o/r/issues",
  "gh -ftitle=x api repos/o/r/issues",
  // A method option with no value.
  "gh api repos/o/r/issues -X",
  // The GraphQL endpoint, which gh sends as a POST.
  "gh api graphql",
  "gh api /graphql",
  "gh api graphql -X GET",
  // A short option gh's api doesn't have.
  "gh api repos/o/r/issues -z",
  // An option before the command that gh's parser reads as taking the next word, so it runs
  // another command than the one the allowlist checks.
  "gh --preview search api repos/o/r/issues",
  "gh --preview status api repos/o/r/issues",
  "gh --foo pr merge 5",
];

/** Writing gh commands that were already refused by the group and verb rules. */
const GH_WRITES = [
  "gh pr merge 5",
  "gh pr comment 5 -b hi",
  "gh pr review 5 --approve",
  "gh pr close 5",
  "gh pr create -t x",
  "gh issue create -t x",
  "gh issue comment 5 -b x",
  "gh issue close 5",
  "gh issue edit 5",
  "gh release create v1",
  "gh release download v1",
  "gh repo delete o/r --yes",
  "gh repo edit o/r",
  "gh repo create x",
];

const ALLOWED = [
  "gh api repos/o/r/pulls",
  "gh api repos/o/r/pulls -X GET",
  "gh api repos/o/r/pulls -XGET",
  "gh api repos/o/r/pulls --method GET",
  "gh api repos/o/r/pulls --method=GET",
  "gh api repos/o/r/pulls --paginate --jq .[].number",
  "gh api repos/o/r/pulls -q .[].number",
  "gh api repos/o/r/pulls -i",
  'gh api repos/o/r/pulls -H "Accept: application/vnd.github+json"',
  'gh api repos/o/r/pulls/5/comments --jq "map(.user.login)"',
  // A `graphql` that is an option's value is not the endpoint.
  "gh api repos/o/r/pulls --jq graphql",
  "gh pr list",
  "gh pr list -L 5",
  "gh pr view 5",
  "gh -R o/r pr list",
  "gh --repo o/r pr view 5",
  "gh --repo=o/r issue list",
  "gh -- pr list",
  "gh search code graphql",
  "gh search issues api",
  "gh status",
  "gh release view v1",
  "gh repo view o/r",
];

describe("read-only gh: forms that send something other than a GET", () => {
  for (const command of [...API_WRITES, ...GH_WRITES]) {
    it(`refuses ${command}`, () => {
      for (const shell of SHELLS) {
        expect(denial(command, shell), `${command} (${shell ?? "unset"})`).toBeDefined();
      }
    });
  }

  for (const command of ALLOWED) {
    it(`still allows ${command}`, () => {
      for (const shell of SHELLS) {
        expect(denial(command, shell), `${command} (${shell ?? "unset"})`).toBeUndefined();
      }
    });
  }

  it("reads lower-cased words, as the allowlist passes them", () => {
    expect(ghApiDenial(["api", "x", "-ftitle=x"])).toMatch(/Only GET/);
    expect(ghApiDenial(["api", "x", "-xget"])).toBeUndefined();
    expect(ghApiDenial(["api", "x", "-xget", "-xpost"])).toMatch(/Only GET/);
    expect(ghApiDenial(["api", "x", "--jq", ".a"])).toBeUndefined();
  });
});
