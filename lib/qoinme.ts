// Qoin.me: the Frost.wav wallet home page, served by FrozenGPT at /qoinme.
// Facts come from FrosTether/frost-qore (docs/QOIN-ME.md, docs/FROSTQORE-SUITE.md).
// The wallet itself stays on the person's device; this page never asks for it.

const REPO = "https://github.com/FrosTether/frost-qore";

export const QOINME_HTML = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Qoin.me · Frost.wav wallet</title>
<style>
:root{--bg:#0e0f13;--panel:#171920;--line:#262a35;--text:#eef2f8;--muted:#9aa3b5;--ice:#7fd8f5;--grad:linear-gradient(90deg,#5b8cff,#c46cff 55%,#ff7aa8)}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(900px 400px at 50% -150px,rgba(95,211,245,.13),transparent 70%),var(--bg);color:var(--text);font:17px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{width:min(92vw,680px);margin:0 auto;padding:40px 0 60px}
.top{display:flex;justify-content:space-between;align-items:center;color:var(--muted);font:600 13px/1 ui-monospace,monospace;letter-spacing:.12em}
.top a{color:var(--muted);text-decoration:none}
h1{font-size:clamp(40px,9vw,64px);line-height:1.05;letter-spacing:-.04em;margin:28px 0 8px}
h1 span{background:var(--grad);-webkit-background-clip:text;background-clip:text;color:transparent}
.lead{color:var(--muted);font-size:19px;margin:0 0 28px}
section{background:var(--panel);border:1px solid var(--line);border-radius:18px;padding:20px 22px;margin:14px 0}
h2{font-size:20px;margin:0 0 8px}p{margin:8px 0}ol{margin:8px 0;padding-left:22px}li{margin:6px 0}
code{font:15px ui-monospace,monospace;color:var(--ice)}
a{color:var(--ice)}
.btn{display:inline-block;margin:8px 8px 0 0;padding:11px 18px;border-radius:14px;background:var(--grad);color:#fff;font-weight:600;text-decoration:none}
.btn.alt{background:transparent;border:1px solid var(--line);color:var(--text)}
.note{border-color:#5a4a20;background:#1d1a12}.note b{color:#ffc178}
.stat{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:12px}
.stat div{border:1px solid var(--line);border-radius:14px;padding:12px;text-align:center}.stat b{display:block;font-size:24px;color:var(--ice)}.stat small{color:var(--muted)}
footer{color:var(--muted);font-size:14px;margin-top:26px}
</style>
<main>
<div class="top"><span>FINUX / QOIN.ME</span><a href="/">FROZENGPT ↗</a></div>
<h1>Your <span>Frost.wav</span> wallet</h1>
<p class="lead">Qoin.me is the FrostQoin wallet. It lives on your own phone or computer. FrozenGPT and Finux never hold your wallet, backup or password.</p>

<section>
<h2>1. Get the apps</h2>
<p><b>Qoin.me</b> for Android creates or recovers your wallet and checks your balance. <b>QoinLocker</b> on a computer can also send, back up and register your name.</p>
<a class="btn" href="${REPO}#readme">Get Qoin.me</a><a class="btn alt" href="${REPO}/blob/main/docs/QOIN-ME.md">Setup guide</a>
</section>

<section>
<h2>2. Claim your name</h2>
<p>Pick a name like <code>yourname.qoin.me</code> so people can pay you by name instead of a long lock.</p>
<ol><li>Open QoinLocker and create a wallet with a strong password.</li><li>Type your name and choose <b>Register and mine</b>.</li><li>Back up the wallet bundle to a drive and keep a second copy offline.</li></ol>
<p>First valid registration wins. One name per wallet.</p>
</section>

<section>
<h2>3. Run a QoinWeaver and earn</h2>
<p>QoinWeaver is the share miner. Every block's reward is split so people who keep a QoinWeaver running get paid, not only the lucky block finder:</p>
<div class="stat"><div><b>80%</b><small>shared by QoinWeavers over the last 12 blocks</small></div><div><b>20%</b><small>to whoever seals the block</small></div><div><b>60</b><small>blocks until coins can be spent</small></div></div>
<a class="btn" href="${REPO}/blob/main/docs/FROSTQORE-SUITE.md">Get QoinWeaver</a>
</section>

<section class="note">
<p><b>Test network today.</b> FrostQoin runs on test networks with zero value. No mainnet has launched, and no coins are being sold or given away yet.</p>
</section>

<footer>Keep your wallet private. Nobody from Finux, FrozenGPT or Frost.it will ever ask for your backup, password or private key.</footer>
</main></html>`;
