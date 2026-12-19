---
section: changed
---

- **Full runs routine repository work without asking.** The `gh` writes that only change the project's own repo's issue and pull request pages (issue create, comment and edit; PR create, comment, edit, review and ready) and a `git push --force-with-lease` of an unprotected branch now run at Full. Auto still asks for them. Another repository, `gh pr merge`, releases, workflow runs, secrets, sign-ins, force pushes of `main` or the default branch, `--all`, tags, a plain `--force` and remote deletions keep asking, and the hard refusals stay.
- **Full and Unrestricted are spelled out.** The permissions picker, Settings and the Unrestricted confirmation say what each level runs and what stays refused, so Full (with its explicit allow rules) reads as the step below Unrestricted (which never asks).
