import { useEffect, useMemo, useRef, useState } from "react";
import { supabase, type Employee } from "../lib/supabase";
import { fail } from "../lib/errors";
import { ask } from "../lib/dialog";
import { billingPeriod, toDateStr } from "../lib/dates";
import { fmtDayShort, fmtHours, fmtRange } from "../lib/format";
import { dayLabel, fetchBakeDays, groupShifts, mergeEntries, netHours, plannedEnd, plannedStart, splitEntry } from "../lib/workDays";
import { IconChevronDown } from "../components/icons";
import { TimesheetForm, type TimesheetValues } from "../components/TimesheetForm";
import { HoursHistory } from "../components/HoursHistory";
import { useBillingPeriod } from "../lib/useBillingPeriod";
import { BillingPeriodNav, Sheet } from "../components/ui";

type Shift = {
  id: string;
  date: string;
  shift_type: "frueh" | "spaet";
  start_time: string;
  end_time: string;
};

type TimesheetEntry = {
  id: string;
  shift_id: string;
  actual_start: string;
  actual_end: string;
  break_minutes: number;
  note: string | null;
  // Fehlt, solange Migration 0041 nicht eingespielt ist.
  edited_by?: string | null;
};

// Selbst eingetragene Zeit ohne geplante Schicht, mit eigenem Datum.
// `is_baking`: Backzeit zu einem Backtag der eigenen Truppe (Migration 0045).
type OwnEntry = Omit<TimesheetEntry, "shift_id"> & { date: string; is_baking?: boolean };

// Was gerade bearbeitet wird: Schicht-ID, Eintrags-ID oder "new".
const NEW = "new";

function entrySummary(e: Pick<TimesheetEntry, "actual_start" | "actual_end" | "break_minutes">): string {
  return `${fmtRange(e.actual_start, e.actual_end)}${e.break_minutes > 0 ? `, ${e.break_minutes} Min. Pause` : ""}`;
}

