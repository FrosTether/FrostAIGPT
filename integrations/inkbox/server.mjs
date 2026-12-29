import { createServer } from "node:http";
import { Inkbox } from "@inkbox/sdk";
import pg from "pg";
import { receiver, ledger } from "./relay.mjs";
import { team } from "./team.mjs";

async function main(env) {
  if (!env.DATABASE_URL || !env.INKBOX_API_KEY || !env.INKBOX_HANDLE) throw Error();
  const db = new pg.Pool({ connectionString: env.DATABASE_URL, max: 3, connectionTimeoutMillis: 5000 });
  db.on("error", () => console.error("Database connection unavailable"));
  const identity = await new Inkbox({ apiKey: env.INKBOX_API_KEY }).getIdentity(env.INKBOX_HANDLE);
  const { claim, reserve } = await ledger(db);
  const receive = receiver({ env, identity, claim, answer: team(env, reserve) });
  createServer(async (req, res) => {
    const end = code => res.writeHead(code).end();
    if (req.method === "GET" && req.url === "/health") return end(204);
    if (req.method !== "POST" || req.url !== "/inkbox/team") return end(404);
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 131072) return end(413);
        chunks.push(chunk);
      }
      end(await receive(Buffer.concat(chunks), req.headers));
    } catch {
      console.error("Inkbox request failed. Inspect delivery status before replay.");
      end(503);
    }
  }).listen(Number(env.PORT || 3000));
}
main(process.env).catch(() => {
  console.error("Startup failed. Check app secrets, lesson pack and database.");
  process.exit(1);
});
