---
section: added
---

- **Freebuff lists every model its own `/model` menu offers, and CodeDen picks the chosen one through that menu.** The list is read from the CLI itself when the models are refreshed, with each row's hour cost or unlimited status as the menu shows it (`2x hours per hour`, `Unlimited`). Automatic sending opens Freebuff's own `/model` menu and picks the row before sending; `freebuff` keeps running whatever Freebuff has selected. When a model has no hours left, the turn fails with Freebuff's own message instead of waiting out the send deadline, and Freebuff's spending questions are left on screen for a person to answer.
