---
section: added
---

- **Any ACP agent as a provider.** Settings → Providers can register any agent CLI that speaks the Agent Client Protocol on stdio (Gemini CLI, Grok, Kiro, Pi, Muse Code, fx, ...), with its command, arguments and the names of the environment variables it needs. It then appears with the built-in providers in the pickers, models and factory, driven by CodeDen's generic ACP client. Credentials live in the OS keychain, never in settings or transcripts, and its capabilities are only what the agent actually reports. Registered agents can be tested, edited and removed there, and the provider on/off switch applies to them like any other.
