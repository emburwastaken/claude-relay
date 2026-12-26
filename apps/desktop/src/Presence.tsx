import { useEffect, useRef, useState, useId } from "react";
import type { Live, Peer, Spot } from "./net";
import { still, useUi } from "./prefs";

/** The Creature: a smooth white ball with a soft, droopy nose and bulging white eyes, almost all black iris, set wide. No mouth and no limbs. */
export function Creature({ size = 48, label }: { size?: number; label?: string }) {
  const k = useId(), u = (n: string) => `url(#${k}${n})`, nose = "M24 6c-4 0-5.4 5-6 11-.6 6.2-4.2 11-4.2 17.2 0 6.3 4.4 10 10.2 10s10.2-3.7 10.2-10c0-6.2-3.6-11-4.2-17.200C29.4 11 28 6 24 6Z";
  const eye = (x: number, s: number) => <g transform={`translate(${x} 21.8)`}>
    <ellipse cx={.3 * s} cy="1.2" rx="8" ry="8.3" fill="#3c3c44" opacity=".45" filter={u("edge")} /><ellipse rx="7.5" ry="8" fill={u("white")} />
    <ellipse cx={.5 * s} cy=".7" rx="5.9" ry="6.7" fill={u("eye")} />
    {size >= 40 && <ellipse cx={.5 * s} cy=".7" rx="4" ry="4.7" fill="none" stroke="#6d6e74" strokeWidth="2.6" strokeDasharray=".22 .95" opacity=".4" />}
    <ellipse cx={.5 * s} cy=".7" rx="2.6" ry="3" fill="#000" /><ellipse cx={.5 * s - 1.7} cy="-2.5" rx="1.3" ry="1.5" fill="#fff" opacity=".92" /></g>;
  return <svg className="creature" width={size} height={size} viewBox="0 0 48 48" role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
    <defs>
      <radialGradient id={k + "ball"} cx=".45" cy=".28" r=".76"><stop stopColor="#fff" /><stop offset=".42" stopColor="#ececee" /><stop offset=".76" stopColor="#c3c3c8" /><stop offset="1" stopColor="#8a8a92" /></radialGradient>
      <radialGradient id={k + "white"} cx=".45" cy=".22" r=".85"><stop stopColor="#fff" /><stop offset=".5" stopColor="#efeff1" /><stop offset="1" stopColor="#9b9ba3" /></radialGradient>
      <radialGradient id={k + "eye"}><stop stopColor="#000" /><stop offset=".8" stopColor="#111113" /><stop offset="1" stopColor="#1f2023" /></radialGradient>
      <linearGradient id={k + "round"}><stop stopColor="#b4b4ba" /><stop offset=".28" stopColor="#ededef" /><stop offset=".46" stopColor="#fff" /><stop offset=".7" stopColor="#ececee" /><stop offset="1" stopColor="#a6a6ad" /></linearGradient>
      <linearGradient id={k + "under"} x1="0" y1="0" x2="0" y2="1"><stop offset=".62" stopColor="#6f6f78" stopOpacity="0" /><stop offset="1" stopColor="#6f6f78" stopOpacity=".6" /></linearGradient>
      <linearGradient id={k + "fade"} x1="0" y1="0" x2="0" y2="1"><stop offset=".12" stopColor="#000" /><stop offset=".62" stopColor="#fff" /></linearGradient><mask id={k + "in"}><rect width="48" height="48" fill={u("fade")} /></mask>
      <filter id={k + "soft"} x="-40%" y="-20%" width="180%" height="140%"><feGaussianBlur stdDeviation="1.3" /></filter><filter id={k + "edge"} x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation=".7" /></filter>
    </defs>
    <circle cx="24" cy="24.5" r="21.5" fill={u("ball")} />
    {eye(8.9, 1)}{eye(39.1, -1)}
    <g mask={u("in")}><path d={nose} fill="#55555e" opacity=".5" filter={u("soft")} /><path d={nose} fill={u("round")} filter={u("edge")} /><path d={nose} fill={u("under")} filter={u("edge")} /></g>
  </svg>;
}

const shapes = ["arrow", "caret", "dot", "ring", "creature"];
export function Pointer({ shape, color, size, outline }: { shape: string; color: string; size: number; outline: boolean }) {
  const px = 20 * size / 100, st = outline ? { stroke: "#fff", strokeWidth: 1.6 } : {};
  if (shape === "creature") return <span className="ptr-pal" style={{ color }}><Creature size={px * 1.3} /></span>;
  return <svg width={px} height={px} viewBox="0 0 20 20" aria-hidden>{shape === "caret" ? <path d="M7 2h6M10 2v16M7 18h6" stroke={color} strokeWidth="2.400" fill="none" /> : shape === "dot" ? <circle cx="10" cy="10" r="6" fill={color} {...st} />
    : shape === "ring" ? <circle cx="10" cy="10" r="7" fill="none" stroke={color} strokeWidth="3" /> : <path d="M3 2l5 15 2.500-6L17 8.500Z" fill={color} {...st} strokeLinejoin="round" />}</svg>;
}
/** Only known shapes and safe sizes are drawn, whatever a peer sends. */
const styleOf = (p: Peer, plain: boolean) => { const s = p.state?.style ?? {}; return { shape: !plain && shapes.includes(s.shape) ? s.shape : "arrow", size: plain ? 100 : Math.min(160, Math.max(70, Number(s.size) || 100)), outline: s.outline !== false }; };

