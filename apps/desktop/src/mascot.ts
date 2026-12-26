import type { ReactNode } from "react";
/** An optional companion that a personal build can add in src/local/mascot.tsx. Builds without that file have none. */
export type Mascot = { id: string; name: string; says: string; title: string; Draw: (p: { size?: number; label?: string }) => ReactNode };
