// Cloudflare Worker entry. The browser app is bundled in at build time.
import { handle, type Env } from "./app.ts";
import { scheduledWorkerProbe } from "../lib/worker-pool.ts";
// @ts-ignore virtual modules provided by scripts/build.mjs
import html from "virtual:html";
// @ts-ignore
import js from "virtual:js";
// @ts-ignore
import css from "virtual:css";
// @ts-ignore
import sw from "virtual:sw";
// @ts-ignore
import manifest from "virtual:manifest";
// @ts-ignore
import icons from "virtual:icons";

// @ts-ignore virtual module provided by scripts/build.mjs
import local from "virtual:local";
// @ts-ignore Cookie, the personal assistant page
import cookie from "virtual:cookie";

const assets = { local: JSON.parse(local as string), html: html as string, js: js as string, css: css as string, sw: sw as string, manifest: manifest as string, icons: JSON.parse(icons as string) as Record<string, string>, cookie: JSON.parse(cookie as string) as { html: string; js: string; css: string } };

export default {
  // A cron event can only dispatch public sample work after the owner opts in.
  // No cron trigger or production configuration is created by this code.
  async scheduled(_event: unknown, env: Env): Promise<void> {
    await scheduledWorkerProbe(env.DB, env.FROZEN_WORKER_PINS, env.FROZEN_WORKER_AUTO);
  },
  fetch(req: Request, env: Env): Promise<Response> {
    return handle(req, env, assets);
  },
};
