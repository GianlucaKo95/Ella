import { useEffect, useState } from "react";
import { toDateStr } from "../lib/dates";
import { fmtDayShort } from "../lib/format";

// Schreibt das Add-on nach jeder Sicherung (ella/backup.sh).
type Status = { configured: boolean; last: string | null; failed: boolean };
const TOO_OLD_MS = 48 * 60 * 60 * 1000;

export function BackupStatus() {
  const [status, setStatus] = useState<Status | null>(null);

  useEffect(() => {
    fetch("/backup-status.json", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then(setStatus)
      .catch(() => setStatus(null)); // z. B. lokale Entwicklung ohne Add-on
  }, []);

  if (!status) return null;
  const last = status.last ? new Date(status.last) : null;
  const when = last
    ? `${toDateStr(last) === toDateStr(new Date()) ? "heute" : fmtDayShort(last)}, ${last.toTimeString().slice(0, 5)} Uhr`
    : "noch nie";
  const stale = !last || Date.now() - last.getTime() > TOO_OLD_MS;
  return (
    <section className="section">
      <h2>Datensicherung</h2>
      {!status.configured ? (
        <p className="hint warn">Noch nicht eingerichtet. Dafür fehlt das Datenbank-Passwort in den Optionen des Add-ons.</p>
      ) : (
        <p className={status.failed || stale ? "hint warn" : "hint"}>
          Zuletzt gesichert: {when}
          {status.failed && ". Der letzte Versuch ist fehlgeschlagen, der Grund steht im Protokoll des Add-ons."}
        </p>
      )}
    </section>
  );
}
