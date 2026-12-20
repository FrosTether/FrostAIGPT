#!/usr/bin/env python3
"""Prepare the Wear bridge in an existing local FrostAIGPT source checkout.
Does not deploy Workers, run migrations, change credentials, or commit/push.
"""
from pathlib import Path
import argparse, shutil, sys
p=argparse.ArgumentParser()
p.add_argument("checkout", type=Path)
args=p.parse_args()
root=args.checkout.resolve()
source=root/"src/app.ts"
migration=root/"db/0099_wear_pairing.sql"
module=root/"lib/wear.ts"
here=Path(__file__).resolve().parent
s=source.read_text(encoding="utf-8")
if module.exists() or migration.exists() or 'from "../lib/wear.ts"' in s:
    sys.exit("Wear bridge already exists or a target conflicts. Stop and review.")
needles=[
('import { govern } from "../lib/governor.ts";','import { govern } from "../lib/governor.ts";\nimport { handleWear } from "../lib/wear.ts";'),
('async function callTool(env: Env, db: D1Like, user: User, name: string, args: any, deps: Deps, now: number)', 'async function callTool(env: Env, db: D1Like, user: User, name: string, args: any, deps: Deps, now: number, wearRequestId?: string)'),
('requestId: crypto.randomUUID(), providers, crossReview: false','requestId: wearRequestId ?? crypto.randomUUID(), providers, crossReview: false, ...(wearRequestId ? {intent:"build"} : {})'),
('  const connect = await handleConnect(req, env, db, url, deps, now);','''  const wear = await handleWear(req, {
    db, now, currentUser: (r) => currentUser(r, db, now),
    siteAccess: (uid) => siteAccess(db, env, uid),
    ask: (u, question, ai, requestId) => callTool(env, db, u as User, "ask_finux", {question,ai}, deps, now, requestId),
    recent: (u, limit) => callTool(env, db, u as User, "recent_finux_answers", {limit}, deps, now),
  });
  if (wear) return wear;
  const connect = await handleConnect(req, env, db, url, deps, now);''')]
for old,new in needles:
    if s.count(old)!=1:sys.exit("Unrecognized Frost.it source; no changes written. Review and migrate manually.")
    s=s.replace(old,new,1)
if not (root/"lib").is_dir() or not (root/"db").is_dir():sys.exit("Expected Frost.it directory structure not found.")
shutil.copyfile(here/"wear.ts",module)
shutil.copyfile(here/"wear.sql",migration)
source.write_text(s,encoding="utf-8")
print("Local Frost.it bridge prepared. Review git diff, run tests, then follow normal deployment and D1 migration procedure.")
