import { useEffect, useRef } from "react";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import { EditorState, Prec } from "@codemirror/state";
import { minimalSetup } from "codemirror";
import * as Y from "yjs";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import type { Live, Place } from "./net";

/** A draft both people type in, with named carets. Only an explicit Send submits it. */
export function Draft({ live, id, place, hint, onSend, enter, label }: { live: Live; id: string; place: Place; hint: string; onSend?: () => void; enter: boolean; label: string }) {
  const el = useRef<HTMLDivElement>(null), send = useRef(onSend), here = useRef(place);
  send.current = onSend; here.current = place;
  useEffect(() => {
    const d = live.draft(id), undo = new Y.UndoManager(d.text), go = () => { if (!send.current) return false; send.current(); return true; };
    const ed = new EditorView({
      parent: el.current!,
      state: EditorState.create({ doc: d.text.toString(), extensions: [
        Prec.highest(keymap.of([{ key: "Mod-Enter", run: go }, ...(enter ? [{ key: "Enter", run: (v: EditorView) => !v.composing && go() }] : [])])),
        keymap.of(yUndoManagerKeymap), minimalSetup, EditorView.lineWrapping, placeholder(hint),
        EditorView.contentAttributes.of({ "aria-label": label, spellcheck: "true" }), EditorView.domEventHandlers({ focus: () => { live.announce({ ...here.current, doc: id }); return false; } }), yCollab(d.text, d.aware, { undoManager: undo }),
      ] }),
    });
    live.announce({ ...here.current, doc: id });
    return () => { d.aware.setLocalStateField("cursor", null); ed.destroy(); undo.destroy(); };
  }, [live, id, hint, enter, label]);
  return <div className="draft" ref={el} />;
}
