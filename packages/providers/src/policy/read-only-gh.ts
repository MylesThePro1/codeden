/**
 * The `gh api` forms that make gh send something other than a GET, read the way gh's own
 * option parser reads them. The read-only allowlist (`./read-only-tools`, `ghDenial`) already
 * refuses a method other than GET and the field options as whole words; gh also reads
 *
 * - a short option with its value in the same word: `-fkey=value`, `-XPOST`;
 * - short options run together, the last one taking the rest of the word or the next word:
 *   `-ifkey=value`, `-iXPOST`, `-if key=value`;
 * - a repeated method, of which the last counts: `-X GET -X POST`;
 * - `--method`, `--field`, `--raw-field` and `--input` with their value after `=`.
 *
 * Every word is read, so a value that looks like an option is read as one too, and a doubt
 * only refuses more. A short option `gh api` doesn't have is refused as well (gh would fail on
 * it), and so is a request to the `graphql` endpoint, which gh sends as a POST.
 */

const GET_ONLY = "Only GET requests with gh api are allowed in a read-only session";

/** Short options of `gh api` that take no value: `-i` (`--include`). */
const SHORT_FLAGS = new Set(["i"]);
/**
 * Short options of `gh api` that take a value (the rest of the word, else the next word):
 * `-F`/`-f` fields, `-H` header, `-X` method, `-p` preview, `-q` jq, `-t` template and `-R`
 * repository. `-h` (help) reads as `-H` here, which only stops reading the word sooner.
 */
const SHORT_VALUED = new Set(["f", "h", "x", "p", "q", "t", "r"]);
/** Long options that send a body, and so a POST. */
const BODY_LONG = new Set(["--field", "--raw-field", "--input"]);
/** Long options of gh that take a value (`--repo o/r`), for finding the command it runs. */
const GH_VALUED = new Set([
  "--repo",
  "--hostname",
  "--jq",
  "--template",
  "--method",
  "--field",
  "--raw-field",
  "--input",
  "--header",
  "--preview",
]);

/** One word of `gh <args>`, and the option that took it as its value, if any. */
interface Word {
  text: string;
  takenBy?: string;
}

/**
 * The words of `gh <args>`, marking those an option takes as its value the way gh's parser
 * reads them: `--x value` and `-x value`, but not `--x=value` or `-xvalue`.
 */
function readWords(args: readonly string[]): Word[] {
  const words: Word[] = args.map((text) => ({ text }));
  let positionalOnly = false;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i] as Word;
    if (positionalOnly || word.takenBy !== undefined) continue;
    const text = word.text;
    if (text === "--") {
      positionalOnly = true;
    } else if (text.startsWith("--")) {
      const name = text.split("=")[0] as string;
      if (!text.includes("=") && GH_VALUED.has(name) && i + 1 < words.length) {
        (words[i + 1] as Word).takenBy = name;
      }
    } else if (text === "-h") {
      // gh's help: a boolean, so the next word is a command, not its value.
    } else if (text.startsWith("-") && text !== "-") {
      for (let k = 1; k < text.length; k += 1) {
        const c = text[k] as string;
        if (SHORT_FLAGS.has(c)) continue;
        if (!SHORT_VALUED.has(c)) break;
        if (k + 1 >= text.length && i + 1 < words.length) {
          (words[i + 1] as Word).takenBy = `-${c}`;
        }
        break;
      }
    }
  }
  return words;
}

/** The word gh runs as its command: the first one that is not an option or an option's value. */
function commandWord(words: readonly Word[]): string | undefined {
  for (const word of words) {
    if (word.takenBy !== undefined) continue;
    if (!word.text.startsWith("-") || word.text === "-") return word.text;
  }
  return undefined;
}

/** The first positional word after `command`, which for `gh api` is the endpoint. */
function endpointAfter(words: readonly Word[], command: string): string | undefined {
  let seen = false;
  for (const word of words) {
    if (word.takenBy !== undefined) continue;
    if (!seen) {
      if (word.text === command) seen = true;
      continue;
    }
    if (!word.text.startsWith("-") || word.text === "-") return word.text;
  }
  return undefined;
}

/**
 * Why `gh <args>` (lower-cased) may run a different command than the group the allowlist
 * checked, or undefined. An option written before the command's name can take the next word as
 * its value, so `gh --preview search api …` runs `api`, not `search`.
 */
export function ghCommandDenial(
  args: readonly string[],
  group: string | undefined,
): string | undefined {
  const command = commandWord(readWords(args));
  if (command === group) return undefined;
  return "gh may run a different command than the one checked here, so this is not allowed in a read-only session; put the command first (gh pr list …, gh api …) and its options after it";
}

/** True for the `graphql` endpoint, written with or without leading slashes or a query. */
const isGraphql = (word: string) => /^\/*graphql(?:[?#/].*)?$/i.test(word);

/**
 * Why `gh api <args>` (lower-cased) is refused beyond the whole-word rule, or undefined.
 * Refuses a body or method option however it is written, a short option gh doesn't have, and
 * the GraphQL endpoint.
 */
export function ghApiDenial(args: readonly string[]): string | undefined {
  const words = readWords(args);
  const methods: string[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const word = (words[i] as Word).text;
    if (word.startsWith("--")) {
      const at = word.indexOf("=");
      const name = at < 0 ? word : word.slice(0, at);
      if (BODY_LONG.has(name)) return GET_ONLY;
      if (name === "--method") {
        methods.push(
          at < 0 ? ((words[i + 1] as Word | undefined)?.text ?? "") : word.slice(at + 1),
        );
      }
      continue;
    }
    if (!word.startsWith("-") || word === "-") continue;
    for (let k = 1; k < word.length; k += 1) {
      const c = word[k] as string;
      if (SHORT_FLAGS.has(c)) continue;
      if (!SHORT_VALUED.has(c)) {
        return `gh api with the option ${word} is not allowed in a read-only session; use -X GET, -H, -q, -t, -i, --paginate or --jq`;
      }
      if (c === "f") return GET_ONLY;
      if (c === "x") {
        const rest = word.slice(k + 1);
        methods.push(
          rest ? rest.replace(/^=/, "") : ((words[i + 1] as Word | undefined)?.text ?? ""),
        );
      }
      break;
    }
  }
  if (methods.some((method) => method.toLowerCase() !== "get")) return GET_ONLY;
  const endpoint = endpointAfter(words, "api");
  if (endpoint !== undefined && isGraphql(endpoint)) {
    return "gh api graphql sends a POST, so it is not allowed in a read-only session; use gh's reading commands or a REST GET";
  }
  return undefined;
}
