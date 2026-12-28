import { useEffect, useMemo, useState } from "react";
import { fetchAppSettings, supabase } from "../lib/supabase";
import { addMonths, billingPeriod, formatDayMonth, hoursBetween, toDateStr } from "../lib/dates";
import { downloadCsv } from "../lib/csv";

type ShiftRow = {
  id: string;
  date: string;
  shift_type: "frueh" | "spaet";
  start_time: string;
  end_time: string;
  employee_id: string;
  employees: { name: string } | null;
};

type TimesheetEntry = {
  shift_id: string;
  actual_start: string;
  actual_end: string;
  break_minutes: number;
  note: string | null;
};

type EmployeeOption = { id: string; name: string };

type Row = {
  shift: ShiftRow;
  entry: TimesheetEntry | null;
  hours: number; // erfasst falls vorhanden, sonst geplant (Schätzung)
  confirmed: boolean;
};

export function AdminStundenzettel() {
  const [billingStartDay, setBillingStartDay] = useState(1);
  const [refDate, setRefDate] = useState(new Date());
  const [employeeOptions, setEmployeeOptions] = useState<EmployeeOption[]>([]);
  const [employeeFilter, setEmployeeFilter] = useState<string>("");
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    fetchAppSettings().then((s) => setBillingStartDay(s.billing_period_start_day));
    supabase
      .from("employees")
      .select("id,name")
      .eq("active", true)
      .order("name")
      .then(({ data }) => setEmployeeOptions((data as EmployeeOption[]) || []));
  }, []);

  const period = useMemo(() => billingPeriod(refDate, billingStartDay), [refDate, billingStartDay]);

  async function load() {
    setLoading(true);
    let query = supabase
      .from("shifts")
      .select("id,date,shift_type,start_time,end_time,employee_id,employees!employee_id(name)")
      .eq("status", "published")
      .not("employee_id", "is", null)
      .gte("date", toDateStr(period.start))
      .lte("date", toDateStr(period.end))
      .order("date")
      .order("start_time");
    if (employeeFilter) query = query.eq("employee_id", employeeFilter);
    const { data: shiftData } = await query;
    const shiftList = (shiftData as unknown as ShiftRow[]) || [];

    let entryMap: Record<string, TimesheetEntry> = {};
    if (shiftList.length > 0) {
      const { data: entryData } = await supabase
        .from("timesheet_entries")
        .select("shift_id,actual_start,actual_end,break_minutes,note")
        .in(
          "shift_id",
          shiftList.map((s) => s.id)
        );
      for (const e of (entryData as TimesheetEntry[]) || []) entryMap[e.shift_id] = e;
    }

    const built: Row[] = shiftList.map((shift) => {
      const entry = entryMap[shift.id] ?? null;
      const hours = entry
        ? hoursBetween(entry.actual_start, entry.actual_end) - entry.break_minutes / 60
        : hoursBetween(shift.start_time, shift.end_time);
      return { shift, entry, hours, confirmed: !!entry };
    });
    setRows(built);
    setLoading(false);
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period, employeeFilter]);

  const totalsByEmployee = useMemo(() => {
    const map = new Map<string, { name: string; hours: number; confirmedCount: number; openCount: number }>();
    for (const r of rows) {
      const key = r.shift.employee_id;
      const name = r.shift.employees?.name ?? "—";
      const cur = map.get(key) ?? { name, hours: 0, confirmedCount: 0, openCount: 0 };
      cur.hours += r.hours;
      if (r.confirmed) cur.confirmedCount += 1;
      else cur.openCount += 1;
      map.set(key, cur);
    }
    return [...map.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name, "de"));
  }, [rows]);

  const grandTotal = useMemo(() => rows.reduce((sum, r) => sum + r.hours, 0), [rows]);
  const openCount = rows.filter((r) => !r.confirmed).length;

  function exportCsv() {
    const header = ["Datum", "Mitarbeiter", "Schicht", "Geplant von", "Geplant bis", "Erfasst von", "Erfasst bis", "Pause (Min.)", "Stunden", "Bestätigt", "Notiz"];
    const body = rows.map((r) => [
      r.shift.date,
      r.shift.employees?.name ?? "—",
      r.shift.shift_type === "frueh" ? "Früh" : "Spät",
      r.shift.start_time.slice(0, 5),
      r.shift.end_time.slice(0, 5),
      r.entry ? r.entry.actual_start.slice(0, 5) : "",
      r.entry ? r.entry.actual_end.slice(0, 5) : "",
      r.entry ? r.entry.break_minutes : "",
      r.hours.toFixed(2).replace(".", ","),
      r.confirmed ? "ja" : "nein (geplante Zeit geschätzt)",
      r.entry?.note ?? ""
    ]);
    const filename = `stundenzettel_${toDateStr(period.start)}_bis_${toDateStr(period.end)}${employeeFilter ? "_" + (employeeOptions.find((e) => e.id === employeeFilter)?.name ?? "") : ""}.csv`;
    downloadCsv(filename, [header, ...body]);
  }

  return (
    <div>
      <h2>Stundenzettel</h2>
      <p style={{ fontSize: "0.85rem", color: "#666" }}>
        Übersicht der gearbeiteten Stunden je Mitarbeiter und Abrechnungszeitraum. Wo noch kein eigener
        Stundenzettel-Eintrag vorliegt, wird die geplante Schichtzeit als Schätzung angezeigt (in der Exportdatei
        entsprechend markiert).
      </p>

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

        <div className="row-actions" style={{ flexWrap: "wrap", marginTop: "0.5rem" }}>
          <select value={employeeFilter} onChange={(e) => setEmployeeFilter(e.target.value)}>
            <option value="">Alle Mitarbeiter</option>
            {employeeOptions.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
          <button onClick={exportCsv} disabled={rows.length === 0}>
            CSV exportieren
          </button>
        </div>
      </div>

      <div className="stat-row">
        <div className="stat">
          <span className="n">{grandTotal % 1 === 0 ? grandTotal : grandTotal.toFixed(2)}</span>
          <span className="l">Std. gesamt</span>
        </div>
        <div className="stat">
          <span className="n">{openCount}</span>
          <span className="l">Noch unbestätigt</span>
        </div>
      </div>

      <div className="card">
        {loading && <p style={{ color: "var(--ink-soft)" }}>Lädt…</p>}
        {!loading && rows.length === 0 && <p style={{ color: "var(--ink-soft)" }}>Keine Schichten in diesem Zeitraum.</p>}
        {!loading && rows.length > 0 && (
          <table className="stack">
            <thead>
              <tr>
                <th>Datum</th>
                <th>Mitarbeiter</th>
                <th>Geplant</th>
                <th>Erfasst</th>
                <th>Stunden</th>
                <th>Notiz</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.shift.id}>
                  <td data-label="Datum">
                    {new Date(r.shift.date).toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit" })}
                    {" · "}
                    {r.shift.shift_type === "frueh" ? "Früh" : "Spät"}
                  </td>
                  <td data-label="Mitarbeiter">{r.shift.employees?.name ?? "—"}</td>
                  <td data-label="Geplant">
                    {r.shift.start_time.slice(0, 5)}–{r.shift.end_time.slice(0, 5)}
                  </td>
                  <td data-label="Erfasst">
                    {r.entry ? (
                      <>
                        {r.entry.actual_start.slice(0, 5)}–{r.entry.actual_end.slice(0, 5)}
                        {r.entry.break_minutes > 0 && ` (−${r.entry.break_minutes} Min.)`}
                      </>
                    ) : (
                      <span style={{ color: "var(--ink-soft)" }}>nicht bestätigt</span>
                    )}
                  </td>
                  <td data-label="Stunden">{r.hours.toFixed(2)}</td>
                  <td data-label="Notiz">{r.entry?.note ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {totalsByEmployee.length > 0 && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Summe je Mitarbeiter</h3>
          <table className="stack">
            <thead>
              <tr>
                <th>Mitarbeiter</th>
                <th>Stunden</th>
                <th>Bestätigt</th>
                <th>Offen</th>
              </tr>
            </thead>
            <tbody>
              {totalsByEmployee.map(([id, t]) => (
                <tr key={id}>
                  <td data-label="Mitarbeiter">{t.name}</td>
                  <td data-label="Stunden">{t.hours.toFixed(2)}</td>
                  <td data-label="Bestätigt">{t.confirmedCount}</td>
                  <td data-label="Offen">{t.openCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
