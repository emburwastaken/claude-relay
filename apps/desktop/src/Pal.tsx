import { mascot } from "#mascot";
import { useUi } from "./prefs";
/** Draws the companion if this build has one and the person hasn't hidden it. */
export function Pal({ size, on }: { size?: number; on?: boolean }) { const ui = useUi(); return mascot && (on ?? ui?.prefs.mascot) ? <mascot.Draw size={size} /> : null; }
export { mascot };
