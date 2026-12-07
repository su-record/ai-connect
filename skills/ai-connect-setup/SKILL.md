---
name: ai-connect-setup
description: Connect the installed AI Connect plugin to Pickle during first-time setup or when the user asks to change its relay.
---

Ask for the user's own HTTPS relay URL or whether they use a Vica hosting token. Reuse any connection choice they already gave. For Vica, ask the user to enter the token in the terminal prompt.

Use `mcp/setup.js` from this plugin. Resolve it from the plugin root two directories above this skill's folder. For a user-supplied URL, run `node <absolute-path-to-setup.js> --url <url>`. If the server asks for a token, guide the user to run the same command in their own terminal. For Vica use `node <absolute-path-to-setup.js> --hosted` in the user's terminal. The script keeps token characters hidden, verifies read-only access, and saves the settings privately on this computer. Keep the raw token and relay responses out of the conversation and logs.

Once setup succeeds, open a new local Codex chat and use `list_pickle_messages` with `limit: 1` to verify the installed plugin. Report success or the remaining connection step without printing inbox contents. Use `ask_pickle` only for a request the user wants sent to Pickle.
