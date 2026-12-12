import { useEffect, useRef } from "react";
import { Bot, Brain, CheckCircle2, ClipboardList, Clapperboard, Code2, FileText, Flag, Globe, Instagram, Mail, Search, Sparkles, Youtube, type LucideIcon } from "lucide-react";
import type { NeuralState, NodeId } from "../lib/ops";

/* ------------------------------------------------------------------ ambient canvas network */
function rgb(hex: string): [number, number, number] {
  const h = hex.trim().replace("#", "");
  const f = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const n = parseInt(f.slice(0, 6), 16);
  return Number.isFinite(n) ? [(n >> 16) & 255, (n >> 8) & 255, n & 255] : [139, 147, 255];
}

/** Drifting neurons with signals travelling between them. `intensity` 0..1 makes it busier while the agent works. */
export function NeuralField({ intensity = 0, className = "", opacity = 1 }: { intensity?: number; className?: string; opacity?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef(intensity);
  live.current = intensity;

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = 0, h = 0, raf = 0, color = rgb("#8b93ff");
    type N = { x: number; y: number; vx: number; vy: number; r: number };
    type P = { a: number; b: number; t: number; sp: number };
    let nodes: N[] = [], pulses: P[] = [];
    const readColor = () => { color = rgb(getComputedStyle(document.documentElement).getPropertyValue("--accent") || "#8b93ff"); };
    const resize = () => {
      const r = c.getBoundingClientRect();
      w = r.width; h = r.height; c.width = w * dpr; c.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const n = Math.max(16, Math.min(64, Math.round((w * h) / 16000)));
      nodes = Array.from({ length: n }, () => ({ x: Math.random() * w, y: Math.random() * h, vx: (Math.random() - 0.5) * 0.28, vy: (Math.random() - 0.5) * 0.28, r: 1 + Math.random() * 1.7 }));
      pulses = [];
    };
    const ro = new ResizeObserver(resize); ro.observe(c);
    const mo = new MutationObserver(readColor); mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    readColor(); resize();
    const LINK = 150;

    const frame = () => {
      raf = requestAnimationFrame(frame);
      if (document.hidden) return;
      ctx.clearRect(0, 0, w, h);
      const [cr, cg, cb] = color;
      const k = live.current;
      for (const n of nodes) {
        if (!reduce) { n.x += n.vx; n.y += n.vy; if (n.x < 0 || n.x > w) n.vx *= -1; if (n.y < 0 || n.y > h) n.vy *= -1; }
      }
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const dx = nodes[i].x - nodes[j].x, dy = nodes[i].y - nodes[j].y, d = Math.hypot(dx, dy);
          if (d < LINK) {
            ctx.strokeStyle = `rgba(${cr},${cg},${cb},${(1 - d / LINK) * (0.16 + 0.22 * k)})`;
            ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(nodes[i].x, nodes[i].y); ctx.lineTo(nodes[j].x, nodes[j].y); ctx.stroke();
            if (!reduce && Math.random() < 0.0009 + 0.012 * k && pulses.length < 40) pulses.push({ a: i, b: j, t: 0, sp: 0.012 + Math.random() * 0.02 });
          }
        }
      }
      for (const n of nodes) {
        ctx.fillStyle = `rgba(${cr},${cg},${cb},${0.45 + 0.4 * k})`;
        ctx.beginPath(); ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2); ctx.fill();
      }
      pulses = pulses.filter((p) => (p.t += p.sp) < 1);
      for (const p of pulses) {
        const A = nodes[p.a], B = nodes[p.b];
        const x = A.x + (B.x - A.x) * p.t, y = A.y + (B.y - A.y) * p.t;
        const g = ctx.createRadialGradient(x, y, 0, x, y, 9);
        g.addColorStop(0, `rgba(${cr},${cg},${cb},0.95)`); g.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2); ctx.fill();
      }
    };
    frame();
    return () => { cancelAnimationFrame(raf); ro.disconnect(); mo.disconnect(); };
  }, []);

  return <canvas ref={ref} aria-hidden className={`pointer-events-none absolute inset-0 h-full w-full ${className}`} style={{ opacity }} />;
}

