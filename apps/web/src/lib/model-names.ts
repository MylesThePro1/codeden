/** A model maker or a service, by the id its logo is bundled under, and the name to show. */
export interface Brand {
  id: string;
  name: string;
}

/** A model id read into what to show: its name, who made it, who serves it and its flags. */
export interface ModelIdentity {
  name: string;
  maker: Brand | null;
  /** The service that runs the model when it is routed through one (OpenCode Go, Kilo…). */
  service: Brand | null;
  /** Whose logo to show: the maker, or the service for a model whose maker is secret (Iceman). */
  mark: Brand | null;
  /** A free model: `:free`, `-free`, or freecode's own free route. */
  free: boolean;
  /** A date the id carries, for a quiet suffix: "Dec 14, 2026", or "Dec 14" without a year. */
  date: string | null;
  raw: string;
}

const MAKER_NAMES: Readonly<Record<string, string>> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  meta: "Meta",
  deepseek: "DeepSeek",
  minimax: "MiniMax",
  zai: "Z.ai",
  qwen: "Qwen",
  mistral: "Mistral",
  nvidia: "NVIDIA",
  tencent: "Tencent Hunyuan",
  xiaomi: "Xiaomi MiMo",
  xai: "xAI",
  moonshot: "Moonshot",
  reflection: "Reflection AI",
  subquadratic: "Subquadratic",
};

/** Vendor segments inside an id (`z-ai/glm-5.3`) and the maker each one stands for. */
const VENDORS: Readonly<Record<string, string>> = {
  anthropic: "anthropic",
  openai: "openai",
  google: "google",
  meta: "meta",
  "meta-llama": "meta",
  deepseek: "deepseek",
  "deepseek-ai": "deepseek",
  minimax: "minimax",
  zai: "zai",
  "z-ai": "zai",
  qwen: "qwen",
  mistral: "mistral",
  mistralai: "mistral",
  nvidia: "nvidia",
  tencent: "tencent",
  xiaomi: "xiaomi",
  xai: "xai",
  "x-ai": "xai",
  moonshot: "moonshot",
  moonshotai: "moonshot",
  reflection: "reflection",
  "reflection-ai": "reflection",
  subquadratic: "subquadratic",
  subq: "subquadratic",
};

const SERVICE_NAMES: Readonly<Record<string, string>> = {
  opencode: "OpenCode Zen",
  "opencode-go": "OpenCode Go",
  kilo: "Kilo",
  openrouter: "OpenRouter",
  nvidia: "NVIDIA",
  google: "Google",
  blockrun: "BlockRun",
  freepi: "Freepi",
  "vercel-ai-gateway": "Vercel",
  ollama: "Ollama",
  freecode: "freecode",
  freebuff: "Freebuff",
  deepai: "DeepAI Code",
};

/** The maker of a model whose id starts with one of these families (`glm-5.3`, `hy4`). */
const FAMILIES: Readonly<Record<string, string>> = {
  claude: "anthropic",
  opus: "anthropic",
  sonnet: "anthropic",
  haiku: "anthropic",
  gpt: "openai",
  gemini: "google",
  gemma: "google",
  muse: "meta",
  llama: "meta",
  deepseek: "deepseek",
  minimax: "minimax",
  glm: "zai",
  qwen: "qwen",
  mistral: "mistral",
  devstral: "mistral",
  codestral: "mistral",
  nemotron: "nvidia",
  hy: "tencent",
  mimo: "xiaomi",
  grok: "xai",
  kimi: "moonshot",
  moonshot: "moonshot",
  beam: "reflection",
  subq: "subquadratic",
};

/** Codenames the providers still list under, with the name they are sold as. */
const CODENAMES: Readonly<Record<string, string>> = {
  "gemini-neon": "Gemini Helium",
};

/** freecode's `free` route is DeepSeek V4.1 Flash. */
const FREECODE_FREE_NAME = "DeepSeek V4.1 Flash";

