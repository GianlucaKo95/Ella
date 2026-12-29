import { useEffect, useMemo, useState } from "react";
import { fetchAppSettings, supabase, type Employee } from "../lib/supabase";
import {
  addMonths,
  billingPeriod,
  formatDayMonth,
  hoursBetween,
  toDateStr
} from "../lib/dates";
import { fmtDayShort, fmtHours, fmtRange, typeLabel } from "../lib/format";
import { IconChevronDown } from "../components/icons";
import { PeriodNav, TimeSelect } from "../components/ui";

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

// Netto-Arbeitszeit einer Stundenzettel-Zeile (Ende minus Anfang minus Pause).
function entryHours(e: Pick<TimesheetEntry, "actual_start" | "actual_end" | "break_minutes">): number {
  return hoursBetween(e.actual_start, e.actual_end) - e.break_minutes / 60;
}

export function Stunden({ employee }: { employee: Employee }) {
  const todayStr = toDateStr(new Date());
  const [billingStartDay, setBillingStartDay] = useState(1);
  const [refDate, setRefDate] = useState(new Date());
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [entries, setEntries] = useState<Record<string, TimesheetEntry>>({});
  const [openForShift, setOpenForShift] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ start: string; end: string; breakMinutes: string; note: string }>({
    start: "",
    end: "",
    breakMinutes: "0",
    note: ""
  });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetchAppSettings().then((s) => setBillingStartDay(s.billing_period_start_day));
  }, []);

  const period = useMemo(() => billingPeriod(refDate, billingStartDay), [refDate, billingStartDay]);

  async function load() {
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
      start: existing?.actual_start ?? shift.start_time,
      end: existing?.actual_end ?? shift.end_time,
      breakMinutes: String(existing?.break_minutes ?? 0),
      note: existing?.note ?? ""
    });
    setOpenForShift(shift.id);
  }

  async function saveEntry(shift: Shift) {
    setSaving(true);
    const payload = {
      shift_id: shift.id,
      employee_id: employee.id,
      actual_start: draft.start,
      actual_end: draft.end,
      break_minutes: Number(draft.breakMinutes) || 0,
      note: draft.note.trim() || null,
      updated_at: new Date().toISOString()
    };
    const { error } = await supabase.from("timesheet_entries").upsert(payload, { onConflict: "shift_id" });
    setSaving(false);
    if (!error) {
      setOpenForShift(null);
      load();
    } else {
      alert("Speichern fehlgeschlagen: " + error.message);
    }
  }

  const totalConfirmed = useMemo(
    () => Object.values(entries).reduce((sum, e) => sum + entryHours(e), 0),
    [entries]
  );
  const confirmedCount = Object.keys(entries).length;
  const openCount = shifts.length - confirmedCount;

  return (
    <div>
      <div className="page-head">
        <PeriodNav
          title={`${formatDayMonth(period.start)}–${formatDayMonth(period.end)}`}
          onPrev={() => setRefDate((d) => addMonths(d, -1))}
          onNext={() => setRefDate((d) => addMonths(d, 1))}
          onToday={() => setRefDate(new Date())}
          todayLabel="Aktuell"
        />
        <p>
          {fmtHours(totalConfirmed)} Stunden bestätigt
          {openCount > 0 && `, ${openCount} ${openCount === 1 ? "Schicht" : "Schichten"} noch offen`}
        </p>
      </div>
      <p className="hint">
        Bestätige nach jeder Schicht, wie lange du wirklich gearbeitet hast. Ohne Eintrag zählt für die Lohnabrechnung
        vorerst die geplante Zeit.
      </p>

      {shifts.length === 0 && <p className="empty">Keine vergangenen Schichten in diesem Zeitraum</p>}

      {shifts.length > 0 && (
        <div className="fold list">
          {shifts.map((s) => {
            const entry = entries[s.id];
            const editing = openForShift === s.id;
            return (
              <div key={s.id}>
                <button className="row" aria-expanded={editing} onClick={() => (editing ? setOpenForShift(null) : startEditing(s))}>
                  <span className="grow">
                    {fmtDayShort(s.date)} {typeLabel(s.shift_type)}
                    <span className="sub">
                      {entry
                        ? `${fmtRange(entry.actual_start, entry.actual_end)}${entry.break_minutes > 0 ? `, ${entry.break_minutes} Min. Pause` : ""}`
                        : `geplant ${fmtRange(s.start_time, s.end_time)}`}
                    </span>
                    {entry?.note && <span className="sub">{entry.note}</span>}
                  </span>
                  {entry ? (
                    <span className="end">{fmtHours(entryHours(entry))} Std.</span>
                  ) : (
                    <span className="end strong alert">Bestätigen</span>
                  )}
                  <IconChevronDown />
                </button>
                {editing && (
                  <div className="row-detail">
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
                      <span className="label">Notiz (optional)</span>
                      <input
                        type="text"
                        value={draft.note}
                        onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
                        placeholder="z. B. Kasse abgerechnet"
                      />
                    </label>
                    <div className="actions">
                      <button className="btn" onClick={() => saveEntry(s)} disabled={saving}>
                        {saving ? "Speichert…" : "Speichern"}
                      </button>
                      <button className="btn text" onClick={() => setOpenForShift(null)}>
                        Abbrechen
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
