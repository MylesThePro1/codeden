import { expect, it } from "vitest";
import { modelIdentity } from "../src/lib/model-names";

type Case = [
  id: string,
  name: string,
  maker: string | null,
  service: string | null,
  free?: boolean,
  date?: string | null,
];

const cases: Case[] = [
  ["opencode-go/beam-contributor", "Beam Contributor", "Reflection AI", "OpenCode Go"],
  ["kilo/reflection/beam-contributor", "Beam Contributor", "Reflection AI", "Kilo"],
  ["opencode/subq-savant-1.4-free", "SubQ Savant 1.4", "Subquadratic", "OpenCode Zen", true],
  ["opencode/iceman-free", "Iceman", null, "OpenCode Zen", true],
  ["opencode-go/deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "DeepSeek", "OpenCode Go"],
  ["freepi/deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "DeepSeek", "Freepi"],
  ["kilo/nvidia/nemotron-3.5:free", "Nemotron 3.5", "NVIDIA", "Kilo", true],
  ["kilo/nvidia/nemotron-3.5-lightning:free", "Nemotron 3.5 Lightning", "NVIDIA", "Kilo", true],
  ["nvidia/z-ai/glm-5.3-flash", "GLM 5.3 Flash", "Z.ai", "NVIDIA"],
  [
    "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b",
    "Nemotron 3.5 Lightning 30B A3B",
    "NVIDIA",
    "NVIDIA",
  ],
  ["claude-haiku-5-5", "Claude Haiku 5.5", "Anthropic", null],
  ["claude-opus-5-5", "Claude Opus 5.5", "Anthropic", null],
  ["claude-sonnet-5-6-20261214", "Claude Sonnet 5.6", "Anthropic", null, false, "Dec 14, 2026"],
  ["gemini-neon", "Gemini Helium", "Google", null],
  ["gemini-3.8-flash", "Gemini 3.8 Flash", "Google", null],
  ["google/gemini-helium", "Gemini Helium", "Google", "Google"],
  ["muse-ember-1.1", "Muse Ember 1.1", "Meta", null],
  ["opencode-go/muse-ember-1.1-free", "Muse Ember 1.1", "Meta", "OpenCode Go", true],
  ["opencode/hy4-flash-free", "HY4 Flash", "Tencent Hunyuan", "OpenCode Zen", true],
  ["opencode/iceman-free", "Iceman", null, "OpenCode Zen", true],
  ["opencode/free", "Free", null, "OpenCode Zen"],
  ["free", "DeepSeek V4.1 Flash", "DeepSeek", null, true],
  ["deepseek/deepseek-v4.1", "DeepSeek V4.1", "DeepSeek", null],
  ["deepseek-v4.1-flash-fast", "DeepSeek V4.1 Flash Fast", "DeepSeek", null],
  ["minimax/minimax-m2.5", "MiniMax M2.5", "MiniMax", null],
  ["zai/glm-5.3", "GLM 5.3", "Z.ai", null],
  ["qwen/qwen3.8-27b", "Qwen3.8 27B", "Qwen", null],
  ["ollama/qwen3.8:27b", "Qwen3.8 27B", "Qwen", "Ollama"],
  ["mistral-large-latest", "Mistral Large Latest", "Mistral", null],
  ["mistralai/devstral-2", "Devstral 2", "Mistral", null],
  ["tencent/hy4-flash", "HY4 Flash", "Tencent Hunyuan", null],
  ["xiaomi/mimo-v2-flash", "MiMo V2 Flash", "Xiaomi MiMo", null],
  ["grok-4.1-fast", "Grok 4.1 Fast", "xAI", null],
  ["openai/gpt-6.1-sol", "GPT 6.1 Sol", "OpenAI", null],
  ["gpt-6.1-sol-high", "GPT 6.1 Sol High", "OpenAI", null],
  ["gpt-6-nova-1214", "GPT 6 Nova", "OpenAI", null, false, "Dec 14"],
  ["moonshot/kimi-k3.1-pro-fast", "Kimi K3.1 Pro Fast", "Moonshot", null],
  ["kimi-k3.1-pro", "Kimi K3.1 Pro", "Moonshot", null],
  ["openrouter/auto", "Auto", null, "OpenRouter"],
  ["kilo/beam-contributor:free", "Beam Contributor", "Reflection AI", "Kilo", true],
  ["beam-contributor", "Beam Contributor", "Reflection AI", null],
  ["composer-2", "Composer 2", null, null],
  ["anthropic/claude-opus-5-5", "Claude Opus 5.5", "Anthropic", null],
  ["mystery", "Mystery", null, null],
  ["vercel-ai-gateway/openai/gpt-6.1-sol", "GPT 6.1 Sol", "OpenAI", "Vercel"],
  ["blockrun/deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "DeepSeek", "BlockRun"],
  ["default", "Default", null, null],
  ["subq-savant-1.4-free", "SubQ Savant 1.4", "Subquadratic", null, true],
  ["sonnet", "Sonnet", "Anthropic", null],
  ["kilo/x-unknown-maker-7b:free", "X Unknown Maker 7B", null, "Kilo", true],
];

it.each(cases)("reads %s as %s", (id, name, maker, service, free = false, date = null) => {
  const identity = modelIdentity(id, id === "free" ? "freecode" : undefined);
  expect(identity.name).toBe(name);
  expect(identity.maker?.name ?? null).toBe(maker);
  expect(identity.service?.name ?? null).toBe(service);
  expect(identity.free).toBe(free);
  expect(identity.date).toBe(date);
  expect(identity.raw).toBe(id);
});

it("keeps the raw id for an id with a space in it", () => {
  expect(modelIdentity("Claude Opus 5.6")).toEqual({
    name: "Claude Opus 5.6",
    maker: null,
    service: null,
    mark: null,
    free: false,
    date: null,
    raw: "Claude Opus 5.6",
  });
});

it("never puts a free flag into the name", () => {
  for (const id of ["kilo/a:free", "x-free", "iceman-free", "y_free"]) {
    expect(modelIdentity(id).name).not.toMatch(/free/i);
  }
});

it("shows the service's logo when nobody has said who made the model", () => {
  expect(modelIdentity("opencode-go/iceman-contributor").mark?.id).toBe("opencode-go");
  expect(modelIdentity("opencode-go/beam-contributor").mark?.id).toBe("reflection");
});
