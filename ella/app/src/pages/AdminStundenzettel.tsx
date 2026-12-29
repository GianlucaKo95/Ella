import { useEffect, useMemo, useState } from "react";
import { fetchAppSettings, supabase } from "../lib/supabase";
import { addMonths, billingPeriod, formatDayMonth, hoursBetween, toDateStr } from "../lib/dates";
import { downloadCsv } from "../lib/csv";
import { fmtDayShort, fmtHours, fmtRange, typeLabel } from "../lib/format";
import { PeriodNav } from "../components/ui";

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
      <div className="page-head">
        <PeriodNav
          title={`${formatDayMonth(period.start)}–${formatDayMonth(period.end)}`}
          onPrev={() => setRefDate((d) => addMonths(d, -1))}
          onNext={() => setRefDate((d) => addMonths(d, 1))}
          onToday={() => setRefDate(new Date())}
          todayLabel="Aktuell"
        />
        <p>
          {fmtHours(grandTotal)} Stunden gesamt
          {openCount > 0 && `, ${openCount} ${openCount === 1 ? "Schicht" : "Schichten"} nicht bestätigt`}
        </p>
      </div>

      <div className="actions" style={{ flexWrap: "nowrap", marginBottom: 8 }}>
        <select className="grow" aria-label="Mitarbeiter" value={employeeFilter} onChange={(e) => setEmployeeFilter(e.target.value)}>
          <option value="">Alle Mitarbeiter</option>
          {employeeOptions.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
            </option>
          ))}
        </select>
        <button className="btn" onClick={exportCsv} disabled={rows.length === 0}>
          CSV exportieren
        </button>
      </div>
      <p className="hint">Nicht bestätigte Schichten zählen mit der geplanten Zeit und sind im Export markiert.</p>

      {loading && rows.length === 0 && <p className="soft">Lädt…</p>}
      {!loading && rows.length === 0 && <p className="empty">Keine Schichten in diesem Zeitraum</p>}

      {/* Summen zuerst: danach wird gesucht, die Einzelschichten sind der Beleg. */}
      {totalsByEmployee.length > 0 && (
        <section className="section">
          <h2>Summe je Mitarbeiter</h2>
          <div className="list">
            {totalsByEmployee.map(([id, t]) => (
              <div className="row" key={id}>
                <span className="grow">
                  {t.name}
                  <span className="sub">
                    {t.confirmedCount} bestätigt{t.openCount > 0 && `, ${t.openCount} offen`}
                  </span>
                </span>
                <span className="end strong" style={{ color: "var(--ink)" }}>
                  {fmtHours(t.hours)} Std.
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {rows.length > 0 && (
        <section className="section">
          <h2>Schichten</h2>
          <div className="list">
            {rows.map((r) => (
              <div className="row" key={r.shift.id}>
                <span className="grow">
                  {r.shift.employees?.name ?? "–"}
                  <span className="sub">
                    {fmtDayShort(r.shift.date)} {typeLabel(r.shift.shift_type)}, geplant{" "}
                    {fmtRange(r.shift.start_time, r.shift.end_time)}
                  </span>
                  {r.entry && (
                    <span className="sub">
                      gearbeitet {fmtRange(r.entry.actual_start, r.entry.actual_end)}
                      {r.entry.break_minutes > 0 && `, ${r.entry.break_minutes} Min. Pause`}
                    </span>
                  )}
                  {r.entry?.note && <span className="sub">{r.entry.note}</span>}
                </span>
                <span className="end">
                  {fmtHours(r.hours)} Std.
                  {!r.confirmed && <span className="sub alert">nicht bestätigt</span>}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
