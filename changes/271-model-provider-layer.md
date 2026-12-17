---
section: added
---

- **Model providers you add yourself.** Settings now has direct model-provider presets for OpenAI-compatible endpoints (OpenAI, xAI, Groq, local Ollama and more), Anthropic's Messages shape and Google's Gemini shape. A preset is a name, a URL and where its key lives - the OS keychain or an environment variable, never settings.json - and its models appear as full `<preset>/<model>` ids in the picker under agents that can take custom providers (OpenCode today). Discover a preset's models from its own model endpoint, with the Models.dev catalog as a fallback and a named reason when an endpoint is down. Local servers (Ollama, LM Studio, vLLM, SGLang, llama.cpp) are probed on localhost with short timeouts and named states; nothing is installed. Routers such as FreeLLMAPI or LiteLLM use the same OpenAI-compatible preset.
