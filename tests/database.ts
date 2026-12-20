import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import type { D1Like } from "../lib/billing.ts";

// Use the same migrations and transaction boundary for Worker and billing tests.
export function database() {
  const raw = new DatabaseSync(":memory:");
  const dir = new URL("../db/", import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    raw.exec(readFileSync(new URL(file, dir), "utf8"));
  }
  const db: D1Like = {
    prepare: (sql) => ({
      bind: (...v) => {
        const st = raw.prepare(sql);
        return {
          first: async () => (st.get(...(v as any[])) as any) ?? null,
          run: async () => ({ meta: { changes: Number(st.run(...(v as any[])).changes) } }),
          all: async () => ({ results: st.all(...(v as any[])) as any[] }),
        };
      },
    }),
    async batch(statements) {
      raw.exec("BEGIN");
      try {
        const out = [];
        for (const st of statements) out.push(await st.run());
        raw.exec("COMMIT");
        return out;
      } catch (error) {
        raw.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { db, raw };
}
