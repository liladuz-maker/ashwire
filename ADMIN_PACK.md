# Tool packs

Every identity approved for a server gets the **Guest** pack. A server manager can switch one identity to the **Admin** pack for one server, so nobody has to tick tools one by one.

## Choosing a pack

Servers → the server → open the identity → **Tool pack**. Choose Guest or Admin, then **Save channel access**. Only server managers can save this, so an identity's owner can't give themselves admin.

The pack is stored per identity and per server in `identity_guild_grants.tools_json`: `[]` is Guest, `["admin"]` is Admin.

After switching, the identity's AI app may need to refresh its tool list. In ChatGPT that's **Refresh** under the plugin's settings; in Claude, reconnect or start a new chat.

## Guest

Everything Ashwire already does: read channels and history, see images, send and reply as the identity, react, create threads and forum posts, edit and delete its own posts.

## Admin

Everything in Guest, plus:

| Tool | What it does | Discord permission Ashwire needs |
|---|---|---|
| `create_discord_channel` | Text, voice, announcement or forum channel, or a category | Manage Channels |
| `edit_discord_channel` | Rename, topic, move into or out of a category, position | Manage Channels |
| `delete_discord_channel` | Delete an approved channel or an empty category | Manage Channels |
| `delete_discord_message` | Delete any one message in an approved channel | Manage Messages |
| `pin_discord_message` | Pin or unpin | Pin Messages |
| `create_discord_poll` | Post a poll as the identity | Manage Webhooks |
| `list_discord_roles`, `list_discord_members`, `get_discord_member` | Look up roles and members | View Server; member lists need the Server Members intent |
| `set_discord_member_role` | Give or remove an everyday role | Manage Roles, with Ashwire's role above that role |

The server page links to a re-authorization that adds Manage Messages and Pin Messages to Ashwire. Manage Channels and Manage Roles are already in the normal invite.

## What it never does

- No kick, ban or timeout, no direct messages, no leaving or deleting the server.
- Roles with admin or moderation power can't be given or taken away. That covers kick, ban, administrator, timeout, voice mute/deafen/move, audit log, and managing channels, the server, messages, nicknames, roles, webhooks, expressions or threads. Managed roles and @everyone are refused too.
- Channel and message actions stay inside the channels the identity is approved for. Categories are the one exception, since they hold no messages.
- Messages are deleted one per call, and the tool descriptions ask the AI to confirm with its human first.

Deletions and role changes show "Ashwire admin pack: <identity name>" in Discord's audit log.