const WORDS: Readonly<Record<string, string>> = {
  gpt: "GPT",
  glm: "GLM",
  mimo: "MiMo",
  minimax: "MiniMax",
  deepseek: "DeepSeek",
  subq: "SubQ",
  xai: "xAI",
  ai: "AI",
  hy: "HY",
  api: "API",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const titleCase = (s: string) => s.split(/[-_]/).filter(Boolean).map(capitalize).join(" ");
const isNumber = (s: string) => /^\d+(\.\d+)*$/.test(s);

/** One token of a readable name: `v4.1` → V4.1, `hy4` → HY4, `27b` → 27B, `opus` → Opus. */
function nameToken(token: string): string {
  const lower = token.toLowerCase();
  if (/^v\d[\d.]*$/.test(lower)) return `V${lower.slice(1)}`;
  if (/^\d+(\.\d+)*b$/.test(lower)) return lower.toUpperCase();
  const split = lower.match(/^([a-z]+)(\d[\d.]*b?)$/);
  if (split) {
    const letters = split[1] ?? "";
    return `${WORDS[letters] ?? capitalize(letters)}${(split[2] ?? "").replace(/b$/, "B")}`;
  }
  return WORDS[lower] ?? capitalize(token);
}

/** A model name's words, with version parts joined: `claude-haiku-5-5` → Claude Haiku 5.5. */
function readableName(base: string): string {
  const out: string[] = [];
  for (const part of base.split(/[-_\s]+/).filter(Boolean)) {
    const previous = out.at(-1);
    if (previous && isNumber(previous) && isNumber(part)) {
      out[out.length - 1] = `${previous}.${part}`;
      continue;
    }
    out.push(nameToken(part));
  }
  return out.join(" ");
}

/** A date at the end of an id: `-20261214` (a full date) or `-1214` (month and day). */
function takeDate(base: string): { base: string; date: string | null } {
  const full = base.match(/-(\d{4})(\d{2})(\d{2})$/);
  if (full) {
    const [, year, month, day] = full;
    const m = Number(month);
    if (m >= 1 && m <= 12 && Number(day) >= 1 && Number(day) <= 31)
      return {
        base: base.slice(0, full.index),
        date: `${MONTHS[m - 1]} ${Number(day)}, ${year}`,
      };
  }
  const short = base.match(/-(\d{2})(\d{2})$/);
  if (short) {
    const m = Number(short[1]);
    const d = Number(short[2]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31)
      return { base: base.slice(0, short.index), date: `${MONTHS[m - 1]} ${d}` };
  }
  return { base, date: null };
}

const brandOf = (id: string): Brand => ({ id, name: MAKER_NAMES[id] ?? titleCase(id) });

/**
 * Reads a model id into what to show. `opencode-go/deepseek-v4.1-flash` is "DeepSeek V4.1 Flash"
 * by DeepSeek, served by OpenCode Go; `kilo/nvidia/nemotron-3.5:free` is free. Ids the rules don't
 * know come out as a tidy title, with the raw id kept for tooltips.
 */
export function modelIdentity(id: string, providerId?: string): ModelIdentity {
  const raw = id;
  let rest = id.trim();
  if (/\s/.test(rest))
    return { name: rest, maker: null, service: null, mark: null, free: false, date: null, raw };

  let free = false;
  if (/[:_-]free$/i.test(rest)) {
    free = true;
    rest = rest.replace(/[:_-]free$/i, "");
  }

  const segs = rest.split("/").filter(Boolean);
  const head = (segs[0] ?? "").toLowerCase();
  let service: Brand | null = null;
  let maker: Brand | null = null;
  if (segs.length > 1) {
    if (SERVICE_NAMES[head]) service = { id: head, name: SERVICE_NAMES[head] };
    else if (VENDORS[head]) maker = brandOf(VENDORS[head]);
    else service = { id: head, name: titleCase(head) };
  }
  // `nvidia/z-ai/glm-5.3`: the vendor sits between the service and the model.
  const vendor = segs.length > 2 ? VENDORS[(segs[1] ?? "").toLowerCase()] : undefined;
  if (vendor) maker = brandOf(vendor);

  const tail = (segs.at(-1) ?? "").toLowerCase();
  if (providerId === "freecode" && tail === "free")
    return {
      name: FREECODE_FREE_NAME,
      maker: brandOf("deepseek"),
      service,
      mark: brandOf("deepseek"),
      free: true,
      date: null,
      raw,
    };

  const [withoutTag = "", tag] = tail.split(":");
  const dated = takeDate(withoutTag);
  const words = CODENAMES[dated.base] ?? readableName(dated.base);
  const name = [words, tag ? nameToken(tag) : ""].filter(Boolean).join(" ") || raw;

  const family = FAMILIES[dated.base.match(/^[a-z]+/)?.[0] ?? ""];
  maker ??= family ? brandOf(family) : null;

  return { name, maker, service, mark: maker ?? service, free, date: dated.date, raw };
}
