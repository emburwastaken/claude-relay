type T = [bg: string, panel: string, raised: string, ink: string, muted: string, line: string, accent: string, onAccent: string, ok: string, bad: string, dark: boolean];
export const themes: Record<string, T> = {
  "Default Dark": ["#0f0f0e", "#1c1c1a", "#262624", "#f1f0eb", "#9d9b92", "#343431", "#f5f4ef", "#141413", "#5cc68a", "#ff8f82", true],
  "Default Light": ["#ffffff", "#f7f7f5", "#ffffff", "#1a1a18", "#6a6963", "#dfded8", "#1a1a18", "#ffffff", "#1b7a48", "#b3261e", false],
  Paper: ["#ffffff", "#f3f4f3", "#ffffff", "#20242a", "#5b626b", "#d3d7d8", "#a8482a", "#ffffff", "#1d6b45", "#b3261e", false],
  Graphite: ["#26292d", "#1f2225", "#30343a", "#e8e9ea", "#a7adb4", "#41464d", "#e08a68", "#22160f", "#7fc9a0", "#ff9d92", true],
  Midnight: ["#141b2d", "#0f1524", "#1e2740", "#e3e8f5", "#9aa7c4", "#2f3b5a", "#8fb0ff", "#0d1428", "#7dd3ae", "#ff9c9c", true],
  OLED: ["#000000", "#000000", "#141414", "#f0f0f0", "#a6a6a6", "#333333", "#ee9a78", "#1c0f08", "#7fd6a4", "#ff9a90", true],
  Forest: ["#1b2620", "#15201a", "#26342c", "#e4ede6", "#a0b3a6", "#38493f", "#e0b060", "#231a08", "#8bd49c", "#ffa294", true],
  Plum: ["#281d2c", "#201724", "#36283b", "#f1e6f2", "#b9a5bd", "#4b3a50", "#eb9bbd", "#2b111d", "#93d3aa", "#ffa39b", true],
  Sand: ["#ece2cf", "#e0d4bd", "#f6eedf", "#352b1d", "#67593f", "#c5b594", "#8a3f1f", "#ffffff", "#2f6237", "#a32a1c", false],
  "High Contrast Light": ["#ffffff", "#ffffff", "#ffffff", "#000000", "#222222", "#000000", "#0000c8", "#ffffff", "#005a1e", "#a80000", false],
  "High Contrast Dark": ["#000000", "#000000", "#000000", "#ffffff", "#e6e6e6", "#ffffff", "#ffff00", "#000000", "#5dff9b", "#ff9b9b", true],
};
export const themeNames = ["System", ...Object.keys(themes)];
export const tokens = ["bg", "panel", "raised", "ink", "muted", "line", "accent", "on-accent", "ok", "bad"] as const;
export type Custom = Partial<Record<(typeof tokens)[number], string>>;
const lum = (h: string) => { const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
export const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
/** Colours only: anything else in an imported theme is refused. */
export function cleanCustom(v: unknown): Custom | null {
  if (!v || typeof v !== "object") return null;
  const o = Object.entries(v); if (!o.length || o.some(([k, x]) => !tokens.includes(k as any) || typeof x !== "string" || !/^#[0-9a-f]{6}$/i.test(x))) return null;
  return Object.fromEntries(o);
}
export function resolveTheme(name: string, custom: Custom = {}) {
  const dark = matchMedia("(prefers-color-scheme: dark)").matches, t = themes[name] ?? themes[dark ? "Default Dark" : "Default Light"];
  const base = Object.fromEntries(tokens.map((k, i) => [k, t[i] as string])) as Record<(typeof tokens)[number], string>, c = { ...base, ...custom };
  // Colours nobody could read are ignored, so a bad theme can't lock someone out of Settings.
  const readable = ["bg", "panel", "raised"].every((k) => contrast(c.ink, c[k as "bg"]) >= 4.5 && contrast(c.muted, c[k as "bg"]) >= 3) && contrast(c.accent, c["on-accent"]) >= 3;
  return { colors: readable ? c : base, readable, dark: lum((readable ? c : base).bg) < 0.2 };
}
export interface Look { theme: string; scale: number; custom: Custom; density: string; uiFont: string; codeFont: string; motion: string }
export function applyTheme(p: Look) {
  const { colors: c, dark } = resolveTheme(p.theme, p.custom), s = document.documentElement.style;
  for (const k of tokens) s.setProperty("--" + k, c[k]);
  const base = (!p.theme.startsWith("Default") && p.theme !== "System") || Object.keys(p.custom).length > 0;
  const [bubble, ink] = base ? [c.panel, c.ink] : dark ? ["#13263d", "#7ab8ff"] : ["#e6f0fc", "#0f4c8f"];
  s.setProperty("--bubble", bubble); s.setProperty("--bubble-ink", ink); s.setProperty("--hover", `color-mix(in srgb, ${c.ink} 8%, transparent)`);
  s.setProperty("--ui-font", p.uiFont ? JSON.stringify(p.uiFont) : '"Hanken Grotesk Variable"'); s.setProperty("--code-font", p.codeFont ? JSON.stringify(p.codeFont) : '"JetBrains Mono Variable"');
  s.colorScheme = dark ? "dark" : "light"; s.fontSize = `${p.scale}%`;
  document.documentElement.dataset.density = p.density; document.documentElement.dataset.motion = p.motion;
}
