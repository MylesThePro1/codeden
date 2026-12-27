---
section: changed
---

- **A PM's correction reaches the agent now, not after its queue.** `message_session` joins the running turn by default, or ends that turn and goes next where the provider cannot take a message mid-turn (DeepAI, freecode). `whenBusy: "queue"` still queues a separate next task.
