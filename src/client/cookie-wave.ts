// Cookie's voice waves: soft ribbons of caramel, honey and cream that drift when Cookie is
// idle, swell with your voice while it listens, shimmer while it thinks, and pulse with its
// words while it talks. Drawn on a canvas; still and calm when the phone asks for less motion.

export type WaveMode = "idle" | "listen" | "think" | "speak";

const RIBBONS = [
  { color: [231, 160, 75], speed: 0.9, freq: 1.6, phase: 0, width: 1 },     // honey
  { color: [255, 214, 153], speed: 1.3, freq: 2.3, phase: 1.7, width: 0.8 }, // cream
  { color: [196, 106, 52], speed: 0.7, freq: 1.2, phase: 3.1, width: 1.2 },  // caramel
  { color: [238, 126, 110], speed: 1.6, freq: 2.9, phase: 4.4, width: 0.6 }, // strawberry
];
const TARGET: Record<WaveMode, { amp: number; speed: number }> = {
  idle: { amp: 0.12, speed: 0.35 }, listen: { amp: 0.35, speed: 1 }, think: { amp: 0.22, speed: 2.2 }, speak: { amp: 0.3, speed: 1.2 },
};

export class Wave {
  mode: WaveMode = "idle";
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private amp = 0.12;
  private speed = 0.35;
  private level = 0; // a burst of loudness, decays each frame
  private t = 0;
  private last = 0;
  private raf = 0;
  private still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(canvas);
    this.resize();
    this.start();
  }
  setMode(m: WaveMode) { this.mode = m; this.canvas.dataset.mode = m; if (this.still) this.draw(); }
  /** A moment of sound, 0 to 1: a word heard or a word spoken. */
  pulse(v = 0.6) { this.level = Math.min(1, Math.max(this.level, v)); }
  stop() { cancelAnimationFrame(this.raf); this.raf = 0; }
  start() { if (!this.raf && !this.still) this.raf = requestAnimationFrame((ts) => this.frame(ts)); else if (this.still) this.draw(); }

  private resize() {
    const r = this.canvas.getBoundingClientRect(), d = Math.min(devicePixelRatio || 1, 2);
    this.canvas.width = Math.max(1, Math.round(r.width * d));
    this.canvas.height = Math.max(1, Math.round(r.height * d));
    this.draw();
  }
  private frame(ts: number) {
    const dt = Math.min(0.05, (ts - (this.last || ts)) / 1000);
    this.last = ts;
    const goal = TARGET[this.mode];
    // Ease toward the mode's size and pace, plus whatever sound just happened.
    this.amp += (Math.min(0.75, goal.amp + this.level * 0.5) - this.amp) * Math.min(1, dt * 6);
    this.speed += (goal.speed - this.speed) * Math.min(1, dt * 3);
    this.level *= Math.pow(0.04, dt);
    if (this.mode === "listen" || this.mode === "speak") this.level = Math.max(this.level, 0.05 + 0.05 * Math.sin(ts / 170));
    this.t += dt * this.speed;
    this.draw();
    this.raf = requestAnimationFrame((n) => this.frame(n));
  }
  private draw() {
    const c = this.ctx; if (!c) return;
    const w = this.canvas.width, h = this.canvas.height, mid = h / 2;
    c.clearRect(0, 0, w, h);
    c.globalCompositeOperation = "lighter";
    const steps = Math.max(24, Math.round(w / 6));
    for (const [i, r] of RIBBONS.entries()) {
      const thick = h * 0.18 * r.width * (0.6 + this.amp);
      const shimmer = this.mode === "think" ? 0.5 + 0.5 * Math.sin(this.t * 3 + i) : 1;
      const top: [number, number][] = [], bottom: [number, number][] = [];
      for (let s = 0; s <= steps; s++) {
        const x = (s / steps) * w, u = s / steps;
        const taper = Math.sin(Math.PI * u) ** 1.4; // calm at the edges, full in the middle
        const y = mid + Math.sin(u * Math.PI * 2 * r.freq + this.t * r.speed * 2 + r.phase) * h * 0.42 * this.amp * taper
          + Math.sin(u * Math.PI * 5.3 + this.t * 1.7 + i) * h * 0.04 * this.amp * taper;
        const half = thick * taper * (0.55 + 0.45 * Math.sin(u * Math.PI * 3 + this.t * r.speed + r.phase));
        top.push([x, y - half]); bottom.push([x, y + half]);
      }
      const g = c.createLinearGradient(0, 0, w, 0);
      const [R, G, B] = r.color;
      g.addColorStop(0, `rgba(${R},${G},${B},0)`);
      g.addColorStop(0.5, `rgba(${R},${G},${B},${(0.55 * shimmer).toFixed(3)})`);
      g.addColorStop(1, `rgba(${R},${G},${B},0)`);
      c.beginPath();
      c.moveTo(top[0][0], top[0][1]);
      for (const [x, y] of top) c.lineTo(x, y);
      for (let k = bottom.length - 1; k >= 0; k--) c.lineTo(bottom[k][0], bottom[k][1]);
      c.closePath();
      c.fillStyle = g;
      c.fill();
    }
    c.globalCompositeOperation = "source-over";
  }
}
