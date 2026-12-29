import type { PushState } from "../lib/push";

// Reiner Anzeige-Teil des Push-Umschalters (Zustand/Logik kommt aus
// usePushToggle) — wiederverwendet in AdminPlanning und Profil.
export function PushToggleButton({
  state,
  busy,
  error,
  onToggle
}: {
  state: PushState | "loading";
  busy: boolean;
  error: string | null;
  onToggle: () => void;
}) {
  return (
    <>
      {state === "unsupported" && <p className="hint warn">Dieser Browser unterstützt keine Push-Benachrichtigungen.</p>}
      {state === "denied" && (
        <p className="hint warn">
          Benachrichtigungen sind für diese Seite gesperrt. Erlaube sie in den Einstellungen von Browser oder App und
          lade dann neu.
        </p>
      )}
      {error && <p className="hint warn">{error}</p>}
      <button className={state === "subscribed" ? "btn quiet" : "btn"} disabled={busy || state === "unsupported" || state === "denied" || state === "loading"} onClick={onToggle}>
        {state === "subscribed" ? "Benachrichtigungen ausschalten" : "Benachrichtigungen einschalten"}
      </button>
    </>
  );
}
