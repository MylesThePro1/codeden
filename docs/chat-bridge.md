# Chat bridge: notices in Discord, Slack or Telegram

CodeDen can post the inbox items that wait on you to a chat service you already use, so an
approval, a question, a PR that only you can merge or a failed run reaches your phone. It is
**one-way**: CodeDen sends notices, and the chat service never sends anything back. Deciding an
approval from chat is the separate, scoped-token path described below.

CodeDen creates no account, ships no bot and submits nothing to an app directory: you make
the webhook (or the bot) in your own workspace, and paste its secret into CodeDen.

## Setting it up

Settings › Notifications › **Chat bridge**, on the computer running CodeDen:

1. Pick **Discord**, **Slack** or **Telegram**.
2. Paste the secret and save it:
   - **Discord**: a channel's incoming webhook URL (Channel settings › Integrations › Webhooks).
   - **Slack**: an incoming webhook URL (your Slack app's Incoming Webhooks).
   - **Telegram**: a bot token from [@BotFather](https://t.me/BotFather), and the chat id the
     bot posts to (send the bot a message, or add it to the group, to give it one; group ids can
     be negative). The bot must be allowed to write in that chat.
3. Turn **Send notices** on.
4. Press **Send test** and check the chat.

The bridge posts one message per inbox item version that waits on a person:

- approvals and questions (with the inbox item id, so a bot can decide them - see below);
- PRs that only a person can merge, conflicts, budget alerts, high-priority notices;
- failed runs and other failure news.

It leaves alone what the factory handles itself, automation results and ordinary notices
(`InboxNotify` `factory` and `automation`): those stay in the inbox. A resolved item is not
posted again, and a repeat failure (the same item updated) is posted once more.

## What is stored, and where

- The **webhook URL or bot token** is a password: it is kept in the OS keychain under
  `chat-bridge.discord`, `chat-bridge.slack` or `chat-bridge.telegram`, one per service, so
  switching services keeps each one until you clear it. It is never written to
  `chat-bridge.json`, an event, a log or an API response, and CodeDen can't show it again.
- `<home>/chat-bridge.json` (owner-only) holds the switch, the chosen service, the Telegram chat
  id and what was posted (so a restart doesn't repeat old notices). It holds no secret.
- **Clearing** the secret deletes it from the keychain. Revoke a Discord/Slack webhook in the
  service itself when you stop using it, or reset a Telegram bot token with @BotFather.

The bridge is managed **on the computer only**: the API refuses a signed-in remote device, so a
phone browser can see and use CodeDen but can't redirect your notices.

## What leaves the computer

The notice text goes to the chat service you chose: the item's title, a shortened body, the
project name and, for approvals and questions, the inbox item id. Treat the chat channel with the
same care as the inbox: it can name commands, files and PRs. A Discord message never mentions
`@everyone` or `@here` (CodeDen sends no mentions at all), but the channel's own audience still
reads it.

The bridge requires an `https://` webhook URL. The Telegram token travels in the request URL to
`api.telegram.org`; CodeDen never logs that URL, and errors only say the service and the status.

## Approvals from chat

The bridge posts notices; it does not add buttons. Buttons and commands belong to the bot you
run, and a bot acts like any other external agent, with a **scoped token** from
[remote-agents.md](remote-agents.md) (issue #176):

1. Create a token with the `control` scope, labelled for the bot (for example `phone-bot`).
   CodeDen keeps only its hash; save the token in the bot's own config.
2. Point the bot at `http://127.0.0.1:<port>/remote/mcp` (or your HTTPS tunnel) with the bearer
   token.
3. When a notice with an inbox item id arrives, the bot can call:
   - `list_inbox` - what is waiting, with the ids;
   - `resolve_approval` - `allow_once`, `allow_session` or `deny`, with the item id;
   - `answer_question` - the answers, with the item id;
   - `send_session_message` - a follow-up to the session.

Every action goes through the same inbox rail as a click in the app: the session gets the
decision, the item records `decidedBy: "remote"` and the token's label, and the event log gets a
`remote_agent.action` audit row naming it. Scoping narrows your authority and never widens it:

- a `read` token can't decide anything;
- approving **access to secrets** is refused to every remote token and stays with you at the
  computer;
- an approval whose request is no longer in the transcript is refused rather than approved
  blind;
- a bot can't approve its own request, manage tokens, read CodeDen's files or change settings.

Never put a token in a chat message, and never let a bot treat message text as an instruction
to an agent: the agent sees only what the approval rail or a session message delivers, with the
usual trust checks.

## Not in this slice

- Inbound webhooks or long-polling from CodeDen itself, and Allow/Deny buttons drawn by
  CodeDen (the bot owns those).
- Microsoft Teams, email, iMessage and push notifications; see `competitive-gaps.md` §5.3.