/* ------------------------------------------------------------------ the task's neural map */
interface NodeDef { id: NodeId; label: string; x: number; y: number; icon: LucideIcon }
const NODES: NodeDef[] = [
  { id: "task", label: "Your task", x: 70, y: 250, icon: ClipboardList },
  { id: "planner", label: "Planner", x: 215, y: 250, icon: Brain },
  { id: "think", label: "Think", x: 385, y: 50, icon: Sparkles },
  { id: "web", label: "Web research", x: 385, y: 138, icon: Search },
  { id: "browser", label: "Browser", x: 385, y: 226, icon: Globe },
  { id: "files", label: "Files", x: 385, y: 314, icon: FileText },
  { id: "code", label: "Code", x: 385, y: 402, icon: Code2 },
  { id: "docs", label: "Reports", x: 520, y: 94, icon: FileText },
  { id: "video", label: "Video", x: 520, y: 182, icon: Clapperboard },
  { id: "gmail", label: "Gmail", x: 520, y: 270, icon: Mail },
  { id: "youtube", label: "YouTube", x: 520, y: 358, icon: Youtube },
  { id: "instagram", label: "Instagram", x: 520, y: 446, icon: Instagram },
  { id: "model", label: "AI model", x: 690, y: 250, icon: Bot },
  { id: "check", label: "Self-check", x: 805, y: 250, icon: CheckCircle2 },
  { id: "result", label: "Result", x: 910, y: 250, icon: Flag },
];
const TOOLS: NodeId[] = ["think", "web", "browser", "files", "code", "docs", "video", "gmail", "youtube", "instagram"];
const at = (id: NodeId) => NODES.find((n) => n.id === id)!;
const curve = (a: NodeDef, b: NodeDef) => { const mx = (a.x + b.x) / 2; return `M${a.x},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.x},${b.y}`; };

type Edge = { from: NodeId; to: NodeId };
const EDGES: Edge[] = [
  { from: "task", to: "planner" },
  ...TOOLS.map((t) => ({ from: "planner" as NodeId, to: t })),
  ...TOOLS.map((t) => ({ from: t, to: "model" as NodeId })),
  { from: "model", to: "check" }, { from: "check", to: "result" },
];

export function NeuralMap({ state, running, providerLabel }: { state: NeuralState; running: boolean; providerLabel?: string }) {
  const { active, done, failed } = state;
  const lit = (id: NodeId) => active.has(id) || done.has(id);
  const edgeState = (e: Edge): "active" | "done" | "idle" => {
    if (active.has(e.to) && (active.has(e.from) || done.has(e.from) || e.from === "planner" || e.from === "task")) return "active";
    if (active.has(e.from) && e.to === "model") return "active";
    if (lit(e.from) && lit(e.to)) return "done";
    return "idle";
  };
  return (
    <div className="overflow-x-auto">
      <svg viewBox="0 0 970 500" className="mx-auto block min-w-[680px] w-full" role="img" aria-label="Live map of what the agent is using">
        <defs>
          <filter id="glow" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="5" result="b" /><feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge></filter>
        </defs>
        {EDGES.map((e, i) => {
          const a = at(e.from), b = at(e.to), s = edgeState(e), d = curve(a, b);
          return (
            <g key={i}>
              <path d={d} fill="none" stroke={s === "active" ? "var(--accent)" : s === "done" ? "var(--ok)" : "var(--line)"} strokeWidth={s === "active" ? 2 : 1.2} opacity={s === "idle" ? 0.55 : 0.9}
                strokeDasharray={s === "active" ? "6 6" : undefined} className={s === "active" ? "neural-flow" : ""} />
              {s === "active" && running && [0, 0.6].map((off) => (
                <circle key={off} r="4" fill="var(--accent)" filter="url(#glow)">
                  <animateMotion dur="1.4s" begin={`${off}s`} repeatCount="indefinite" path={d} />
                </circle>))}
            </g>);
        })}
        {NODES.map((n) => {
          const isActive = active.has(n.id), isDone = done.has(n.id), isFail = failed.has(n.id);
          const color = isFail ? "var(--err)" : isActive ? "var(--accent)" : isDone ? "var(--ok)" : "var(--faint)";
          const Icon = n.icon;
          return (
            <g key={n.id} opacity={isActive || isDone || isFail ? 1 : 0.6}>
              {isActive && <circle cx={n.x} cy={n.y} r="22" fill="none" stroke={color} strokeWidth="1.5" className="neural-ring" />}
              <circle cx={n.x} cy={n.y} r="17" fill="var(--surface)" stroke={color} strokeWidth={isActive ? 2.2 : 1.4} filter={isActive ? "url(#glow)" : undefined} />
              <Icon x={n.x - 8} y={n.y - 8} size={16} color={color} strokeWidth={2} />
              <text x={n.x} y={n.y + 33} textAnchor="middle" fontSize="12.5" fill={isActive ? "var(--text)" : "var(--muted)"} fontWeight={isActive ? 600 : 400}>{n.id === "model" && providerLabel ? providerLabel : n.label}</text>
            </g>);
        })}
      </svg>
    </div>
  );
}

