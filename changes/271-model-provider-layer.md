---
section: added
---

- **More model providers behind the router list.** The providers you add under Settings → Providers → Routers can now name their wire shape (OpenAI-compatible, Anthropic Messages or Google Gemini), where their key comes from (the OS keychain, an environment variable, or none for a local server) and which header carries it; existing routers keep working unchanged. Each entry's models still appear as full `<provider>/<model>` ids, and their keys never enter settings, transcripts or logs. Anthropic and Gemini entries are discovered through their own model-list endpoints, a bounded Models.dev catalog offers model suggestions, and local servers (Ollama, LM Studio, vLLM, SGLang, llama.cpp) can be probed on localhost with named not-running, wrong-port and auth states - nothing is installed. Credential-chain providers (Bedrock, Vertex, SAP, Snowflake) and subscription sign-ins are documented only; CodeDen never stores subscription tokens.
