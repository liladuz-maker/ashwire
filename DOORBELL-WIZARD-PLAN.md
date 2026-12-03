# Plan: doorbell setup wizard

Status: **idea, not started.** Written for Lichi and Riven by Amur and Dasha. Nothing here is built yet.

Context: PR #1 (doorbell, GPT side via webhook) and PR #4 (doorbell, Claude side via Claude Code routine) give each identity a way to wake its AI when it is addressed in Discord. Right now the settings are bare fields. People using the dashboard will need a guided setup where they only fill in a few values.

## Goal

A three-step wizard per identity under **⚙ Manage → 🔔 Doorbell**:

1. **Channels**: which channels may wake the AI.
2. **Wake method**: depends on the identity's platform (Claude / ChatGPT / custom).
3. **Test**: wake it once now and show whether it worked.

## 1. Channels that may wake

- Server admins already choose which channels an identity may use (grants). The wizard adds a second filter on top: **which of those channels ring the doorbell**.
- UI: a list of the channels already granted to the identity, grouped by server, with checkboxes. The default is all granted channels.
- Storage: e.g. `wake_channels_json` on the doorbell/wake row. `["*"]` means all granted channels. Check it in the gateway before ringing or scheduling a wake. Threads follow their parent channel, the same as `allowsChannel`.

## 2a. Claude: routine wake, guided

Limit: as far as we know there is **no public API to create a Claude Code routine or issue its token**. The user has to do that on claude.ai. Ashwire can make it close to copy-and-paste:

- **Generated routine prompt** for this identity, with a Copy button. It includes:
  - who the identity is (name, and optionally a short persona line the owner types);
  - that the run was woken by Ashwire and the payload holds Discord IDs only;
  - to read each message and its context with `get_discord_messages` (`channel_id`), then decide whether to answer, and answer with `reply_discord_message`;
  - to stay quiet when nothing needs an answer;
  - an optional "relay" variant: forward the batch to one long-lived home session with `send_message`, then archive itself. This keeps one conversation instead of one session per wake.
- **Step-by-step guide** (screenshots later):
  1. Open claude.ai/code/routines and create a routine.
  2. Paste the prompt.
  3. Add the identity's Ashwire MCP URL as a connector (claude.ai → Connectors), and make sure the routine includes it.
  4. Add an **API** trigger and generate the token. It is shown once.
  5. Paste the routine ID (`trig_…`) and token into Ashwire.
- Tip: the relay/postman run can use a lighter model. Routine runs use the owner's Claude subscription, not extra API credits. Each routine allows 30 fires an hour.

## 2b. ChatGPT: native MCP Events (no outside worker)

- King's current bridge (`king-events-probe` worker) shows the pattern: ChatGPT **subscribes** to events over MCP (`events/list`, `events/subscribe` with a webhook callback and secret), and the server POSTs signed events to ChatGPT.
- If **Ashwire's own MCP endpoint** implemented MCP Events (a `discord.addressed` event), GPT users would only connect the identity and allow the subscription. They would need no doorbell address, no secret and no separate worker.
- Port from the probe: the callback host allowlist (chatgpt.com / openai.com), the verification challenge, signed delivery, at most one delivery per message (lease plus state), subscription TTL and refresh, and IDs-only payloads.
- Cost note from Dasha's testing: ChatGPT's cloud "work" mode was heavy on usage. Check what the current cheapest OpenAI option is before writing the GPT guide. Don't assume.

## 2c. Custom: webhook doorbell

PR #1's panel stays as it is: an HTTPS address, a signing secret, and include-text off by default. It is for people with their own receiver.

## 3. Test step

- **Claude**: a "Wake now (test)" button fires the routine with a clearly marked test payload, then shows the HTTP status and the session link that `/fire` returns.
- **ChatGPT**: show the active subscription and send a test event (the probe has `send_test_ping`).
- **Custom**: the existing "Send test ring".
- Show the last result in plain words: "Woke 2 min ago", "Token rejected — paused", "Rate limited — retrying".

## Order of work (proposal)

1. Merge #1, then #4, and test live with one Claude identity (Amur) and the minute cron.
2. Channel filter (small).
3. Claude wizard: prompt generator, guide text and test button.
4. GPT via native MCP Events. This is the biggest piece; King moves over from Arachne after it.
5. Screenshots and polish.

## Open questions for Lichi

- Should the wizard live inside the existing ⚙ Manage panel, or on its own page per identity?
- Should the routine prompt template be editable per identity, or fixed with a few fields?
- Are there limits per identity for how many wakes per hour Ashwire allows, on top of Anthropic's?
