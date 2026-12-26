import { mascot } from "#mascot";
import { createContext, useContext } from "react";
import { cleanCustom, themeNames, type Look } from "./themes";
/** This person's own preferences. They stay on this PC and never change what anyone else sees. */
export const defaults = {
  theme: "System", scale: 100, custom: {} as Look["custom"], density: "comfortable", uiFont: "", codeFont: "", motion: "system",
  shape: "arrow", pointerSize: 100, pointerOutline: true, sharePointer: true, shareView: true, showPointers: true, pointerLabels: true, plainPointers: false,
  mascot: true, celebrate: true, touch: true, waves: true,
  nDecision: true, nDone: true, nMessage: true, nBuild: true, nJoin: true, quiet: false, quietFrom: "22:00", quietTo: "08:00",
  autoConnect: true, restore: true, sendKey: "mod",
};
export type Prefs = typeof defaults;
const allowed: Partial<Record<keyof Prefs, readonly string[]>> = { theme: themeNames, density: ["comfortable", "compact"], motion: ["system", "reduced"], shape: ["arrow", "caret", "dot", "ring", ...(mascot ? [mascot.id] : [])], sendKey: ["mod", "enter"] };
const ranges: Partial<Record<keyof Prefs, [number, number]>> = { scale: [80, 160], pointerSize: [70, 160] };
/** Keep known, valid values; fall back to the default for anything else. */
export function cleanPrefs(v: any): Prefs {
  const out: any = { ...defaults };
  for (const k of Object.keys(defaults) as (keyof Prefs)[]) {
    const x = k === "mascot" && mascot ? v?.mascot ?? v?.[mascot.id] : v?.[k]; // earlier versions saved it under its own name
    if (k === "custom") { out.custom = cleanCustom(x) ?? {}; continue; }
    if (typeof x !== typeof defaults[k]) continue;
    if (allowed[k] && !allowed[k]!.includes(x)) continue;
    if (ranges[k] && !(x >= ranges[k]![0] && x <= ranges[k]![1])) continue;
    if (typeof x === "string" && (x.length > 60 || /[<>{};\\]/.test(x))) continue;
    out[k] = x;
  }
  return out;
}
export const loadPrefs = () => { try { return cleanPrefs(JSON.parse(localStorage.getItem("relay.prefs") ?? "{}")); } catch { return { ...defaults }; } };
export const isQuiet = (p: Prefs, d = new Date()) => { if (!p.quiet) return false; const t = d.toTimeString().slice(0, 5); return p.quietFrom <= p.quietTo ? t >= p.quietFrom && t < p.quietTo : t >= p.quietFrom || t < p.quietTo; };
export const still = (p: Prefs) => p.motion === "reduced" || matchMedia("(prefers-reduced-motion: reduce)").matches;

export interface Ui { prefs: Prefs; setPrefs: (p: Partial<Prefs>) => void; openFile: (absolutePath: string) => void; follow: string; setFollow: (device: string) => void }
export const UiCtx = createContext<Ui>(null!);
export const useUi = () => useContext(UiCtx);
