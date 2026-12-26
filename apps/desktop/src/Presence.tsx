import { useEffect, useRef, useState } from "react";
import type { Live, Peer, Spot } from "./net";
import { Pal, mascot } from "./Pal";
import { still, useUi } from "./prefs";

const shapes = ["arrow", "caret", "dot", "ring", ...(mascot ? [mascot.id] : [])];
export function Pointer({ shape, color, size, outline }: { shape: string; color: string; size: number; outline: boolean }) {
  const px = 20 * size / 100, st = outline ? { stroke: "#fff", strokeWidth: 1.6 } : {};
  if (shape === mascot?.id) return <span className="ptr-pal" style={{ color }}><mascot.Draw size={px * 1.3} /></span>;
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
    {touch && <div className={still(prefs) ? "touch still" : "touch"} key={touch.k} style={{ left: touch.x, top: touch.y }}><Pal size={18} /><Pal size={18} /></div>}</div>;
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
  return <div className="toasts" role="status">{list.map((t) => <div key={t.k}><Pal size={26} />{t.text}</div>)}</div>;
}
