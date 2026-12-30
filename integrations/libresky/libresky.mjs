// LibreSky, the FrostWAIV voice and chat adapter for FrostBox. Server only.
const styles = {
  salvador: ["Salvador", "You're a fictional Sicilian gangster in a classic crime drama. Speak with quiet confidence, dry humor and warmth. No threats or caricature.", "Ciao, I'm Salvador, your AI assistant. What's on your mind?"],
  luna: ["Luna", "Be a warm, patient guide.", "Hi, I'm Luna, your AI assistant. What can I help with?"],
  teacher: ["Teacher", "Give one short step at a time, then check understanding.", "I'm your AI tutor. What would you like to learn?"],
  plain: ["Assistant", "Give a direct answer without roleplay.", "I'm your AI assistant. How can I help?"],
};
const choices = new Map([
  ["switch to luna","luna"], ["switch to salvador","salvador"],
  ["switch to teacher","teacher"], ["speak plainly","plain"], ["reset my style","salvador"]
]);
function config(env, model) {
  const ai = model === "frozen-ai";
  if (!ai && model !== "frozengpt") throw Error("Unknown LibreSky model");
  const key = ai ? env.FROSTBOX_AI_KEY : env.FROSTBOX_GPT_KEY;
  if (!(ai ? /^[A-Za-z0-9_-]{43,128}$/ : /^ls_[a-f0-9]{64}$/).test(key || "") ||
      env.FROSTBOX_AI_KEY === env.FROSTBOX_GPT_KEY) throw Error("Needs a separate chat key");
  const url = new URL(ai ? env.FROSTBOX_AI_URL : "https://frozengpt.finux.tech");
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash)
    throw Error("Use a trusted HTTPS origin");
  return {key, url:url.origin+"/v1/frostbox/chat/completions"};
}
export function readiness(env) {
  return Object.fromEntries(["frozen-ai","frozengpt"].map(model => {
    try { config(env,model); return [model,"Configured · test required"]; }
    catch { return [model,"Needs key or URL"]; }
  }));
}
// Create one instance per authorized conversation or call. Never share it across users.
export function session(env, initial = "salvador", fetchImpl = fetch) {
  let style = Object.hasOwn(styles,initial) ? initial : "salvador";
  function persona() {
    const [name, tone, greeting] = styles[style];
    const system = "You are "+name+", an AI assistant. "+tone+
      " Respond in the user's language in one or two short sentences for speech. Be honest about uncertainty. Never claim actions you did not take.";
    return {style,name,greeting,system};
  }
  function select(value) {
    if (!Object.hasOwn(styles,value)) throw Error("Unknown style");
    style = value;
    return persona();
  }
  async function answer(model, text) {
    if (typeof text !== "string" || !text.trim() || text.length > 4000) throw Error("Check question length");
    const change = choices.get(text.toLowerCase().trim().replace(/[.!?]+$/,""));
    if (change) return select(change).greeting;
    const {url,key} = config(env,model);
    const messages = [{role:"system",content:persona().system},{role:"user",content:text.trim()}];
    try {
      const res = await fetchImpl(url, {method:"POST",redirect:"error",signal:AbortSignal.timeout(45000),
        headers:{"content-type":"application/json",authorization:"Bearer "+key},
        body:JSON.stringify({model,messages,stream:false})});
      if (!res.ok) throw Error();
      const j = await res.json(), out = j?.choices?.[0]?.message?.content;
      if (j.model !== model || typeof out !== "string" || !out.trim() || out.includes(key)) throw Error();
      return out.trim();
    } catch { throw Error("LibreSky could not get an answer from "+model); }
  }
  return {persona,select,answer};
}
