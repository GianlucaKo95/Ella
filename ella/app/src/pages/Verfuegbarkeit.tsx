import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { fetchAppSettings, notifyAdmins, supabase, type Employee } from "../lib/supabase";
import { fail } from "../lib/errors";
import {
  RELEVANT_DAYS,
  addMonths,
  monthLabel,
  monthStartOf,
  monthDaysMatching,
  mergeUniqueDates,
  isoDayOfWeek,
  toDateStr,
  parseDateStr,
  timeToMinutes,
  toMonthStr
} from "../lib/dates";
import { fmtDayLong, fmtDayShort } from "../lib/format";
import { fetchVacations, vacationOn, type Vacation } from "../lib/vacations";

// An Tagen mit Frühschicht wird zwischen "Früh/Küche"/"Früh/Service"/"Spät"/
// "ganztags" unterschieden (Feedback: sonst kein Unterschied zwischen "kann
// früh" und "kann spät" abbildbar; Folge-Feedback: "müsste bei der
// Frühschicht noch die Auswahl zwischen Küche 07:00 Uhr und Service 08:30 Uhr
// unterschieden werden können" — beide Frühschichten haben seit dem
// rollenabhängigen Default in addShift() unterschiedliche Startzeiten,
// jemand kann aber z. B. nur die eine der beiden übernehmen) — kodiert über
// die bisher ungenutzten from_time/to_time-Spalten, mit der Grenze bei 08:00
// zwischen beiden Fenstern (mittig zwischen den Default-Zeiten 07:00/08:30,
// bleibt bei kleineren Zeitverschiebungen durch den Admin noch robust). An
// Tagen ohne Frühschicht bleibt es bei den einfachen zwei Optionen
// "kann"/"kann nicht" (from_time/to_time bleiben leer).
type DayChoice = "no" | "frueh_kueche" | "frueh_service" | "spaet" | "full";
const FRUEH_KUECHE_WINDOW = { from: "00:00", to: "08:00" };
const FRUEH_SERVICE_WINDOW = { from: "08:00", to: "13:00" };
const SPAET_WINDOW = { from: "13:00", to: "23:59" };

function sameTime(a: string | null, b: string): boolean {
  return a != null && timeToMinutes(a) === timeToMinutes(b);
}

function choiceLabel(choice: DayChoice | null): string {
  switch (choice) {
    case "no":
      return "kann nicht";
    case "frueh_kueche":
      return "Früh, Küche";
    case "frueh_service":
      return "Früh, Service";
    case "spaet":
      return "Spät";
    case "full":
      return "ganztags";
    default:
      return "keine Angabe";
  }
}

type AvailabilityEntry = {
  id: string;
  kind: "recurring" | "one_time";
  day_of_week: number | null;
  specific_date: string | null;
  from_time: string | null;
  to_time: string | null;
  available: boolean;
  note: string | null;
};

type SpecialDay = { date: string; label: string; service_exception: boolean; frueh_exception: boolean };
type EitherOrPair = { id: string; date_a: string; date_b: string };

