import { useEffect, useState } from "react";
import { choose, hasLocalHost, remember, remembered, shell, type Conn, type Live, type Remembered } from "./net";
import type { useShell } from "./Setup";
import { Dialog, useAct } from "./ui";

/** The one place to share, stop sharing, join a friend and come back. */
export function Where({ live, sh, close, share, join, swap }: { live: Live; sh: ReturnType<typeof useShell>; close: () => void; share: () => void; join: () => void; swap: (c: Conn | null) => void }) {
  const { act, busy, note } = useAct(), [list, setList] = useState<Remembered[]>([]), mine = hasLocalHost(), home = live.conn.host, on = !!sh.s?.network;
  const load = () => remembered().then(setList, () => {}); useEffect(() => { void load(); void sh.load(); }, []);
  const stop = async () => { await shell("network", { on: false }); await sh.load(); };
  const back = () => { choose(""); swap(null); };
  return <Dialog title="Share or join" close={close}><div className="where">
    {mine && <section className="ask"><h3>My Claude{home && <small>You're here</small>}</h3>
      <p role="status">{on ? "Sharing is on. Friends you let in can connect." : "Sharing is off. Nobody else can connect."}</p>
      <div className="row">{!home && <button className="primary" onClick={back}>Go back to my Claude</button>}{on ? <><button disabled={busy} onClick={() => act(stop)}>Stop sharing</button>{home && <button onClick={share}>Invite a friend</button>}</> : home && <button className="primary" onClick={share}>Share my Claude</button>}</div></section>}
    <section className="ask"><h3>Join a friend</h3>
      {list.map((r) => { const here = !home && live.conn.base === r.base; return <div key={r.base} className="row"><span className="grow">{r.name}{here && <small>You're here</small>}</span>{!here && <button className="primary" onClick={() => { choose(r.base); swap({ base: r.base, token: r.token, host: false }); }}>Go to {r.name}</button>}<button className="ghost" onClick={() => { if (confirm(`Leave ${r.name} for good? You'd need a new invite to come back.`)) void act(async () => { await remember(r.base, "", ""); if (here) back(); else await load(); }); }}>Leave</button></div>; })}
      <div className="row">{on && home && <button className={list.length ? "" : "primary"} disabled={busy} onClick={() => act(async () => { await stop(); join(); })}>Stop sharing and join a friend</button>}{!(on && home) && <button className={list.length || !home ? "" : "primary"} onClick={join}>{list.length ? "Join someone else" : "Join with an invite"}</button>}</div></section>{note}
  </div></Dialog>;
}
