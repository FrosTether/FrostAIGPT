// Rank using local intent examples. Only look up catalogs, never generate
// completions here. Catalog access does not imply billing or inference access.
import { fit } from "./waiv-fit.mjs";
type ID = "anthropic" | "openai" | "gemini" | "xai" | "meta" | "groq" | "deepseek" | "github" | "mistral";
const families: Record<ID, RegExp> = {
  openai: /^(gpt-|o[134](?:-|$))/i, anthropic: /^claude-/i, gemini: /^gemini-/i,
  xai: /^grok-/i, meta: /^(?:meta[.\/-])?(muse|llama)/i,
  // Groq hosts many open models (Llama, gpt-oss, Qwen, Kimi); speech and guard models are left out.
  groq: /^(?!.*(whisper|orpheus|tts|playai|guard|compound|distil))[\w.\/:-]+$/i,
  deepseek: /^deepseek-/i, github: /./, mistral: /^(mistral|codestral|magistral|ministral|pixtral|devstral)/i,
};
// Groq's pick: Meta's Llama first (Jacob asked for Llama), then gpt-oss.
const prefer: Partial<Record<ID, RegExp[]>> = { groq: [/llama-4-maverick/i, /llama/i, /gpt-oss-120b/i, /gpt-oss/i] };
const aliases: Record<ID, RegExp> = {
  openai: /\b(gpt|openai|chatgpt)\b/i, anthropic: /\b(claude|anthropic)\b/i,
  gemini: /\bgemini\b/i, xai: /\b(grok|xai)\b/i, meta: /\bmuse\b/i, groq: /\b(groq|llama)\b/i, deepseek: /\bdeepseek\b/i, github: /\b(copilot|github)\b/i, mistral: /\bmistral\b/i,
};
// Gemini leads where it's strong and is the first fallback elsewhere (Jacob, Dec 20).
// Groq (fast Llama) sits mid-table here; Auto moves it to the front for quick questions (lib/frozen.ts).
export const ordering: Record<string,ID[]> = {
  writing: ["anthropic","gemini","openai","meta","xai","groq","mistral","deepseek","github"],
  code: ["openai","gemini","anthropic","deepseek","github","xai","groq","mistral","meta"],
  visual: ["gemini","openai","anthropic","xai","meta","groq","mistral","github","deepseek"],
  critique: ["xai","gemini","anthropic","openai","deepseek","groq","meta","mistral","github"],
  ideas: ["gemini","meta","groq","openai","xai","anthropic","mistral","deepseek","github"],
  general: ["gemini","anthropic","openai","xai","groq","meta","deepseek","mistral","github"],
};
const hints: Record<string,string[]> = {
  code: ["code","debug","debug code","fix this bug","write code","build an app","build a website","write tests","rust","python","typescript","write a function"],
  writing: ["rewrite","edit","write an email","edit this email","summarize this text","review this document","rewrite my message"],
  visual: ["screenshot","analyze this screenshot","explain this diagram","describe this image","read this photo","chart"],
  critique: ["critique","find flaws","give a counterargument","argue against","challenge this idea","critique this plan"],
  ideas: ["brainstorm","brainstorm ideas","suggest names","name ideas","creative ideas","write a slogan"],
};
const intent = fit(Object.entries(hints).flatMap(([a,qs])=>qs.map(q=>({q,a}))));
export type Status = { id: ID, state: "missing" | "error" | "empty" | "listed", model?: string };
export async function check(id: ID, connected: boolean, chosen: string|undefined, list: (id: ID)=>Promise<string[]>):Promise<Status>{
  if (!connected) return {id,state:"missing"};
  try {
    const names = (await list(id)).filter(x=>typeof x==="string" && /^[\w.\/:-]{1,100}$/.test(x) &&
      families[id].test(x) && !/embed|image|audio|tts|vision-only|transcrib|realtime|whisper|search|moderation|instruct-|native-audio|code-interpreter|computer-use|deep-research|video|live-|robotics/i.test(x));
    const liked = (prefer[id] ?? []).map(re=>names.find(x=>re.test(x))).find(Boolean);
    const model = (chosen && names.includes(chosen)) ? chosen : liked ||
      names.filter(x=>!/preview|exp-|deprecated/i.test(x)).sort((a,b)=>b.localeCompare(a,"en",{numeric:true}))[0] || names[0];
    return model?{id,model,state:"listed"}:{id,state:"empty"};
  }catch{return {id,state:"error"}}
}
/** The kind of question (code, writing, visual, critique, ideas or general), from local examples only. */
export function intentOf(draft:string, picture=false, build=false): string {
  const fragment=draft.trim().slice(0,480);
  const terms=fragment.toLowerCase().match(/[\p{L}]+/gu) || [];
  const guess=intent.predict(fragment)?.row.a ?? terms.map(x=>intent.predict(x)?.row.a).find(Boolean);
  return picture?"visual":build?"code":guess || "general";
}
export function recommend(rows:Status[], draft:string, picture=false, build=false){
  const fragment=draft.trim().slice(0,480);
  const named=(Object.keys(aliases) as ID[]).filter(id=>aliases[id].test(fragment));
  const mode=intentOf(draft,picture,build);
  const choices = new Set(rows.filter(r=>r.state==="listed"&&r.model).map(r=>r.id));
  const explicit=named.length===1&&choices.has(named[0]);
  const pick = explicit ? named[0] : ordering[mode].find(id=>choices.has(id));
  return {pick,reason:explicit?"named in your draft":mode==="general"?"default order":mode+" preset"};
}
