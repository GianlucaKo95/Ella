import { useEffect, useMemo, useRef, useState } from "react";
import { supabase, type Employee } from "../lib/supabase";
import {
  billingPeriod,
  hoursBetween,
  toDateStr
} from "../lib/dates";
import { fmtDayShort, fmtHours, fmtRange, joinNames, typeLabel } from "../lib/format";
import { IconChevronDown } from "../components/icons";
import { DatePicker } from "../components/DatePicker";
import { HoursHistory } from "../components/HoursHistory";
import { useBillingPeriod } from "../lib/useBillingPeriod";
import { BillingPeriodNav, Sheet, TimeSelect } from "../components/ui";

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
};

// Selbst eingetragene Zeit ohne geplante Schicht, mit eigenem Datum.
type OwnEntry = Omit<TimesheetEntry, "shift_id"> & { date: string };

type Draft = { date: string; start: string; end: string; breakMinutes: string; note: string };

// Was gerade bearbeitet wird: Schicht-ID, Eintrags-ID oder "new".
const NEW = "new";

// Netto-Arbeitszeit einer Stundenzettel-Zeile (Ende minus Anfang minus Pause).
function entryHours(e: Pick<TimesheetEntry, "actual_start" | "actual_end" | "break_minutes">): number {
  return hoursBetween(e.actual_start, e.actual_end) - e.break_minutes / 60;
}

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
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>({
    date: todayStr,
    start: "",
    end: "",
    breakMinutes: "0",
    note: ""
  });
  const [saving, setSaving] = useState(false);

  async function load() {
    if (!period) return;
    // Beim schnellen Blättern zählt nur die zuletzt gestartete Abfrage.
    const run = ++latestLoad.current;
    // Eigene Abfrage, damit das Bestätigen der Schichten auch dann läuft, wenn
    // Migration 0039 (Spalte `date`) noch nicht eingespielt ist.
    supabase
      .from("timesheet_entries")
      .select("id,date,actual_start,actual_end,break_minutes,note")
      .eq("employee_id", employee.id)
      .is("shift_id", null)
      .gte("date", toDateStr(period.start))
      .lte("date", toDateStr(period.end))
      .then(({ data }) => {
        if (run === latestLoad.current) setOwnEntries((data as OwnEntry[]) || []);
      });

    const { data: shiftData } = await supabase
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
      setEntries({});
      return;
    }
    const { data: entryData } = await supabase
      .from("timesheet_entries")
      .select("id,shift_id,actual_start,actual_end,break_minutes,note")
      .eq("employee_id", employee.id)
      .in(
        "shift_id",
        list.map((s) => s.id)
      );
    if (run !== latestLoad.current) return;
    const map: Record<string, TimesheetEntry> = {};
    for (const e of (entryData as TimesheetEntry[]) || []) map[e.shift_id] = e;
    setEntries(map);
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period, employee.id]);

  function startEditing(shift: Shift) {
    const existing = entries[shift.id];
    setDraft({
      date: shift.date,
      start: existing?.actual_start ?? shift.start_time,
      end: existing?.actual_end ?? shift.end_time,
      breakMinutes: String(existing?.break_minutes ?? 0),
      note: existing?.note ?? ""
    });
    setEditingId(shift.id);
  }

  function startEditingOwn(entry: OwnEntry | null) {
    setDraft({
      date: entry?.date ?? todayStr,
      start: entry?.actual_start ?? "09:00",
      end: entry?.actual_end ?? "12:00",
      breakMinutes: String(entry?.break_minutes ?? 0),
      note: entry?.note ?? ""
    });
    setEditingId(entry?.id ?? NEW);
  }

  function draftValues() {
    return {
      employee_id: employee.id,
      actual_start: draft.start,
      actual_end: draft.end,
      break_minutes: Number(draft.breakMinutes) || 0,
      note: draft.note.trim() || null,
      updated_at: new Date().toISOString()
    };
  }

  function finishSaving(error: { message: string } | null) {
    setSaving(false);
    if (error) {
      alert("Speichern fehlgeschlagen: " + error.message);
      return;
    }
    setEditingId(null);
    load();
  }

  async function saveEntry(shift: Shift) {
    setSaving(true);
    const { error } = await supabase
      .from("timesheet_entries")
      .upsert({ ...draftValues(), shift_id: shift.id }, { onConflict: "shift_id" });
    finishSaving(error);
  }

  async function saveOwnEntry() {
    setSaving(true);
    const values = { ...draftValues(), date: draft.date };
    const { error } =
      editingId === NEW
        ? await supabase.from("timesheet_entries").insert(values)
        : await supabase.from("timesheet_entries").update(values).eq("id", editingId!);
    finishSaving(error);
  }

  async function deleteOwnEntry(entry: OwnEntry) {
    if (!confirm(`Eintrag am ${fmtDayShort(entry.date)} löschen?`)) return;
    const { error } = await supabase.from("timesheet_entries").delete().eq("id", entry.id);
    if (error) {
      alert("Löschen fehlgeschlagen: " + error.message);
      return;
    }
    setEditingId(null);
    load();
  }

  const totalHours = useMemo(
    () => [...Object.values(entries), ...ownEntries].reduce((sum, e) => sum + entryHours(e), 0),
    [entries, ownEntries]
  );
  const openCount = shifts.length - Object.keys(entries).length;

  // Geplante Schichten und eigene Zeiten in einer Liste nach Datum.
  const items = [
    ...shifts.map((shift) => ({ key: shift.id, sort: shift.date + shift.start_time, shift, own: null })),
    ...ownEntries.map((own) => ({ key: own.id, sort: own.date + own.actual_start, shift: null, own }))
  ].sort((a, b) => a.sort.localeCompare(b.sort));

  function entryForm(own: boolean, onSave: () => void, onDelete?: () => void) {
    const problem =
      draft.end.slice(0, 5) <= draft.start.slice(0, 5)
        ? "Das Ende muss nach dem Anfang liegen"
        : entryHours({ actual_start: draft.start, actual_end: draft.end, break_minutes: Number(draft.breakMinutes) || 0 }) <= 0
          ? "Die Pause ist länger als die Arbeitszeit"
          : null;
    // Schützt vor doppelt gezählten Stunden, verbietet aber nichts.
    const sameDay = own ? shifts.filter((s) => s.date === draft.date) : [];
    return (
      <>
        {own && (
          <DatePicker
            label="Datum"
            value={draft.date}
            min={currentStart}
            max={todayStr}
            marked={new Set(shifts.map((s) => s.date))}
            onChange={(date) => setDraft((d) => ({ ...d, date }))}
          />
        )}
        {sameDay.length > 0 && (
          <p className="hint">
            An dem Tag hast du schon eine Schicht:{" "}
            {joinNames(sameDay.map((s) => `${typeLabel(s.shift_type)} ${fmtRange(s.start_time, s.end_time)}`))}. Trag hier
            nur zusätzliche Zeit ein. Hat die Schicht länger gedauert, ändere sie in der Liste.
          </p>
        )}
        <div className="time-range">
          <TimeSelect label="Von" value={draft.start} onChange={(v) => setDraft((d) => ({ ...d, start: v }))} />
          <TimeSelect label="Bis" value={draft.end} onChange={(v) => setDraft((d) => ({ ...d, end: v }))} />
        </div>
        <label className="field">
          <span className="label">Pause in Minuten</span>
          <input
            className="w-num"
            type="number"
            inputMode="numeric"
            min={0}
            step={5}
            value={draft.breakMinutes}
            onChange={(e) => setDraft((d) => ({ ...d, breakMinutes: e.target.value }))}
          />
        </label>
        <label className="field">
          <span className="label">{own ? "Wofür? (optional)" : "Notiz (optional)"}</span>
          <input
            type="text"
            value={draft.note}
            onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
            placeholder={own ? "z. B. eingesprungen, Einkauf" : "z. B. Kasse abgerechnet"}
          />
        </label>
        {problem && (
          <p className="hint warn" role="alert">
            {problem}
          </p>
        )}
        <div className="actions">
          <button className="btn" onClick={onSave} disabled={saving || !!problem}>
            {saving ? "Speichert…" : "Speichern"}
          </button>
          <button className="btn text" onClick={() => setEditingId(null)}>
            Abbrechen
          </button>
          {onDelete && (
            <button className="btn text danger" onClick={onDelete}>
              Löschen
            </button>
          )}
        </div>
      </>
    );
  }

  return (
    <div>
      <div className="page-head">
        <BillingPeriodNav billing={billing} />
        {period && (
          <p>
            {fmtHours(totalHours)} Stunden eingetragen
            {openCount > 0 && `, ${openCount} ${openCount === 1 ? "Schicht" : "Schichten"} ${locked ? "nicht bestätigt" : "noch offen"}`}
          </p>
        )}
      </div>
      <p className="hint">
        {locked
          ? "Dieser Zeitraum ist abgeschlossen und lässt sich nicht mehr ändern. Nicht bestätigte Schichten zählen mit 0 Stunden."
          : "Bestätige nach jeder Schicht, wie lange du wirklich gearbeitet hast, spätestens am letzten Tag des Zeitraums. Ohne Eintrag zählt die Schicht mit 0 Stunden."}
      </p>
      <div className="actions" style={{ marginBottom: 20 }}>
        {isCurrent && (
          <button className="btn quiet" onClick={() => startEditingOwn(null)}>
            Zeit eintragen
          </button>
        )}
        <button className={isCurrent ? "btn text" : "btn quiet"} onClick={() => setHistoryOpen(true)} disabled={!period}>
          Frühere Stunden
        </button>
      </div>

      {period && items.length === 0 && <p className="empty">Keine vergangenen Schichten in diesem Zeitraum</p>}

      {items.length > 0 && (
        <div className="fold list">
          {items.map(({ key, shift, own }) => {
            const entry = shift ? entries[shift.id] : own;
            const editing = editingId === key;
            const content = (
              <>
                <span className="grow">
                  {shift ? `${fmtDayShort(shift.date)} ${typeLabel(shift.shift_type)}` : `${fmtDayShort(own!.date)} Zusätzlich`}
                  <span className="sub">
                    {entry ? entrySummary(entry) : `geplant ${fmtRange(shift!.start_time, shift!.end_time)}`}
                  </span>
                  {entry?.note && <span className="sub">{entry.note}</span>}
                </span>
                {entry ? (
                  <span className="end">{fmtHours(entryHours(entry))} Std.</span>
                ) : locked ? (
                  <span className="end">
                    0 Std.
                    <span className="sub">nicht bestätigt</span>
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
                  onClick={() => (editing ? setEditingId(null) : shift ? startEditing(shift) : startEditingOwn(own))}
                >
                  {content}
                  <IconChevronDown />
                </button>
                {editing && (
                  <div className="row-detail">
                    {shift ? entryForm(false, () => saveEntry(shift)) : entryForm(true, saveOwnEntry, () => deleteOwnEntry(own!))}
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
          startDay={billing.startDay}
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
          {entryForm(true, saveOwnEntry)}
        </Sheet>
      )}
    </div>
  );
}
