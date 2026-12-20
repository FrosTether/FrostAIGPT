# Frost.it Local

This folder is a standalone MIT-licensed inference client and optional private Signal bridge. Each operator runs their own copy. There is no central node registry, shared training, or federation. The model recipe customizes [Qwen2.5 1.5B Instruct](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct) (Apache-2.0). It uses existing model weights. The hosted Claude duet and local model are separate. Local questions do not enter the hosted history, paid APIs, D1 or connectors.

## Run on Linux

Use Node 24 and [Ollama](https://ollama.com/download). Keep Ollama on loopback. In a terminal start the local server with `OLLAMA_NO_CLOUD=1 ollama serve`. If using a system service, set that environment variable on the service and restart it instead. In the project root run

```sh
ollama pull qwen2.5:1.5b
ollama create frostit -f node/Modelfile
npm run local
```

The first download is about 1 GB. Each line is a new prompt. Use Ctrl+D to stop. The hosted downloads on [/local](https://frozengpt.finux.tech/local) work without a project checkout.

## Optional Signal bridge

Use a dedicated Signal account with [signal-cli](https://github.com/AsamK/signal-cli) on the same trusted computer. This is an unofficial integration. Run `signal-cli link -n FrostIt` and link the device from that account following signal-cli's instructions. Keep its local account directory private. Use `signal-cli listAccounts` to verify the account. Verify the sender's account UUID and safety number with your contact before enabling it. Do not use a group ID, display name or an unverified sender.

Supply FROST_SIGNAL_ACCOUNT (the dedicated bridge account in international + format) and FROST_SIGNAL_SENDER (the allowed sender's Signal account UUID) privately to the process. Launch `npm run signal` on that host. No inbound port is needed. From the approved sender, send a direct message to the dedicated account starting with `!frost `. Only text commands of up to 4,000 characters are processed. Replies are limited to 3,500 characters. The 512 most recent message timestamps are deduplicated in memory. Restarting clears that history.

Signal encrypts the transport. The linked device decrypts incoming messages, and passes the command text to local Ollama. Anyone controlling that host can access the messages and account. Keep the host trusted. Stop with Ctrl+C and unlink the device in Signal to remove access. Signal credentials, account data and logs do not belong in this repository.
