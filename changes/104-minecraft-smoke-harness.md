---
section: added
---

- **Minecraft smoke checks.** A `.codeden/project.json` check can now be `{ "minecraft": { "command": ["java", "-jar", "server/paper.jar", "nogui"], "cwd": "server" } }`: CodeDen boots the Paper or mod server, waits for its ready line, sends `stop` to its stdin and passes only when it exits cleanly — a server that never gets ready, exits early or ignores `stop` fails the check, and its whole process tree is killed either way, so no Java is left running. The server's full log is written to `logs/codeden-minecraft-smoke.log` in the session folder, ready to attach to the pull request as evidence (the Control page's Proof shows it as test results). Accept the server's EULA in its folder first; CodeDen does not do that for you.
