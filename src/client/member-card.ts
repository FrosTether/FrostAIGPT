// The member's card, drawn as an SVG on the device: the wav.finux.tech PRESS card with the
// member's own name, join date and a QR code that opens the card check at /card/<number>.
import qrcode from "qrcode-generator";

export type Card = { name: string; since: number; cardId: string; checkUrl: string };
const W = 840, H = 1095;
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function qr(url: string, x: number, y: number, size: number): string {
  const q = qrcode(0, "M");
  q.addData(url);
  q.make();
  const n = q.getModuleCount(), quiet = 2, cell = size / (n + quiet * 2);
  let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${(x + (c + quiet) * cell).toFixed(2)} ${(y + (r + quiet) * cell).toFixed(2)}h${cell.toFixed(2)}v${cell.toFixed(2)}h-${cell.toFixed(2)}z`;
  return `<rect x="${x}" y="${y}" width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/>`;
}

export function cardSvg(c: Card): string {
  const since = new Date(c.since).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  const name = c.name.length > 24 ? c.name.slice(0, 23) + "…" : c.name;
  const nameSize = name.length > 16 ? 34 : name.length > 11 ? 42 : 52;
  const sans = `font-family="'Segoe UI', Roboto, Helvetica, Arial, sans-serif"`;
  const heavy = `font-family="'Arial Black', 'Helvetica Neue', Impact, sans-serif" font-weight="900"`;
  const stencil = `font-family="'Stencil Std', Stencil, 'Black Ops One', Impact, sans-serif" font-weight="900"`;
  const lines = [
    "The issuance of this card identifies its",
    "holder as someone recognized by",
    "wav.finux.tech, an independent media",
    "outlet, to act on its behalf as a writer,",
    "photographer, and/or videographer.",
  ];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
<rect x="4" y="4" width="${W - 8}" height="${H - 8}" rx="34" fill="#fff" stroke="#000" stroke-width="8"/>
<path d="M4 38a34 34 0 0 1 34-34h${W - 76}a34 34 0 0 1 34 34v172H4z" fill="#000"/>
<text x="${W / 2}" y="180" text-anchor="middle" fill="#fff" ${heavy} font-size="176" letter-spacing="4">PRESS</text>
<text x="${W / 2}" y="262" text-anchor="middle" fill="#000" ${sans} font-weight="800" font-size="40">MEMBER CARD</text>
${qr(c.checkUrl, 56, 296, 250)}
<text x="336" y="360" fill="#555" ${sans} font-size="24">Member</text>
<text x="336" y="${360 + nameSize + 6}" fill="#000" ${sans} font-weight="800" font-size="${nameSize}">${esc(name)}</text>
<text x="336" y="${360 + nameSize + 56}" fill="#555" ${sans} font-size="22">Card no. ${esc(c.cardId.replace(/(.{5})(?=.)/g, "$1 "))}</text>
<text x="336" y="${360 + nameSize + 92}" fill="#555" ${sans} font-size="20">Scan the code to check this card.</text>
<text x="${W / 2}" y="640" text-anchor="middle" fill="#000" ${stencil} font-size="82">WAV.FINUX.TECH</text>
${lines.map((l, i) => `<text x="${W / 2}" y="${712 + i * 46}" text-anchor="middle" fill="#000" ${sans} font-size="35">${esc(l)}</text>`).join("\n")}
<text x="40" y="988" fill="#000" ${sans} font-size="30"><tspan font-weight="800">Member since:</tspan> ${esc(since)}</text>
<text x="${W - 40}" y="988" text-anchor="end" fill="#000" ${sans} font-style="italic" font-weight="700" font-size="24">https://wav.finux.tech</text>
<path d="M4 1010h${W - 8}v47a34 34 0 0 1-34 34H38a34 34 0 0 1-34-34z" fill="#000"/>
<text x="${W / 2}" y="1068" text-anchor="middle" fill="#fff" ${sans} font-weight="800" font-size="50">Issued By: wav.finux.tech</text>
</svg>`;
}

/** Turns the card into a PNG file for saving or sharing. */
export async function cardPng(svg: string): Promise<Blob> {
  const img = new Image();
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    await new Promise<void>((ok, bad) => { img.onload = () => ok(); img.onerror = () => bad(new Error("Couldn't draw the card.")); img.src = url; });
    const canvas = document.createElement("canvas");
    canvas.width = W * 2; canvas.height = H * 2;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((ok, bad) => canvas.toBlob((b) => (b ? ok(b) : bad(new Error("Couldn't save the card."))), "image/png"));
  } finally { URL.revokeObjectURL(url); }
}
