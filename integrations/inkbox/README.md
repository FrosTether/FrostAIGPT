# FrostBox team replies for Grok Build

Grok Build can build and host this Node 24 service alongside FrostBox. The service uses LibreTY's FrostWAIV classifier and provider adapters from this repository. Grok Build plan usage does not supply a Grok API key. No xAI API calls, arbitrary code execution, cloud agent launches, or paid fallbacks are enabled here.

## One thread, one reply

| Private text | Handling |
| --- | --- |
| `/waiv Where is the picnic?` | Match against the local lesson pack only. |
| `/ask What should I bring?` | Use a matching lesson, otherwise ask one configured free-tier contributor. |
| `/team Review this plan` | Gather a local match and at most one outside draft. If enabled and within quota, Claude checks the draft and writes the single reply. |
| Everything else | Leave it with the existing direct-text assistant. |

Claude receives the current question and the available free draft. Sharing a matching lesson requires explicit opt-in. Without Claude, a team request returns a labeled fallback. The service never shares phone metadata or thread history with model providers. The text filter catches some obvious secrets but cannot determine sensitivity reliably. Use `/waiv` for local-only questions. Keep sensitive content out of remote requests.

## Grok Build integration brief

Open this branch from GitHub in Grok Build. Keep the existing site, voice webhook, call routing and operator access unchanged. Run this as a separate service with Postgres, or mount only `POST /inkbox/team` using the raw bytes before any JSON parser. The local imports require the full repository. Use Node 24 with the working directory set to `integrations/inkbox`. For a standalone service, install with `npm ci`, check with `npm test` and start with `npm start`. A successful `GET /health` returns 204 after startup. It does not test provider credit or delivery.

Use the app's private secrets panel. Do not add settings to Git, build logs or agent prompts.

| Setting | Purpose |
| --- | --- |
| DATABASE_URL | Postgres connection for receipt IDs and UTC daily counters. Use an isolated database. |
| INKBOX_API_KEY, INKBOX_HANDLE, INKBOX_ID | Identity-scoped SDK key, handle without @ and matching identity UUID. Use a fresh key if a previous one was exposed. |
| INKBOX_SIGNING_KEY | The identity webhook signing key. Use the existing one if other endpoints depend on it. |
| INKBOX_THREAD, INKBOX_ASSIGNMENT, OWNER_E164 | Exact private conversation, active assignment and owner's phone number. |
| WAIV_LESSONS | Private FrostWAIV JSON or JSONL export. Omission leaves an empty classifier. This service does not copy live D1 data. |
| GROQ_FREE_API_KEY or GEMINI_FREE_API_KEY | Dedicated unbilled project. Groq wins when both are set. The app cannot verify billing, so check the plan first. |
| CLAUDE_TEAM_KEY, CLAUDE_DAILY_CALLS | Optional API key and explicit daily request cap from 1 to 100. Off by default. Each attempted review consumes one slot. This is not a dollar limit. |
| SHARE_MATCH_WITH_CLAUDE | Only `yes` passes one matching lesson to Claude on a team request. |
| REPLIES_ENABLED | Only `yes` allows model calls and replies. Leave unset during staging. |

## Cutover and rollback

1. Start with replies disabled. Confirm owner and thread ownership and run the tests. Ensure only the signed endpoint is reachable by Inkbox. A login screen in front of it prevents webhook delivery. Never make an admin panel public to expose this route.
2. Add a single identity-scoped `imessage.received` subscription for the endpoint. Check delivery status with a harmless private text. Use a request timeout that allows two sequential model calls plus Inkbox reads. A 204 can also indicate an ignored message.
3. Before enabling replies, exclude the three command prefixes from the existing responder for that thread. Leave ordinary texts alone. Enable the relay, test a fictional local lesson, and confirm one response. Only test Claude with an approved quota and budget. Confirm any provider-specific charges separately.
4. To revert, disable the relay, remove its subscription, wait for in-flight requests to finish, then restore the original responder's command handling.

The relay checks the current assignment and latest message twice. A Postgres claim before inference and an Inkbox idempotency key suppress repeats. Events older than five minutes, group messages and attachments are ignored. A crash after a claim can lose a reply. Check delivery first, then send a new request if needed. The service does not retry uncertain sends.

[Inkbox webhook reference](https://inkbox.ai/docs/webhooks) · [Grok Build hosting](https://docs.grok.com/grok-bot/apps)
