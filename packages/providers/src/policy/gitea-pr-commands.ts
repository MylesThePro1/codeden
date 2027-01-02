// Fork (Gitea and Forgejo forge): `gt` and `tea` for `pull-request-commands.ts`.

/** Their options that choose the host, the folder or a git remote. */
export const GITEA_ELSEWHERE = ["--host", "--cwd", "--remote", "--login"];
/** Their options with a value that `gh` doesn't have. */
export const GITEA_VALUED = [
  ...GITEA_ELSEWHERE,
  ..."--user --sudo --attachment --deadline --topic --max-pages --output-file".split(" "),
  ..."--description --assignees --labels --milestones -L".split(" "),
];

/** `tea`'s short options that mean something else in `gh`. */
const TEA_SHORT: Record<string, string> = {
  "-r": "--repo",
  "-R": "--remote",
  "-l": "--login",
  "-d": "--description",
};

/** The arguments of a Gitea CLI's command as `gh` would take them; those of `gh` as they are. */
export function asGhArgs(bin: string, args: string[]): string[] {
  if (bin !== "gt" && bin !== "tea") return args;
  const words = args.map((a) => a.replace(/^(https?:\/\/[^/]+)?\/?api\/v1\//, "$1/"));
  if (bin === "gt") return words;
  const [group = "", verb = "", ...rest] = words;
  // `tea api -d <json>` sends a body, as `--input` does.
  if (group === "api") return words.map((a) => a.replace(/^(-d|--data)(?=$|=)/, "--input"));
  // `tea pulls c` is `pr create`.
  return [
    /^(pulls?|pr)$/.test(group) ? "pr" : group,
    verb === "c" ? "create" : verb,
    ...rest.map((a) => a.replace(/^-[rRld](?=$|=)/, (short) => TEA_SHORT[short] ?? short)),
  ];
}
