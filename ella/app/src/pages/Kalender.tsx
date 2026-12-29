import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { fetchAppSettings, notifyAdmins, supabase, type Employee } from "../lib/supabase";
import { fail } from "../lib/errors";
import { icsFeedUrl } from "../lib/ics";
import {
  DAY_NAMES,
  addMonths,
  billingPeriod,
  formatDayMonth,
  hoursBetween,
  isoDayOfWeek,
  monthGrid,
  monthLabel,
  monthStartOf,
  parseDateStr,
  toDateStr
} from "../lib/dates";

import { fmtDayLong, fmtDayShort, fmtHours, fmtRange, shiftLabel, typeLabel } from "../lib/format";
import { IconCalendar } from "../components/icons";
import { SwapPicker } from "../components/SwapPicker";
import { PeriodNav } from "../components/ui";

type Shift = {
  id: string;
  date: string;
  shift_type: "frueh" | "spaet";
  role_tag: "kueche" | "service" | null;
  start_time: string;
  end_time: string;
  employee_id: string | null;
  employees: { name: string } | null;
};

export function Kalender({ employee }: { employee: Employee }) {
  const todayStr = toDateStr(new Date());
  // Von einer Benachrichtigung aus verlinkt (z. B. "/kalender?date=2026-09-01"
  // nach Veröffentlichen des Septemberplans, s. NotificationBell.tsx) —
  // Monat und ausgewählter Tag starten dann direkt beim richtigen Ziel statt
  // beim aktuellen Monat/heute.
  const [searchParams] = useSearchParams();
  const linkedDateParam = searchParams.get("date");
  const linkedDate = linkedDateParam ? parseDateStr(linkedDateParam) : null;
  const [monthStart, setMonthStart] = useState(() => monthStartOf(linkedDate ?? new Date()));
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [selectedDate, setSelectedDate] = useState<string | null>(linkedDateParam ?? todayStr);
  const [billingStartDay, setBillingStartDay] = useState(1);
  const [serviceDays, setServiceDays] = useState<number[]>([3, 4, 5, 6]);
  const [ownBakeDates, setOwnBakeDates] = useState<Set<string>>(new Set());
  const [ownPeriodShifts, setOwnPeriodShifts] = useState<Shift[]>([]);
  const [colleagues, setColleagues] = useState<{ id: string; name: string }[]>([]);
  const [swapPickerFor, setSwapPickerFor] = useState<string | null>(null);
  const [swapTarget, setSwapTarget] = useState("");
  // Feedback: "Momentan werden mir beim Tauschvorschlag alle angezeigt und
  // nicht nur die die 'Kann' für diesen Tag und Schicht angeklickt haben" —
  // ersetzt die vorherige "alle anzeigen + nach Auswahl dezent warnen"-Logik
  // (is_colleague_available) durch eine echte Eingrenzung der Auswahl selbst
  // (colleagues_available_for, Migration 0033).
  const [availableSwapColleagues, setAvailableSwapColleagues] = useState<{ id: string; name: string }[]>([]);
  const [swapColleaguesLoading, setSwapColleaguesLoading] = useState(false);
  const [swapRequestedShifts, setSwapRequestedShifts] = useState<Set<string>>(new Set());
  // Feedback: "Die Schicht wird dann ja als leer angezeigt. Dort soll dann
  // ein Button hin mit dem ich sagen kann, dass ich die Schicht übernehmen
  // kann" — eigene offene Meldungen für unbesetzte Schichten (Migration
  // 0035, shift_claims), damit der Button nach dem Melden durch einen
  // Wartehinweis ersetzt wird statt erneut klickbar zu bleiben.
  const [myPendingClaims, setMyPendingClaims] = useState<Set<string>>(new Set());
  const [claimSubmitting, setClaimSubmitting] = useState<string | null>(null);

  const grid = useMemo(() => monthGrid(monthStart), [monthStart]);

  useEffect(() => {
    fetchAppSettings().then((s) => {
      setBillingStartDay(s.billing_period_start_day);
      setServiceDays(s.service_days);
    });
    supabase
      .from("employees")
      .select("id,name")
      .eq("active", true)
      .neq("id", employee.id)
      .order("name")
      .then(({ data }) => setColleagues(data || []));
    supabase
      .from("shift_swap_requests")
      .select("shift_id")
      .eq("requested_by", employee.id)
      .eq("status", "pending")
      .then(({ data }) => setSwapRequestedShifts(new Set((data || []).map((r) => r.shift_id))));
    supabase
      .from("shift_claims")
      .select("shift_id")
      .eq("employee_id", employee.id)
      .eq("status", "pending")
      .then(({ data }) => setMyPendingClaims(new Set((data || []).map((r) => r.shift_id))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function claimShift(shift: Shift) {
    setClaimSubmitting(shift.id);
    const { error } = await supabase.from("shift_claims").insert({ shift_id: shift.id, employee_id: employee.id });
    if (!error) {
      setMyPendingClaims((prev) => new Set(prev).add(shift.id));
      await notifyAdmins(
        "shift_claim_submitted",
        `${employee.name} kann die offene Schicht übernehmen (${fmtDayShort(shift.date)} ${typeLabel(shift.shift_type)})`
      );
    } else {
      fail("Konnte nicht gemeldet werden", error);
    }
    setClaimSubmitting(null);
  }

  // Grenzt die Kolleg:in-Auswahl per serverseitiger Funktion (keine
  // Rohdaten-Einsicht in fremde Verfügbarkeiten) auf Personen ein, die für
  // genau diesen Tag und diese Schicht explizit "kann" eingetragen haben und
  // nicht bereits selbst zeitlich überlappend eingeteilt sind (Migration
  // 0034, Feedback: "muss nur noch abgeglichen werden, welcher Kollege/in zu
  // der Zeit schon eingetragen ist und deshalb ja auch nicht kann").
  async function openSwapPicker(shiftId: string, dateStr: string, startTime: string, endTime: string) {
    setSwapPickerFor(shiftId);
    setSwapTarget("");
    setSwapColleaguesLoading(true);
    const { data } = await supabase.rpc("colleagues_available_for", {
      check_date: dateStr,
      check_start_time: startTime,
      check_end_time: endTime
    });
    const availableIds = new Set((data || []).map((r: { employee_id: string }) => r.employee_id));
    setAvailableSwapColleagues(colleagues.filter((c) => availableIds.has(c.id)));
    setSwapColleaguesLoading(false);
  }

  async function offerSwap(shiftId: string) {
    if (!swapTarget) return;
    const { error } = await supabase
      .from("shift_swap_requests")
      .insert({ shift_id: shiftId, requested_by: employee.id, offered_to: swapTarget });
    if (!error) {
      setSwapRequestedShifts((prev) => new Set(prev).add(shiftId));
      setSwapPickerFor(null);
      setSwapTarget("");
    } else {
      fail("Die Schicht konnte nicht angeboten werden", error);
    }
  }

  const period = useMemo(() => billingPeriod(new Date(), billingStartDay), [billingStartDay]);

  useEffect(() => {
    const rangeStart = toDateStr(grid[0]);
    const rangeEnd = toDateStr(grid[grid.length - 1]);
    supabase
      .from("shifts")
      // `employees!employee_id(...)` statt `employees(...)`: `shifts` hat mit
      // `employee_id` UND `created_by` zwei Fremdschlüssel auf `employees` —
      // ohne den Spalten-Hint kann PostgREST nicht entscheiden, über welchen
      // eingebettet werden soll, und liefert einen Fehler statt Daten (leer
      // verschluckt, da hier kein `error` geprüft wird — Feedback: "in der
      // Kalenderansicht wird nur die Backschicht angezeigt und weder meine
      // Dienstplan Schichten noch die der anderen").
      .select("id,date,shift_type,role_tag,start_time,end_time,employee_id,employees!employee_id(name)")
      .eq("status", "published")
      .gte("date", rangeStart)
      .lte("date", rangeEnd)
      .order("start_time")
      .then(({ data }) => setShifts((data as unknown as Shift[]) || []));

    if (employee.bake_team_id) {
      supabase
        .from("bake_plan_entries")
        .select("date")
        .eq("bake_team_id", employee.bake_team_id)
        .eq("status", "published")
        .gte("date", rangeStart)
        .lte("date", rangeEnd)
        .then(({ data }) => setOwnBakeDates(new Set((data || []).map((b) => b.date))));
    } else {
      setOwnBakeDates(new Set());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monthStart]);

  // Eigene Stunden/Schichten im aktuellen Abrechnungszeitraum (admin-
  // einstellbarer Zeitraum, unabhängig vom gerade angezeigten Monat im Grid).
  useEffect(() => {
    supabase
      .from("shifts")
      .select("id,date,shift_type,role_tag,start_time,end_time,employee_id,employees!employee_id(name)")
      .eq("status", "published")
      .eq("employee_id", employee.id)
      .gte("date", toDateStr(period.start))
      .lte("date", toDateStr(period.end))
      .then(({ data }) => setOwnPeriodShifts((data as unknown as Shift[]) || []));
  }, [period, employee.id]);

  const shiftsByDate = useMemo(() => {
    const map = new Map<string, Shift[]>();
    for (const s of shifts) {
      if (!map.has(s.date)) map.set(s.date, []);
      map.get(s.date)!.push(s);
    }
    return map;
  }, [shifts]);

  const projectedHours = useMemo(
    () => ownPeriodShifts.reduce((total, s) => total + hoursBetween(s.start_time, s.end_time), 0),
    [ownPeriodShifts]
  );
  const ownShiftCount = ownPeriodShifts.length;

  const selectedShifts = selectedDate ? shiftsByDate.get(selectedDate) ?? [] : [];
  const selectedDateClosed = selectedDate ? !serviceDays.includes(isoDayOfWeek(new Date(selectedDate))) : false;

  // Die sechste Woche nur zeigen, wenn sie noch zum Monat gehört.
  const visibleDays = grid[35].getMonth() === monthStart.getMonth() ? grid : grid.slice(0, 35);

  return (
    <div>
      <PeriodNav
        title={monthLabel(monthStart)}
        onPrev={() => setMonthStart((m) => addMonths(m, -1))}
        onNext={() => setMonthStart((m) => addMonths(m, 1))}
        onToday={() => setMonthStart(monthStartOf(new Date()))}
      />
      <div className="cal">
        {DAY_NAMES.map((d) => (
          <span className="cal-wd" key={d}>
            {d.slice(0, 2)}
          </span>
        ))}
        {visibleDays.map((d) => {
          const dateStr = toDateStr(d);
          const dayShifts = shiftsByDate.get(dateStr) ?? [];
          // Alle eigenen Schichten des Tages berücksichtigen, nicht nur die
          // erste gefundene — sonst zählte eine zweite eigene Schicht (Früh
          // **und** Spät am selben Tag) fälschlich als Kolleg:in in
          // otherCount/"+X" mit, statt als eigene Ganztags-Schicht erkannt
          // zu werden (Feedback: "Wenn jemand an einem Tag in einer Früh und
          // spät Schicht eingeplant ist, soll das System das erkennen").
          const own = dayShifts.filter((s) => s.employee_id === employee.id);
          const hasFrueh = own.some((s) => s.shift_type === "frueh");
          const hasSpaet = own.some((s) => s.shift_type === "spaet");
          const otherCount = dayShifts.length - own.length;
          const hasBake = ownBakeDates.has(dateStr);
          // Ein Sondertag kann auch an einem sonst geschlossenen Wochentag Schichten haben.
          const closed = !serviceDays.includes(isoDayOfWeek(d)) && dayShifts.length === 0;
          const kind = hasFrueh && hasSpaet ? "beide" : hasFrueh ? "frueh" : hasSpaet ? "spaet" : hasBake ? "bake" : "";
          const what = { beide: "Beide", frueh: "Früh", spaet: "Spät", bake: "Backen", "": "" }[kind];
          const classes = [
            "cal-day",
            kind || (closed ? "closed" : ""),
            d.getMonth() !== monthStart.getMonth() ? "outside" : "",
            dateStr === todayStr ? "today" : "",
            dateStr === selectedDate ? "selected" : ""
          ];
          return (
            <button
              key={dateStr}
              className={classes.filter(Boolean).join(" ")}
              onClick={() => setSelectedDate(dateStr)}
              aria-pressed={dateStr === selectedDate}
              aria-label={[
                fmtDayLong(d),
                what === "Beide" ? "Früh und Spät" : what,
                hasBake && kind !== "bake" ? "Backen" : "",
                otherCount > 0 ? `${otherCount} weitere eingeteilt` : ""
              ]
                .filter(Boolean)
                .join(", ")}
            >
              <span className="num">{d.getDate()}</span>
              {otherCount > 0 && <span className="count">+{otherCount}</span>}
              {what && <span className="what">{what}</span>}
              {hasBake && kind !== "bake" && <span className="bake-mark" />}
            </button>
          );
        })}
      </div>
      <p className="hint" style={{ marginTop: 8 }}>
        +3 heißt: drei weitere Schichten an diesem Tag
        {employee.bake_team_id && ". Ein gelbes Feld steht für einen Backtermin"}
      </p>

      {selectedDate && (
        <section className="section">
          <h2>{fmtDayLong(selectedDate)}</h2>
          {selectedShifts.length === 0 && (
            <p className="empty">{selectedDateClosed ? "Das Café ist geschlossen" : "Keine Schichten an diesem Tag"}</p>
          )}
          <div className="list">
            {selectedShifts.map((s) => {
              const mine = s.employee_id === employee.id;
              const open = s.employee_id === null;
              return (
                <div key={s.id}>
                  <div className="row" style={mine ? { borderBottomColor: "transparent" } : undefined}>
                    <span className="grow">
                      <span className={open ? "strong alert" : mine ? "strong" : ""}>
                        {mine ? "Du" : open ? "Noch offen" : s.employees?.name ?? "–"}
                      </span>
                      <span className="sub">
                        {shiftLabel(s.shift_type, s.role_tag)}
                        {open && `, ${fmtRange(s.start_time, s.end_time)}`}
                      </span>
                    </span>
                    {!open && <span className="end">{fmtRange(s.start_time, s.end_time)}</span>}
                    {open &&
                      (myPendingClaims.has(s.id) ? (
                        <span className="end small">
                          Gemeldet, wartet
                          <br />
                          auf Bestätigung
                        </span>
                      ) : (
                        <button className="btn quiet" disabled={claimSubmitting === s.id} onClick={() => claimShift(s)}>
                          {claimSubmitting === s.id ? "Melde…" : "Übernehmen"}
                        </button>
                      ))}
                  </div>
                  {mine && (
                    <div className="row-detail" style={{ paddingTop: 0 }}>
                      {swapRequestedShifts.has(s.id) ? (
                        <span className="small soft">Tauschanfrage gestellt, wartet auf Antwort</span>
                      ) : swapPickerFor === s.id ? (
                        <SwapPicker
                          loading={swapColleaguesLoading}
                          colleagues={availableSwapColleagues}
                          target={swapTarget}
                          onTarget={setSwapTarget}
                          onOffer={() => offerSwap(s.id)}
                          onCancel={() => setSwapPickerFor(null)}
                        />
                      ) : (
                        <button className="btn quiet" onClick={() => openSwapPicker(s.id, s.date, s.start_time, s.end_time)}>
                          Tauschen
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      <section className="section">
        <h2>
          Abrechnungszeitraum {formatDayMonth(period.start)}–{formatDayMonth(period.end)}
        </h2>
        <p className="soft" style={{ margin: "4px 0 0" }}>
          {ownShiftCount} {ownShiftCount === 1 ? "Schicht" : "Schichten"}, laut Dienstplan {fmtHours(projectedHours)} Stunden
        </p>
      </section>

      <section className="section">
        <a className="btn text flush" href={icsFeedUrl(employee.id)}>
          <IconCalendar />
          Meinen Kalender abonnieren
        </a>
      </section>
    </div>
  );
}