export function Stunden({ employee }: { employee: Employee }) {
  const todayStr = toDateStr(new Date());
  const billing = useBillingPeriod();
  const { period } = billing;
  // Vergangene Zeiträume sind abgerechnet und nur noch lesbar (Migration 0040
  // erzwingt dasselbe in der Datenbank).
  const locked = !!period && toDateStr(period.end) < todayStr;
  const isCurrent = !!period && !locked && toDateStr(period.start) <= todayStr;
  const currentStart = billing.startDay === null ? todayStr : toDateStr(billingPeriod(new Date(), billing.startDay).start);
  const latestLoad = useRef(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [entries, setEntries] = useState<Record<string, TimesheetEntry>>({});
  const [ownEntries, setOwnEntries] = useState<OwnEntry[]>([]);
  const [bakeDates, setBakeDates] = useState<string[]>([]);
  const [bakeFailed, setBakeFailed] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  async function load() {
    if (!period) return;
    // Beim schnellen Blättern zählt nur die zuletzt gestartete Abfrage.
    const run = ++latestLoad.current;
    // Eigene Abfrage, damit das Bestätigen der Schichten auch dann läuft, wenn
    // Migration 0039 (Spalte `date`) noch nicht eingespielt ist.
    supabase
      .from("timesheet_entries")
      .select("*")
      .eq("employee_id", employee.id)
      .is("shift_id", null)
      .gte("date", toDateStr(period.start))
      .lte("date", toDateStr(period.end))
      .then(({ data }) => {
        if (run === latestLoad.current) setOwnEntries((data as OwnEntry[]) || []);
      });

    const periodEnd = toDateStr(period.end);
    fetchBakeDays(toDateStr(period.start), periodEnd < todayStr ? periodEnd : todayStr, employee.bake_team_id, employee.id).then(({ days, error }) => {
      if (run !== latestLoad.current) return;
      setBakeDates(days.map((d) => d.date));
      setBakeFailed(!!error);
    });

    const { data: shiftData, error: shiftError } = await supabase
      .from("shifts")
      .select("id,date,shift_type,start_time,end_time")
      .eq("status", "published")
      .eq("employee_id", employee.id)
      .lte("date", todayStr)
      .gte("date", toDateStr(period.start))
      .lte("date", toDateStr(period.end))
      .order("date")
      .order("start_time");
    if (run !== latestLoad.current) return;
    const list = (shiftData as Shift[]) || [];
    setShifts(list);

    if (list.length === 0) {
      setLoadFailed(!!shiftError);
      setEntries({});
      return;
    }
    const { data: entryData, error } = await supabase
      .from("timesheet_entries")
      .select("*")
      .eq("employee_id", employee.id)
      .in(
        "shift_id",
        list.map((s) => s.id)
      );
    if (run !== latestLoad.current) return;
    setLoadFailed(!!error);
    const map: Record<string, TimesheetEntry> = {};
    for (const e of (entryData as TimesheetEntry[]) || []) map[e.shift_id] = e;
    setEntries(map);
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period, employee.id, employee.bake_team_id]);

  function finish(error: { message: string } | null) {
    if (error) {
      fail("Speichern fehlgeschlagen", error);
      return;
    }
    setEditingId(null);
    load();
  }

  async function saveEntry(group: Shift[], values: TimesheetValues) {
    const { error } = await supabase
      .from("timesheet_entries")
      .upsert(
        splitEntry(group, { ...values, employee_id: employee.id, updated_at: new Date().toISOString() }),
        { onConflict: "shift_id" }
      );
    finish(error);
  }

  async function saveOwnEntry(id: string | null, values: TimesheetValues, date: string) {
    const row = { ...values, employee_id: employee.id, date, updated_at: new Date().toISOString() };
    const { error } = id
      ? await supabase.from("timesheet_entries").update(row).eq("id", id)
      : await supabase.from("timesheet_entries").insert(row);
    finish(error);
  }

  async function saveBaking(date: string, entry: OwnEntry | null, values: TimesheetValues) {
    const row = { ...values, employee_id: employee.id, date, is_baking: true, updated_at: new Date().toISOString() };
    const { error } = entry
      ? await supabase.from("timesheet_entries").update(row).eq("id", entry.id)
      : await supabase.from("timesheet_entries").insert(row);
    finish(error);
  }

  async function deleteOwnEntry(entry: OwnEntry) {
    const text = `${fmtDayShort(entry.date)}, ${entrySummary(entry)}`;
    if (!(await ask({ title: "Eintrag löschen?", text, confirm: "Löschen", danger: true }))) return;
    const { error } = await supabase.from("timesheet_entries").delete().eq("id", entry.id);
    finish(error);
  }

  // Geplante Tage (Früh und Spät zusammen ein Eintrag) und eigene Zeiten in einer Liste nach Datum.
  const items = useMemo(() => {
    const planned = groupShifts(shifts).map((group) => {
      const saved = group.map((s) => entries[s.id]).filter(Boolean);
      const entry = mergeEntries(saved);
      const byAdmin = saved.some((e) => e.edited_by && e.edited_by !== employee.id);
      return {
        key: group[0].id,
        date: group[0].date,
        time: group[0].start_time,
        label: dayLabel(group),
        group,
        baking: false,
        own: null,
        entry,
        byAdmin,
        complete: saved.length === group.length
      };
    });
    const fromOwn = (own: OwnEntry) => ({
      key: own.is_baking ? `bake-${own.date}` : own.id,
      date: own.date,
      time: own.actual_start,
      label: own.is_baking ? "Backen" : "Zusätzlich",
      group: null,
      baking: !!own.is_baking,
      own,
      entry: own,
      byAdmin: !!own.edited_by && own.edited_by !== employee.id,
      complete: true
    });
    const baked = new Set(ownEntries.filter((e) => e.is_baking).map((e) => e.date));
    const openBakes = bakeDates
      .filter((date) => !baked.has(date))
      .map((date) => ({
        key: `bake-${date}`,
        date,
        time: "",
        label: "Backen",
        group: null,
        baking: true,
        own: null,
        entry: null,
        byAdmin: false,
        complete: false
      }));
    return [...planned, ...ownEntries.map(fromOwn), ...openBakes].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  }, [shifts, entries, ownEntries, bakeDates, employee.id]);
  // Backtermine haben keine geplante Uhrzeit: die zuletzt eingetragene vorschlagen.
  const lastBaking = ownEntries.filter((e) => e.is_baking).sort((a, b) => b.date.localeCompare(a.date))[0];
  const totalHours = items.reduce((sum, i) => sum + (i.entry ? netHours(i.entry) : 0), 0);
  const openCount = items.filter((i) => !i.complete).length;

  function ownForm(entry: OwnEntry | null) {
    return (
      <TimesheetForm
        initial={entry ?? { actual_start: "09:00", actual_end: "12:00", break_minutes: 0, note: null }}
        initialDate={entry?.date ?? todayStr}
        dateRange={{ min: currentStart, max: todayStr }}
        markedDates={new Set([...shifts.map((s) => s.date), ...bakeDates])}
        shiftsOn={(date) => [
          ...groupShifts(shifts.filter((s) => s.date === date)).map((g) => `${dayLabel(g)} ${fmtRange(plannedStart(g), plannedEnd(g))}`),
          ...(bakeDates.includes(date) ? ["Backen"] : [])
        ]}
        notePlaceholder="z. B. eingesprungen, Einkauf"
        onSave={(values, date) => saveOwnEntry(entry?.id ?? null, values, date)}
        onCancel={() => setEditingId(null)}
        onDelete={entry ? () => deleteOwnEntry(entry) : undefined}
      />
    );
  }

  return (
    <div>
      <div className="page-head">
        <BillingPeriodNav billing={billing} />
        {period && (
          <p>
            {fmtHours(totalHours)} Stunden eingetragen
            {openCount > 0 && `, ${openCount} ${locked ? "nicht bestätigt" : "noch offen"}`}
          </p>
        )}
      </div>
      <p className="hint">
        {locked
          ? "Dieser Zeitraum ist abgeschlossen und lässt sich nicht mehr ändern. Nicht Bestätigtes zählt mit 0 Stunden."
          : `Bestätige nach jeder Schicht${employee.bake_team_id ? " und jedem Backtermin" : ""}, wie lange du wirklich gearbeitet hast, spätestens am letzten Tag des Zeitraums. Ohne Eintrag zählen 0 Stunden.`}
      </p>
      <div className="actions" style={{ marginBottom: 20 }}>
        {isCurrent && (
          <button className="btn quiet" onClick={() => setEditingId(NEW)}>
            Zeit eintragen
          </button>
        )}
        {billing.hasHistory && (
          <button className={isCurrent ? "btn text" : "btn quiet"} onClick={() => setHistoryOpen(true)} disabled={!period}>
            Frühere Stunden
          </button>
        )}
      </div>

      {(loadFailed || bakeFailed) && (
        <p className="alert" role="alert">
          Die Stunden konnten nicht vollständig geladen werden. Bitte lade die Seite neu.
        </p>
      )}
      {period && !loadFailed && items.length === 0 && <p className="empty">Noch nichts zu bestätigen in diesem Zeitraum</p>}

      {items.length > 0 && (
        <div className="fold list">
          {items.map(({ key, date, label, group, baking, own, entry, byAdmin, complete }) => {
            const editing = editingId === key;
            const content = (
              <>
                <span className="grow">
                  {fmtDayShort(date)} {label}
                  <span className="sub">
                    {entry ? entrySummary(entry) : group ? `geplant ${fmtRange(plannedStart(group), plannedEnd(group))}` : "laut Backplan"}
                  </span>
                  {entry?.note && <span className="sub">{entry.note}</span>}
                  {byAdmin && <span className="sub">vom Admin bearbeitet</span>}
                </span>
                {complete ? (
                  <span className="end">{fmtHours(netHours(entry!))} Std.</span>
                ) : locked ? (
                  <span className="end">
                    {fmtHours(entry ? netHours(entry) : 0)} Std.
                    <span className="sub">{entry ? "nur teilweise bestätigt" : "nicht bestätigt"}</span>
                  </span>
                ) : (
                  <span className="end strong alert">Bestätigen</span>
                )}
              </>
            );
            if (locked) {
              return (
                <div className="row" key={key}>
                  {content}
                </div>
              );
            }
            return (
              <div key={key}>
                <button
                  className="row"
                  aria-expanded={editing}
                  onClick={() => setEditingId(editing ? null : key)}
                >
                  {content}
                  <IconChevronDown />
                </button>
                {editing && (
                  <div className="row-detail">
                    {group ? (
                      <TimesheetForm
                        initial={{
                          actual_start: entry?.actual_start ?? plannedStart(group),
                          actual_end: complete ? entry!.actual_end : plannedEnd(group),
                          break_minutes: entry?.break_minutes ?? 0,
                          note: entry?.note ?? null
                        }}
                        notePlaceholder="z. B. Kasse abgerechnet"
                        onSave={(values) => saveEntry(group, values)}
                        onCancel={() => setEditingId(null)}
                      />
                    ) : baking ? (
                      <TimesheetForm
                        initial={{
                          actual_start: (own ?? lastBaking)?.actual_start ?? "09:00",
                          actual_end: (own ?? lastBaking)?.actual_end ?? "12:00",
                          break_minutes: own?.break_minutes ?? 0,
                          note: own?.note ?? null
                        }}
                        notePlaceholder="z. B. Teig vorbereitet"
                        onSave={(values) => saveBaking(date, own, values)}
                        onCancel={() => setEditingId(null)}
                        onDelete={own ? () => deleteOwnEntry(own) : undefined}
                      />
                    ) : (
                      ownForm(own)
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {historyOpen && billing.startDay !== null && (
        <HoursHistory
          employeeId={employee.id}
          bakeTeamId={employee.bake_team_id}
          startDay={billing.startDay}
          firstDay={billing.firstDay}
          onSelect={(start) => {
            billing.goTo(start);
            setEditingId(null);
            setHistoryOpen(false);
            window.scrollTo(0, 0);
          }}
          onClose={() => setHistoryOpen(false)}
        />
      )}

      {editingId === NEW && (
        <Sheet
          title="Zusätzliche Zeit eintragen"
          subtitle="Für Arbeit, die nicht im Dienstplan stand"
          onClose={() => setEditingId(null)}
        >
          {ownForm(null)}
        </Sheet>
      )}
    </div>
  );
}
