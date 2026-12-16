---
section: added
---

- **Allow open/free models on private projects (Settings → General → Model data use).** Off by default, so models that may train on what they are sent stay blocked on private projects. Turning it on for a project makes those models eligible there everywhere models are chosen — session start, the model picker (which marks them blocked while it is off), the factory, and automatic failover. The setting warns that those providers may use session data for training, and a session that runs on such a model is recorded on the session and logged on the server (project, model and provider only).
