import { tell } from "./dialog";

// Fehler in verständlichem Deutsch melden. Der technische Originaltext von
// Supabase/Browser (meist Englisch) gehört in die Konsole, nicht in die App.

export function errorText(error: unknown): string {
  const { code, message = "" } = (error ?? {}) as { code?: string; message?: string };
  // Eigene Meldungen aus der Datenbank (raise exception) sind schon deutsch.
  if (code === "P0001") return message;
  if (/failed to fetch|load failed|networkerror|network request/i.test(message)) {
    return "Keine Verbindung. Prüfe dein Internet und versuche es noch einmal.";
  }
  if (code === "42501" || code === "PGRST301" || code === "PGRST303" || /jwt/i.test(message)) {
    return "Dafür fehlt die Berechtigung, oder deine Anmeldung ist abgelaufen. Melde dich ab und wieder an.";
  }
  return "Bitte versuche es noch einmal.";
}

/** fail("Schicht konnte nicht gelöscht werden", error) */
export function fail(what: string, error: unknown) {
  console.error(what, error);
  void tell(what, errorText(error));
}