const at = (s: Spot | null | undefined, root: ParentNode) => {
  if (!s || typeof s.a !== "string") return null;
  const e = root.querySelector(`[data-a="${CSS.escape(s.a)}"]`); if (!e) return null;
  const r = e.getBoundingClientRect(); return { x: r.left + Math.min(1, Math.max(0, +s.x || 0)) * r.width, y: r.top + Math.min(1, Math.max(0, +s.y || 0)) * r.height };
};

/** App-local pointers. Positions are tied to a message, so they line up across window sizes and themes. */
export function Pointers({ live, nav }: { live: Live; nav: string }) {
  const { prefs } = useUi(), [, redraw] = useState(0), [touch, setTouch] = useState<{ x: number; y: number; k: number } | null>(null);
  const mine = useRef<{ x: number; y: number } | null>(null), near = useRef(new Set<string>()), last = useRef(0);
  const others = [...live.peers.values()].filter((p) => p.device !== live.me?.id), any = others.length > 0;
  useEffect(() => {
    if (!any) return;
    let sent = 0, idle = 0;
    const clear = () => { mine.current = null; if (live.spot) { live.spot = null; live.announce(); } };
    const move = (e: PointerEvent) => {
      const el = (e.target as Element | null)?.closest?.("[data-a]"); if (!el) return clear();
      mine.current = { x: e.clientX, y: e.clientY };
      if (!prefs.sharePointer || e.timeStamp - sent < 60) return; sent = e.timeStamp;
      const r = el.getBoundingClientRect(); live.spot = { a: el.getAttribute("data-a")!, x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; live.announce();
      clearTimeout(idle); idle = window.setTimeout(clear, 6000);
    };
    const scroll = () => redraw((n) => n + 1);
    document.addEventListener("pointermove", move, { passive: true }); document.addEventListener("scroll", scroll, { passive: true, capture: true }); addEventListener("blur", clear);
    return () => { document.removeEventListener("pointermove", move); document.removeEventListener("scroll", scroll, true); removeEventListener("blur", clear); clearTimeout(idle); clear(); };
  }, [live, any, nav, prefs.sharePointer]);
  const shown = prefs.showPointers ? others.filter((p) => p.state?.nav?.id === nav).map((p) => ({ p, at: at(p.state?.spot, document) })).filter((x) => x.at) : [];
  useEffect(() => {
    if (!prefs.touch) return;
    for (const { p, at: o } of shown) {
      const m = mine.current, d = m ? Math.hypot(m.x - o!.x, m.y - o!.y) : 1e9;
      if (d < 26 && !near.current.has(p.conn)) { near.current.add(p.conn); if (Date.now() - last.current > 4000) { last.current = Date.now(); setTouch({ x: o!.x, y: o!.y, k: last.current }); setTimeout(() => setTouch(null), 900); } }
      else if (d > 60) near.current.delete(p.conn); // must part before touching again
    }
  });
  const hit = live.nudge?.kind === "touch" ? live.nudge.at : 0;
  useEffect(() => { const m = mine.current; if (!hit || !m || !prefs.touch || Date.now() - last.current < 4000) return; last.current = Date.now(); setTouch({ x: m.x, y: m.y, k: hit }); setTimeout(() => setTouch(null), 900); }, [hit]);
  return <div className="pointers" aria-hidden>{shown.map(({ p, at: o }) => { const s = styleOf(p, prefs.plainPointers); return <div key={p.conn} className="ptr" style={{ transform: `translate(${o!.x}px,${o!.y}px)` }}><Pointer {...s} color={p.color} />{prefs.pointerLabels && <span style={{ borderColor: p.color }}>{p.name}</span>}</div>; })}
    {touch && <div className={still(prefs) ? "touch still" : "touch"} key={touch.k} style={{ left: touch.x, top: touch.y }}>{prefs.creature && <><Creature size={18} /><Creature size={18} /></>}</div>}</div>;
}

/** Quiet, short acknowledgements. A celebration appears only for a build the host reported as succeeded. */
export function Toasts({ live, since }: { live: Live; since: number }) {
  const { prefs } = useUi(), [list, set] = useState<{ k: string; text: string }[]>([]), seen = useRef(new Map<string, number>()), known = useRef<Set<string> | null>(null);
  const add = (k: string, text: string) => { set((l) => l.some((x) => x.k === k) ? l : [...l.slice(-2), { k, text }]); setTimeout(() => set((l) => l.filter((x) => x.k !== k)), 5000); };
  const built = live.events.filter((e) => e.kind === "build" && e.data.state === "succeeded" && e.ts > since).at(-1);
  useEffect(() => { if (built && prefs.celebrate) add("b" + built.seq, `${built.data.name} finished. ${built.data.outputs === 1 ? "1 file is" : `${built.data.outputs} files are`} ready.`); }, [built?.seq]);
  useEffect(() => {
    if (live.status !== "online") return;
    const here = new Map([...live.peers.values()].filter((p) => p.device !== live.me?.id).map((p) => [p.device, p]));
    if (known.current) for (const [d, p] of here) if (!known.current.has(d)) add("j" + d + Date.now(), `${p.name} is here`);
    if (known.current || live.lastSync) known.current = new Set(here.keys());
    for (const [d, p] of here) { const w = Number(p.state?.wave) || 0, old = seen.current.get(d); seen.current.set(d, w); if (prefs.waves && w && old !== undefined && w !== old) add("w" + d + w, `${p.name} waved`); }
  });
  const nudge = live.nudge; useEffect(() => { if (nudge?.kind === "wave" && prefs.waves) add("w" + nudge.at, `${nudge.by} waved`); }, [nudge?.at]);
  return <div className="toasts" role="status">{list.map((t) => <div key={t.k}>{prefs.creature && <Creature size={26} />}{t.text}</div>)}</div>;
}
