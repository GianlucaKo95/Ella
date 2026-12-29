import { useState } from "react";
import { changeMyPassword } from "../lib/supabase";

const MIN_LENGTH = 6; // wie beim ersten Login (Edge Function set-password)

// Eigenes Passwort ändern. Das aktuelle wird abgefragt, damit niemand es an
// einem offen liegenden Handy ändern kann.
export function PasswordForm({ employeeId, name }: { employeeId: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  function close() {
    setOpen(false);
    setCurrent("");
    setNext("");
    setRepeat("");
    setShow(false);
    setError(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (next.length < MIN_LENGTH) return setError(`Das neue Passwort braucht mindestens ${MIN_LENGTH} Zeichen`);
    if (next !== repeat) return setError("Die beiden neuen Passwörter sind nicht gleich");
    if (next === current) return setError("Das neue Passwort ist dasselbe wie das aktuelle");
    setError(null);
    setBusy(true);
    const problem = await changeMyPassword(employeeId, current, next);
    setBusy(false);
    if (problem) return setError(problem);
    close();
    setSaved(true);
  }

  if (!open) {
    return (
      <>
        {saved && (
          <p className="hint" role="status">
            Dein Passwort ist geändert
          </p>
        )}
        <button
          className="btn quiet"
          onClick={() => {
            setSaved(false);
            setOpen(true);
          }}
        >
          Passwort ändern
        </button>
      </>
    );
  }

  const type = show ? "text" : "password";
  return (
    <form onSubmit={submit}>
      {/* Damit Passwort-Manager den richtigen Eintrag aktualisieren. */}
      <input type="text" autoComplete="username" value={name} readOnly hidden />
      <label className="field">
        <span className="label">Aktuelles Passwort</span>
        <input type={type} value={current} onChange={(e) => setCurrent(e.target.value)} required autoFocus autoComplete="current-password" />
      </label>
      <label className="field">
        <span className="label">Neues Passwort, mindestens {MIN_LENGTH} Zeichen</span>
        <input type={type} value={next} onChange={(e) => setNext(e.target.value)} required autoComplete="new-password" />
      </label>
      <label className="field">
        <span className="label">Neues Passwort wiederholen</span>
        <input type={type} value={repeat} onChange={(e) => setRepeat(e.target.value)} required autoComplete="new-password" />
      </label>
      <label className="check" style={{ margin: "-8px 0 12px" }}>
        <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />
        Passwörter anzeigen
      </label>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button className="btn" type="submit" disabled={busy}>
          {busy ? "Speichert…" : "Speichern"}
        </button>
        <button className="btn text" type="button" onClick={close}>
          Abbrechen
        </button>
      </div>
    </form>
  );
}