// Eigener Tab statt Teil des Profils (vorher unten in Profil.tsx) — die lange
// Tagesliste ging dort neben Profilbild/Name/Benachrichtigungen optisch
// unter. Nur für Mitarbeiter relevant: Admins müssen keine Verfügbarkeit
// abgeben (§9/§11) und sehen diesen Tab daher gar nicht (siehe NavBar/App.tsx).
export function Verfuegbarkeit({ employee }: { employee: Employee }) {
  const [entries, setEntries] = useState<AvailabilityEntry[]>([]);
  const [vacations, setVacations] = useState<Vacation[]>([]);
  const [loading, setLoading] = useState(true);
  const [deadline, setDeadline] = useState<string | null>(null);
  const [submittedAt, setSubmittedAt] = useState<string | null>(null);

  const [requiredDays, setRequiredDays] = useState<number[]>(RELEVANT_DAYS);
  const [fruehDays, setFruehDays] = useState<number[]>([]);
  const [specialDays, setSpecialDays] = useState<SpecialDay[]>([]);
  // Tage mit bereits veröffentlichtem Dienstplan — Verfügbarkeit dafür ist
  // gesperrt (auch serverseitig per RLS, siehe Migration
  // 0017_lock_availability_after_publish.sql), damit niemand nach der
  // Zuweisung noch unbemerkt "kann nicht" einträgt.
  const [publishedDates, setPublishedDates] = useState<Set<string>>(new Set());
  // Entweder/Oder-Tage (Feedback: "wenn ich für Tag 1 eingeplant werde, kann
  // ich an Tag 2 nicht oder wenn ich an Tag 2 eingeplant bin, kann ich an Tag
  // 1 nicht") — mehrere Paare möglich, je Paar genau 2 Tage, reine
  // Zusatzinformation für den Hinweis in der Schichtplanung (AdminPlanning.tsx).
  // Jeder Tag kann höchstens Teil eines Paares sein.
  const [eitherOrPairs, setEitherOrPairs] = useState<EitherOrPair[]>([]);
  // Checkbox an einem Tag ohne (noch) gewählten Partner-Tag — rein lokaler
  // UI-Zustand, damit die Checkbox schon gesetzt aussieht, bevor ein Paar in
  // der Datenbank existiert (Feedback: "als Check-Box an den Tag anfügen und
  // wenn der Haken gesetzt ist ein Feld mit dem zu verknüpfenden Tag öffnet").
  const [openExtras, setOpenExtras] = useState<Set<string>>(new Set());
  const [pendingEitherOr, setPendingEitherOr] = useState<Set<string>>(new Set());
  // Einreichbarer Monat — kein fester "heute + 1 Monat" mehr, sondern immer
  // der Monat direkt nach dem zuletzt tatsächlich veröffentlichten (Feedback:
  // "Es soll unabhängig davon sein ob es eine offene Schicht im nächsten
  // Monat gibt oder nicht. Sobald der Schichtplan für bspw. Oktober
  // veröffentlicht ist, sollen die MA ihre Zeiten für November eintragen
  // können"). `null`, solange noch nie irgendein Monat veröffentlicht wurde.
  const [targetMonth, setTargetMonth] = useState<Date | null>(null);

  // Nur Tage, an denen das Café geöffnet ist (service_days) — nicht die
  // Back-Tage: Backeinträge werden per Truppe zugewiesen (AdminPlanning),
  // nicht anhand individueller Verfügbarkeit, daher wird dafür auch keine
  // eingetragen.
  useEffect(() => {
    fetchAppSettings().then((s) => {
      setRequiredDays(s.service_days);
      setFruehDays(s.frueh_days);
    });
    supabase
      .from("special_days")
      .select("date,label,service_exception,frueh_exception")
      .then(({ data }) => setSpecialDays((data as SpecialDay[]) || []));
  }, []);

  // `silent`: nach einer einzelnen Eingabe (Tages-Wahl, Notiz, Entweder/Oder)
  // neu laden, ohne die Liste kurz durch "Lädt…" zu ersetzen (Feedback: "Wenn
  // ich bei Verfügbarkeiten eine Eingabe mache springe ich automatisch wieder
  // zum Anfang zurück. Das ist sehr nervig und macht die Eingabe schwer") —
  // das kurze Verschwinden der (langen) Tagesliste ließ die Seite massiv
  // einschrumpfen, der Browser hat die Scrollposition daraufhin auf
  // die neue, viel kürzere Seite geklemmt und blieb dort, obwohl die Liste
  // direkt danach wieder ihre volle Höhe bekam. Nur der allererste Ladevorgang
  // (Seitenaufruf) zeigt noch "Lädt…", jede Neuladung nach einer eigenen
  // Aktion aktualisiert die bereits sichtbare Liste an Ort und Stelle.
  async function load(silent = false) {
    if (!silent) setLoading(true);
    const [entriesRes, publishedRes, eitherOrRes] = await Promise.all([
      supabase.from("availability_entries").select("*").eq("employee_id", employee.id).order("day_of_week"),
      // Neueste zuerst: gebraucht wird der letzte veröffentlichte Monat, und
      // Supabase liefert höchstens 1000 Zeilen.
      supabase.from("shifts").select("date").eq("status", "published").order("date", { ascending: false }),
      supabase.from("availability_either_or_pairs").select("id,date_a,date_b").eq("employee_id", employee.id)
    ]);
    setEntries((entriesRes.data as AvailabilityEntry[]) || []);
    const published = new Set(((publishedRes.data as { date: string }[]) || []).map((r) => r.date));
    setPublishedDates(published);
    setEitherOrPairs((eitherOrRes.data as EitherOrPair[]) || []);

    const latestPublishedMonth = Array.from(published).reduce<Date | null>((latest, dateStr) => {
      const m = monthStartOf(parseDateStr(dateStr));
      return !latest || m > latest ? m : latest;
    }, null);
    const target = latestPublishedMonth ? addMonths(latestPublishedMonth, 1) : null;
    setTargetMonth(target);

    if (target) {
      const targetMonthStr = toMonthStr(target);
      const [deadlineRes, submissionRes] = await Promise.all([
        supabase.from("availability_deadlines").select("deadline").eq("month", targetMonthStr).maybeSingle(),
        supabase
          .from("availability_submissions")
          .select("submitted_at")
          .eq("employee_id", employee.id)
          .eq("month", targetMonthStr)
          .maybeSingle()
      ]);
      setDeadline(deadlineRes.data?.deadline ?? null);
      setSubmittedAt(submissionRes.data?.submitted_at ?? null);
    } else {
      setDeadline(null);
      setSubmittedAt(null);
    }
    if (!silent) setLoading(false);
  }

  useEffect(() => {
    load();
    fetchVacations(toDateStr(new Date()), undefined, employee.id).then(({ vacations: list, error }) => {
      if (error) fail("Dein Urlaub konnte nicht geladen werden", error);
      setVacations(list);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employee.id]);

  // Direkte Tagesauswahl statt wiederkehrender Wochentags-Regel + Ausnahmen
  // (Feedback: "jeden Freitag anlegen und dann Ausnahmen auswählen" war viel
  // zu umständig) — für den einreichbaren Monat wird für jeden relevanten
  // Tag einzeln kann/kann nicht gesetzt, jeweils als 'one_time'-Eintrag auf
  // das genaue Datum. is_colleague_available/availabilityFor lesen 'one_time'
  // ohnehin vorrangig vor 'recurring', hier also keine Backend-Änderung nötig.
  const specialByDate = new Map(specialDays.map((sd) => [sd.date, sd]));
  // Vom Admin angelegte Sondertage (Feiertage, Muttertag, ...) mit
  // "zusätzlich geöffnet" ODER "zusätzlich Frühschicht" ergänzen die normalen
  // Öffnungstage um einzelne Zusatztermine im einreichbaren Monat — auch ein
  // reiner frueh_exception-Sondertag (ohne zusätzliche Öffnung) braucht eine
  // Verfügbarkeitsabfrage, sonst könnte niemand "kann Früh" dafür angeben.
  const extraServiceDates = targetMonth
    ? specialDays
        .filter((sd) => sd.service_exception || sd.frueh_exception)
        .map((sd) => parseDateStr(sd.date))
        .filter((d) => d.getFullYear() === targetMonth.getFullYear() && d.getMonth() === targetMonth.getMonth())
    : [];
  const relevantDates = targetMonth ? mergeUniqueDates(monthDaysMatching(targetMonth, requiredDays), extraServiceDates) : [];
  const oneTimeEntries = entries.filter((e) => e.kind === "one_time");
  const oneTimeByDate = new Map(oneTimeEntries.map((e) => [e.specific_date as string, e]));
  // Jeder Tag steckt in höchstens einem Paar — als Map von jedem der beiden
  // Tage auf das gemeinsame Paar, damit sich der Partner-Tag pro Zeile ohne
  // weitere Suche nachschlagen lässt.
  const pairByDate = new Map<string, EitherOrPair>();
  for (const p of eitherOrPairs) {
    pairByDate.set(p.date_a, p);
    pairByDate.set(p.date_b, p);
  }

  function choiceFor(entry: AvailabilityEntry | undefined): DayChoice | null {
    if (!entry) return null;
    if (!entry.available) return "no";
    if (sameTime(entry.from_time, FRUEH_KUECHE_WINDOW.from) && sameTime(entry.to_time, FRUEH_KUECHE_WINDOW.to)) return "frueh_kueche";
    if (sameTime(entry.from_time, FRUEH_SERVICE_WINDOW.from) && sameTime(entry.to_time, FRUEH_SERVICE_WINDOW.to)) return "frueh_service";
    if (sameTime(entry.from_time, SPAET_WINDOW.from) && sameTime(entry.to_time, SPAET_WINDOW.to)) return "spaet";
    // Ein gesetztes, aber zu keinem der obigen Fenster passendes Zeitfenster
    // ist ein Altbestand vom früheren, einzelnen "Früh"-Fenster (00:00–13:00,
    // vor der Aufteilung in Küche/Service) — dafür lässt sich nicht mehr
    // rückwirkend erraten, welche der beiden Rollen gemeint war. Absichtlich
    // kein Button vorausgewählt (statt fälschlich "ganztags" zu zeigen), die
    // Person muss den Tag einmal neu bestätigen.
    if (entry.from_time || entry.to_time) return null;
    return "full";
  }

  // Feedback: "Ich bräuchte auch noch bei den Verfügbarkeiten pro Tag ein
  // Notizfeld" — nutzt die schon seit Migration 0001 bestehende, bisher nie
  // in der UI verwendete `availability_entries.note`-Spalte. Bewusst nur für
  // einen Tag mit bereits gewähltem kann/kann-nicht editierbar (kein
  // eigenständiges Anlegen einer Verfügbarkeitszeile allein durch eine
  // Notiz) — sonst würde eine reine Notiz ohne explizite Wahl den Tag über
  // `choiceFor()`/`isDayAnswered` fälschlich als "ganztags verfügbar"
  // beantwortet erscheinen lassen.
  // Ohne diese Meldung hielte man einen nicht gespeicherten Tag oder eine nicht
  // eingereichte Verfügbarkeit für erledigt.
  function reportError(error: { message: string } | null): boolean {
    if (error) fail("Das wurde nicht gespeichert", error);
    return !!error;
  }

  async function updateDayNote(dateStr: string, note: string) {
    const existing = oneTimeByDate.get(dateStr);
    if (!existing) return;
    const { error } = await supabase.from("availability_entries").update({ note: note.trim() || null }).eq("id", existing.id);
    reportError(error);
    load(true);
  }

  async function setDayAvailability(dateStr: string, choice: DayChoice) {
    const window =
      choice === "frueh_kueche"
        ? FRUEH_KUECHE_WINDOW
        : choice === "frueh_service"
          ? FRUEH_SERVICE_WINDOW
          : choice === "spaet"
            ? SPAET_WINDOW
            : null;
    const patch = { available: choice !== "no", from_time: window?.from ?? null, to_time: window?.to ?? null };
    const existing = oneTimeByDate.get(dateStr);
    if (existing) {
      reportError((await supabase.from("availability_entries").update(patch).eq("id", existing.id)).error);
    } else {
      const { error } = await supabase.from("availability_entries").insert({
        employee_id: employee.id,
        kind: "one_time",
        specific_date: dateStr,
        ...patch
      });
      reportError(error);
    }
    load(true);
  }

  // Ersetzt (löscht zuerst) ein eventuell schon bestehendes Paar für diesen
  // Tag und legt bei gewähltem Partner-Tag ein neues an — ein leerer
  // `partnerDateStr` löscht nur, ohne ein neues Paar anzulegen.
  async function setEitherOrPartner(dateStr: string, partnerDateStr: string) {
    const existing = pairByDate.get(dateStr);
    if (existing) {
      await supabase.from("availability_either_or_pairs").delete().eq("id", existing.id);
    }
    if (partnerDateStr) {
      const { error } = await supabase.from("availability_either_or_pairs").insert({
        employee_id: employee.id,
        date_a: dateStr,
        date_b: partnerDateStr
      });
      reportError(error);
    }
    load(true);
  }

  // Ein gesperrter Tag (Dienstplan schon veröffentlicht) zählt nicht als
  // "offen" — sonst könnte das Einreichen nie vollständig werden, falls der
  // Admin einen Tag veröffentlicht, bevor die Person ihn ausgefüllt hat. Ein
  // Tag mit nicht mehr erkennbarem Zeitfenster (Altbestand des früheren
  // einzelnen "Früh"-Buttons, s. `choiceFor()`) zählt bewusst NICHT als
  // beantwortet — sonst würde das "bereit zum Einreichen" so einen Tag
  // verdecken, den die Person eigentlich neu bestätigen sollte.
  const isDayAnswered = (d: Date) =>
    choiceFor(oneTimeByDate.get(toDateStr(d))) !== null ||
    publishedDates.has(toDateStr(d)) ||
    !!vacationOn(vacations, employee.id, toDateStr(d));
  const isComplete = relevantDates.every(isDayAnswered);
  const missingCount = relevantDates.filter((d) => !isDayAnswered(d)).length;
  const isLate = deadline ? new Date() > new Date(deadline + "T23:59:59") : false;
  // Nur noch offene Tage stehen für neue Entweder/Oder-Paare zur Auswahl —
  // ein bereits veröffentlichter Tag ist ohnehin nicht mehr planbar.
  const openDates = relevantDates.filter(
    (d) => !publishedDates.has(toDateStr(d)) && !vacationOn(vacations, employee.id, toDateStr(d))
  );

  async function submitMonth() {
    if (!targetMonth) return;
    const { error } = await supabase
      .from("availability_submissions")
      .upsert({ employee_id: employee.id, month: toMonthStr(targetMonth) }, { onConflict: "employee_id,month" });
    if (reportError(error)) return;
    await notifyAdmins("availability_submitted", `${employee.name} hat die Verfügbarkeit für ${monthLabel(targetMonth)} eingereicht`);
    load(true);
  }

  const answeredCount = relevantDates.length - missingCount;
  const title = targetMonth ? monthLabel(targetMonth) : "Verfügbarkeit";
  const submit = targetMonth && !submittedAt && !loading && (
    <button className="btn full" onClick={submitMonth} disabled={!isComplete}>
      {isComplete ? `${monthLabel(targetMonth)} einreichen` : `Noch ${missingCount} ${missingCount === 1 ? "Tag" : "Tage"} offen`}
    </button>
  );

  return (
    <div>
      <div className="page-head">
        <h1>{title}</h1>
        {loading ? (
          <p>Lädt…</p>
        ) : !targetMonth ? (
          <p>
            Sobald der erste Dienstplan veröffentlicht ist, trägst du hier ein, wann du im Monat danach arbeiten kannst.
          </p>
        ) : submittedAt ? (
          <p>
            Eingereicht am {fmtDayShort(new Date(submittedAt))} Bis der Dienstplan steht, kannst du alles noch ändern.
            Änderungen werden sofort gespeichert.
          </p>
        ) : (
          <p>
            Wann kannst du arbeiten? {answeredCount} von {relevantDates.length} Tagen ausgefüllt
            {deadline && (
              <span className={isLate ? "sub alert strong" : "sub"}>
                Stichtag {fmtDayLong(deadline)}
                {isLate && ", überfällig"}
              </span>
            )}
          </p>
        )}
      </div>

      {!loading && targetMonth && (
        <p className="hint">
          Urlaub trägst du im <Link to="/profil">Profil</Link> ein, die Tage sind hier dann erledigt.
        </p>
      )}

      {!loading && targetMonth && (
        <div className="fold">
          {relevantDates.map((d) => {
            const dateStr = toDateStr(d);
            const entry = oneTimeByDate.get(dateStr);
            const choice = choiceFor(entry);
            const specialDay = specialByDate.get(dateStr);
            const hasFrueh = fruehDays.includes(isoDayOfWeek(d)) || specialDay?.frueh_exception === true;
            const onVacation = !!vacationOn(vacations, employee.id, dateStr);
            const locked = publishedDates.has(dateStr) || onVacation;
            const pair = pairByDate.get(dateStr);
            const partnerDate = pair ? (pair.date_a === dateStr ? pair.date_b : pair.date_a) : "";
            const eitherOrChecked = !!pair || pendingEitherOr.has(dateStr);
            // Notiz und Entweder/Oder braucht kaum jemand an jedem Tag — nur
            // zeigen, wenn aufgeklappt oder schon etwas eingetragen ist.
            const extraOpen = openExtras.has(dateStr) || eitherOrChecked || !!entry?.note;
            const options: DayChoice[] = hasFrueh ? ["full", "frueh_kueche", "frueh_service", "spaet", "no"] : ["full", "no"];
            return (
              <div className="avail" key={dateStr}>
                <div className="avail-head">
                  <h3>
                    {fmtDayLong(d)}
                    {specialDay && <span className="sub">{specialDay.label}</span>}
                  </h3>
                  {locked && <span className="small soft">{onVacation ? "Urlaub" : `${choiceLabel(choice)}, Plan steht`}</span>}
                </div>
                {!locked && (
                  <>
                    <div className="choices">
                      {options.map((o) => (
                        <button
                          key={o}
                          aria-pressed={choice === o}
                          className={choice === o ? (o === "no" ? "no" : "on") : ""}
                          onClick={() => setDayAvailability(dateStr, o)}
                        >
                          {o === "full" && !hasFrueh ? "kann" : choiceLabel(o)}
                        </button>
                      ))}
                    </div>
                    {!extraOpen && (
                      <button
                        className="btn text flush"
                        onClick={() => setOpenExtras((prev) => new Set(prev).add(dateStr))}
                      >
                        Notiz oder Entweder/Oder
                      </button>
                    )}
                    {extraOpen && (
                      <div className="avail-extra">
                        <input
                          type="text"
                          aria-label={`Notiz für ${fmtDayLong(d)}`}
                          placeholder={entry ? "Notiz, z. B. Grund oder Uhrzeit" : "Erst oben wählen, dann Notiz"}
                          disabled={!entry}
                          defaultValue={entry?.note ?? ""}
                          onBlur={(e) => e.target.value !== (entry?.note ?? "") && updateDayNote(dateStr, e.target.value)}
                        />
                        <label className="check">
                          <input
                            type="checkbox"
                            checked={eitherOrChecked}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setPendingEitherOr((prev) => new Set(prev).add(dateStr));
                              } else {
                                setPendingEitherOr((prev) => {
                                  const next = new Set(prev);
                                  next.delete(dateStr);
                                  return next;
                                });
                                if (pair) setEitherOrPartner(dateStr, "");
                              }
                            }}
                          />
                          Entweder dieser oder ein anderer Tag
                        </label>
                        {eitherOrChecked && (
                          <select
                            aria-label="Anderer Tag"
                            value={partnerDate}
                            onChange={(e) => setEitherOrPartner(dateStr, e.target.value)}
                          >
                            <option value="">Anderen Tag wählen</option>
                            {openDates
                              .filter((other) => {
                                const otherStr = toDateStr(other);
                                if (otherStr === dateStr) return false;
                                const otherPair = pairByDate.get(otherStr);
                                // Tage, die schon Teil eines ANDEREN Paares sind, nicht anbieten.
                                return !otherPair || otherPair === pair;
                              })
                              .map((other) => (
                                <option key={toDateStr(other)} value={toDateStr(other)}>
                                  {fmtDayLong(other)}
                                </option>
                              ))}
                          </select>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
      {submit && <div style={{ marginTop: 20 }}>{submit}</div>}
    </div>
  );
}
