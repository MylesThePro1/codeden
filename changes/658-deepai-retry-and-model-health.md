---
section: fixed
---

- **DeepAI sessions recover from overloaded, busy and failed services.** A turn that ends with "The inference service is overloaded", a busy model or an HTTP 5xx is now classified as retryable, so the automatic retry or the bounded endpoint retries carry it with backoff — it no longer fails outright. A model that is gone ("no longer available") or rejects requests is benched in model health and the work moves to the next model, instead of being picked again.
