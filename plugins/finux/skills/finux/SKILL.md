---
name: finux
description: Use when the person asks to ask Finux, Frost.it, or "all my AIs"/"the team" a question, wants a second opinion from GPT, Grok, Gemini or Muse, or wants their recent Finux answers.
---

# Finux (Frost.it)

Finux runs the person's own AIs (Claude, GPT, Grok, Gemini, Muse) with their own API keys, side by side. This plugin connects to it through the `finux` MCP server.

## Tools

- `ask_finux` with `question` and `ai`:
  - `ai: "team"` asks every AI the person has a key for and returns all answers, plus the final word from their admin AIs.
  - `ai: "claude" | "gpt" | "grok" | "gemini" | "muse"` asks one.
  - `ai: "auto"` (default) picks one.
- `recent_finux_answers` with optional `limit` (1-20) reads their latest questions and answers.

## How to use it

1. For a second opinion or a comparison, use `ai: "team"`. Summarize where the answers agree and where they differ, and say which AI said what.
2. Send only what the person wants shared. Questions and answers are saved in their Finux history.
3. If a tool says to sign in, tell them to run `/mcp`, pick `finux`, and sign in with their sound key (the WAV file plus passphrase) in the browser window that opens.
4. If an AI has no key, tell them to add one in Finux under "API keys and connectors" at https://frozengpt.finux.tech. Never ask them to paste an API key into this chat.

Sign-in tokens expire on their own and renew in the background; the person never shares a password with Claude.
