import { useSyncExternalStore } from "react";
import { closeDialog, currentDialog, subscribeDialogs } from "../lib/dialog";
import { Sheet } from "./ui";

// Zeichnet die offenen Rückfragen aus lib/dialog.ts, immer über der App.
export function DialogHost() {
  const dialog = useSyncExternalStore(subscribeDialogs, currentDialog);
  if (!dialog) return null;
  return (
    <Sheet key={dialog.id} title={dialog.title} onClose={() => closeDialog(dialog, false)}>
      {dialog.text && <p className="soft pre">{dialog.text}</p>}
      <div className="actions" style={{ marginTop: 16 }}>
        <button className={dialog.danger ? "btn destructive" : "btn"} onClick={() => closeDialog(dialog, true)}>
          {dialog.confirm ?? "OK"}
        </button>
        {dialog.cancelable && (
          <button className="btn text" onClick={() => closeDialog(dialog, false)}>
            Abbrechen
          </button>
        )}
      </div>
    </Sheet>
  );
}
