---
section: added
---

- **Models are checked as they recover, and work switches back up to them.** When a model hits its usage limit or its endpoint stays unavailable, CodeDen now benches that model for every session (starting at two minutes, doubling each time it still fails, up to thirty), then probes it with a cheap check — never a real turn — once the bench expires. When a higher model in the list answers again, the session moves back up to it between turns (after at least five minutes on the current model), with a notice saying why; the branch, history and queued messages carry over as with any model switch. A restart keeps the bench instead of immediately trying the dead model again. Models that may train are still never chosen for projects that block them, and the checks can be turned off in Settings → Providers ("Switch back up when a higher model is healthy again").
