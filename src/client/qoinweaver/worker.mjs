// QoinWeaver worker: weaves Part A and Part B and hashes them off the main thread.
import { rules, pcmSeconds, Sha3_256, wavHeader, HALF } from "/qoinweaver/core.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let stop = 0;
self.onmessage = async ({ data }) => {
  if (data.cmd === "stop") { stop++; return; }
  const run = stop;
  try {
    const r = rules(data.seed);
    if (data.cmd === "weave") {
      const digests = [];
      const started = Date.now();
      for (const half of [0, 1]) {
        const h = new Sha3_256();
        for (let s = 0; s < HALF; s++) {
          if (run !== stop) return self.postMessage({ stopped: true });
          const second = half * HALF + s;
          h.update(pcmSeconds(r, second, 1));
          if (data.realtime) { const wait = started + (second + 1) * 1000 - Date.now(); if (wait > 0) await sleep(wait); }
          if (s % 3 === 2 || data.realtime) self.postMessage({ second: second + 1 });
        }
        digests.push(h.digest());
      }
      self.postMessage({ done: { partA: digests[0], partB: digests[1] } });
    } else if (data.cmd === "wav") {
      const parts = [wavHeader(300)];
      for (let s = 0; s < 300; s += 10) {
        if (run !== stop) return self.postMessage({ stopped: true });
        parts.push(pcmSeconds(r, s, 10));
        self.postMessage({ wavSecond: s + 10 });
      }
      self.postMessage({ wav: new Blob(parts, { type: "audio/wav" }) });
    }
  } catch (e) {
    self.postMessage({ error: String(e && e.message || e) });
  }
};
