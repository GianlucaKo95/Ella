import { useEffect, useMemo, useState } from "react";
import { fetchAppSettings, supabase, type Employee } from "../lib/supabase";
import {
  addMonths,
  billingPeriod,
  formatDayMonth,
  hoursBetween,
  timeParts,
  toDateStr
} from "../lib/dates";

// Stunde/Minute getrennt als <select> statt <input type="time"> — gleiches
// Muster wie in AdminPlanning.tsx (s. dort: 24h-Darstellung unabhängig von
// Geräte-/Browser-Locale).
const HOUR_OPTIONS = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, "0"));
const MINUTE_OPTIONS = ["00", "05", "10", "15", "20", "25", "30", "35", "40", "45", "50", "55"];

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

function shiftLabel(date: string, shiftType: "frueh" | "spaet") {
  const d = new Date(date).toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit" });
  return `${d} · ${shiftType === "frueh" ? "Früh" : "Spät"}`;
}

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
      <h2>Stunden</h2>
      <p style={{ fontSize: "0.85rem", color: "#666" }}>
        Trage für deine vergangenen Schichten die tatsächlich gearbeitete Zeit ein (inkl. Pause) — der Admin nutzt
        das für die Lohnabrechnung. Ohne Eintrag gilt vorerst die geplante Schichtzeit.
      </p>

      <div className="stat-row">
        <div className="stat">
          <span className="n">{totalConfirmed % 1 === 0 ? totalConfirmed : totalConfirmed.toFixed(2)}</span>
          <span className="l">Std. erfasst</span>
        </div>
        <div className="stat">
          <span className="n">{openCount}</span>
          <span className="l">Noch offen</span>
        </div>
      </div>

      <div className="card">
        <div className="cal-header">
          <button className="ghost" onClick={() => setRefDate((d) => addMonths(d, -1))}>
            ‹
          </button>
          <h3>
            {formatDayMonth(period.start)}–{formatDayMonth(period.end)}
          </h3>
          <div className="nav-btns">
            <button className="ghost" onClick={() => setRefDate(new Date())}>
              Aktuell
            </button>
            <button className="ghost" onClick={() => setRefDate((d) => addMonths(d, 1))}>
              ›
            </button>
          </div>
        </div>

        {shifts.length === 0 && (
          <p style={{ color: "var(--ink-soft)" }}>Keine vergangenen Schichten in diesem Zeitraum.</p>
        )}

        <table className="stack">
          <thead>
            <tr>
              <th>Schicht</th>
              <th>Geplant</th>
              <th>Erfasst</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shifts.map((s) => {
              const entry = entries[s.id];
              const editing = openForShift === s.id;
              return (
                <tr key={s.id}>
                  <td data-label="Schicht">{shiftLabel(s.date, s.shift_type)}</td>
                  <td data-label="Geplant">
                    {timeParts(s.start_time)[0]}:{timeParts(s.start_time)[1]}–{timeParts(s.end_time)[0]}:
                    {timeParts(s.end_time)[1]}
                  </td>
                  <td data-label="Erfasst">
                    {entry ? (
                      <>
                        {timeParts(entry.actual_start)[0]}:{timeParts(entry.actual_start)[1]}–
                        {timeParts(entry.actual_end)[0]}:{timeParts(entry.actual_end)[1]}
                        {entry.break_minutes > 0 && ` (−${entry.break_minutes} Min. Pause)`}
                        {" · "}
                        {entryHours(entry).toFixed(2)} Std.
                      </>
                    ) : (
                      <span style={{ color: "var(--ink-soft)" }}>noch nicht erfasst</span>
                    )}
                  </td>
                  <td data-label="">
                    <button className="ghost" style={{ padding: "0.3rem 0.55rem" }} onClick={() => startEditing(s)}>
                      {entry ? "Bearbeiten" : "Erfassen"}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {openForShift && (
          <div className="card-attention" style={{ marginTop: "0.8rem" }}>
            <p style={{ fontWeight: 700, marginBottom: "0.5rem" }}>
              {(() => {
                const s = shifts.find((x) => x.id === openForShift);
                return s ? shiftLabel(s.date, s.shift_type) : "";
              })()}
            </p>
            <div className="row-actions" style={{ flexWrap: "wrap", marginBottom: "0.5rem" }}>
              <select value={draft.start.slice(0, 2)} onChange={(e) => setDraft((d) => ({ ...d, start: `${e.target.value}:${d.start.slice(3, 5)}` }))}>
                {HOUR_OPTIONS.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
              <span>:</span>
              <select value={draft.start.slice(3, 5)} onChange={(e) => setDraft((d) => ({ ...d, start: `${d.start.slice(0, 2)}:${e.target.value}` }))}>
                {MINUTE_OPTIONS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
              <span>–</span>
              <select value={draft.end.slice(0, 2)} onChange={(e) => setDraft((d) => ({ ...d, end: `${e.target.value}:${d.end.slice(3, 5)}` }))}>
                {HOUR_OPTIONS.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
              <span>:</span>
              <select value={draft.end.slice(3, 5)} onChange={(e) => setDraft((d) => ({ ...d, end: `${d.end.slice(0, 2)}:${e.target.value}` }))}>
                {MINUTE_OPTIONS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
            <label className="label-caps" style={{ display: "block", marginBottom: "0.3rem" }}>
              Pause (Minuten)
            </label>
            <input
              type="number"
              min={0}
              step={5}
              value={draft.breakMinutes}
              onChange={(e) => setDraft((d) => ({ ...d, breakMinutes: e.target.value }))}
              style={{ marginBottom: "0.5rem", maxWidth: "6rem" }}
            />
            <label className="label-caps" style={{ display: "block", marginBottom: "0.3rem" }}>
              Notiz (optional)
            </label>
            <input
              value={draft.note}
              onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
              placeholder="z.B. später gekommen, Kasse abgerechnet …"
              style={{ marginBottom: "0.6rem", width: "100%" }}
            />
            <div className="row-actions">
              <button
                onClick={() => {
                  const s = shifts.find((x) => x.id === openForShift);
                  if (s) saveEntry(s);
                }}
                disabled={saving}
              >
                {saving ? "Speichert…" : "Speichern"}
              </button>
              <button className="ghost" onClick={() => setOpenForShift(null)}>
                Abbrechen
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
