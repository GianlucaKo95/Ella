import { useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "../lib/supabase";
import { fail } from "../lib/errors";
import { fetchVacations, vacationOn } from "../lib/vacations";
import { ask } from "../lib/dialog";
import { toDateStr } from "../lib/dates";
import { dayLabel, fetchBakeDays, groupShifts, mergeEntries, netHours, plannedEnd, plannedStart, splitEntry } from "../lib/workDays";
import { downloadCsv } from "../lib/csv";
import { fmtDayLong, fmtDayShort, fmtHours, fmtRange } from "../lib/format";
import { useBillingPeriod } from "../lib/useBillingPeriod";
import { IconChevronRight } from "../components/icons";
import { TimesheetForm, type TimesheetValues } from "../components/TimesheetForm";
import { BillingPeriodNav, Sheet } from "../components/ui";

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
  id: string;
  shift_id: string;
  actual_start: string;
  actual_end: string;
  break_minutes: number;
  note: string | null;
  edited_by?: string | null; // fehlt, solange Migration 0041 nicht eingespielt ist
};

// Zusätzliche Zeit ohne geplante Schicht (Migration 0039).
type OwnEntry = Omit<TimesheetEntry, "shift_id"> & {
  date: string;
  employee_id: string;
  employees: { name: string } | null;
  is_baking?: boolean; // Backzeit (Migration 0045)
};

type EmployeeOption = { id: string; name: string; active: boolean; bake_team_id: string | null };

type Row = {
  key: string;
  date: string;
  employeeId: string;
  name: string;
  shifts: ShiftRow[] | null; // Früh und Spät am selben Tag zusammen, null = Backen oder zusätzliche Zeit
  baking: boolean; // Backtag der Truppe laut veröffentlichtem Backplan
  entryIds: string[];
  byAdmin: boolean;
  entry: Omit<TimesheetEntry, "shift_id"> | null;
  hours: number; // nur Eingetragenes zählt, ohne Bestätigung 0
  confirmed: boolean;
};

const rowLabel = (r: Row) => (r.shifts ? dayLabel(r.shifts) : r.baking ? "Backen" : "Zusätzlich");
const isExtra = (r: Row) => !r.shifts && !r.baking;

export function AdminStundenzettel() {
  const billing = useBillingPeriod();
  const { period } = billing;
  const latestLoad = useRef(0);
  const [employeeOptions, setEmployeeOptions] = useState<EmployeeOption[]>([]);
  const [employeeFilter, setEmployeeFilter] = useState<string>("");
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  // Offener Bogen: eine Zeile bearbeiten oder Zeit nachtragen.
  const [editing, setEditing] = useState<Row | "new" | null>(null);
  const [newEmployeeId, setNewEmployeeId] = useState("");

  useEffect(() => {
    supabase
      .from("employees")
      .select("id,name,active,bake_team_id")
      // Auch Deaktivierte: ihre letzten Stunden müssen noch abgerechnet werden.
      .order("active", { ascending: false })
      .order("name")
      .then(({ data }) => setEmployeeOptions((data as EmployeeOption[]) || []));
  }, []);

  async function load() {
    if (!period) return;
    // Beim schnellen Blättern zählt nur die zuletzt gestartete Abfrage.
    const run = ++latestLoad.current;
    setLoading(true);
    let query = supabase
      .from("shifts")
      .select("id,date,shift_type,start_time,end_time,employee_id,employees!employee_id(name)")
      .eq("status", "published")
      .not("employee_id", "is", null)
      .gte("date", toDateStr(period.start))
      .lte("date", toDateStr(period.end))
      // Künftige Schichten kann noch niemand bestätigt haben.
      .lte("date", toDateStr(new Date()))
      .order("date")
      .order("start_time");
    if (employeeFilter) query = query.eq("employee_id", employeeFilter);
    const { data: shiftData, error: shiftError } = await query;
    let failed = !!shiftError;
    const shiftList = (shiftData as unknown as ShiftRow[]) || [];

    let entryMap: Record<string, TimesheetEntry> = {};
    if (shiftList.length > 0) {
      const { data: entryData, error } = await supabase
        .from("timesheet_entries")
        .select("*")
        .in(
          "shift_id",
          shiftList.map((s) => s.id)
        );
      failed ||= !!error;
      for (const e of (entryData as TimesheetEntry[]) || []) entryMap[e.shift_id] = e;
    }

    let ownQuery = supabase
      .from("timesheet_entries")
      .select("*,employees!employee_id(name)")
      .is("shift_id", null)
      .gte("date", toDateStr(period.start))
      .lte("date", toDateStr(period.end));
    if (employeeFilter) ownQuery = ownQuery.eq("employee_id", employeeFilter);
    const { data: ownData, error: ownError } = await ownQuery;
    failed ||= !!ownError;

    const today = toDateStr(new Date());
    const end = toDateStr(period.end);
    let teamQuery = supabase.from("employees").select("id,name,bake_team_id").eq("active", true).not("bake_team_id", "is", null);
    if (employeeFilter) teamQuery = teamQuery.eq("id", employeeFilter);
    const [bakes, { data: bakers, error: bakerError }, away] = await Promise.all([
      fetchBakeDays(toDateStr(period.start), end < today ? end : today),
      teamQuery,
      fetchVacations(toDateStr(period.start), end)
    ]);
    failed ||= !!bakes.error || !!bakerError || !!away.error;

    const built: Row[] = groupShifts(shiftList).map((group) => {
      const saved = group.map((s) => entryMap[s.id]).filter(Boolean);
      const entry = mergeEntries(saved);
      const [first] = group;
      return {
        key: first.id,
        date: first.date,
        employeeId: first.employee_id,
        name: first.employees?.name ?? "–",
        shifts: group,
        baking: false,
        entryIds: saved.map((e) => e.id),
        byAdmin: saved.some((e) => !!e.edited_by && e.edited_by !== first.employee_id),
        entry,
        hours: entry ? netHours(entry) : 0,
        confirmed: saved.length === group.length
      };
    });
    for (const own of (ownData as unknown as OwnEntry[]) || []) {
      built.push({
        key: own.id,
        date: own.date,
        employeeId: own.employee_id,
        name: own.employees?.name ?? "–",
        shifts: null,
        baking: !!own.is_baking,
        entryIds: [own.id],
        byAdmin: !!own.edited_by && own.edited_by !== own.employee_id,
        entry: own,
        hours: netHours(own),
        confirmed: true
      });
    }
    const baked = new Set(built.filter((r) => r.baking).map((r) => `${r.date} ${r.employeeId}`));
    for (const day of bakes.days) {
      for (const person of bakers ?? []) {
        if (person.bake_team_id !== day.teamId || baked.has(`${day.date} ${person.id}`)) continue;
        if (vacationOn(away.vacations, person.id, day.date)) continue;
        built.push({
          key: `bake-${day.date}-${person.id}`,
          date: day.date,
          employeeId: person.id,
          name: person.name,
          shifts: null,
          baking: true,
          entryIds: [],
          byAdmin: false,
          entry: null,
          hours: 0,
          confirmed: false
        });
      }
    }
    const startOf = (r: Row) => r.date + (r.shifts?.[0].start_time ?? r.entry?.actual_start ?? "");
    built.sort((x, y) => startOf(x).localeCompare(startOf(y)));
    if (run !== latestLoad.current) return;
    setRows(built);
    setLoadFailed(failed);
    setLoading(false);
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period, employeeFilter]);

  const totalsByEmployee = useMemo(() => {
    const map = new Map<string, { name: string; hours: number; confirmedCount: number; openCount: number; ownCount: number }>();
    for (const r of rows) {
      const key = r.employeeId;
      const cur = map.get(key) ?? { name: r.name, hours: 0, confirmedCount: 0, openCount: 0, ownCount: 0 };
      cur.hours += r.hours;
      if (isExtra(r)) cur.ownCount += 1;
      else if (r.confirmed) cur.confirmedCount += 1;
      else cur.openCount += 1;
      map.set(key, cur);
    }
    return [...map.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name, "de"));
  }, [rows]);

  const grandTotal = useMemo(() => rows.reduce((sum, r) => sum + r.hours, 0), [rows]);
  const openCount = rows.filter((r) => !r.confirmed).length;
  const ownHours = rows.filter(isExtra).reduce((sum, r) => sum + r.hours, 0);

  // Admins sind nicht an den laufenden Zeitraum gebunden, gerade abgeschlossene
  // müssen sich noch korrigieren lassen.
  function finish(error: { message: string } | null) {
    if (error) {
      fail("Speichern fehlgeschlagen", error);
      return;
    }
    setEditing(null);
    load();
  }

  async function saveRow(row: Row, values: TimesheetValues, date: string) {
    const base = { ...values, updated_at: new Date().toISOString() };
    const { error } = row.shifts
      ? await supabase
          .from("timesheet_entries")
          .upsert(splitEntry(row.shifts, { ...base, employee_id: row.employeeId }), { onConflict: "shift_id" })
      : row.entry
        ? await supabase.from("timesheet_entries").update({ ...base, date }).eq("id", row.entry.id)
        : await supabase
            .from("timesheet_entries")
            .insert({ ...base, employee_id: row.employeeId, date: row.date, is_baking: true });
    finish(error);
  }

  async function addEntry(values: TimesheetValues, date: string) {
    const { error } = await supabase.from("timesheet_entries").insert({ ...values, employee_id: newEmployeeId, date });
    finish(error);
  }

  async function deleteRow(row: Row) {
    const what = isExtra(row) ? "Eintrag" : "Bestätigung";
    const effect = isExtra(row) ? "" : `. ${row.baking ? "Der Backtermin" : "Die Schicht"} zählt dann mit 0 Stunden.`;
    const text = `${row.name}, ${fmtDayLong(row.date)}${effect}`;
    if (!(await ask({ title: `${what} löschen?`, text, confirm: "Löschen", danger: true }))) return;
    const { error } = await supabase.from("timesheet_entries").delete().in("id", row.entryIds);
    finish(error);
  }

  const todayStr = toDateStr(new Date());
  const range = period && {
    min: toDateStr(period.start),
    max: toDateStr(period.end) < todayStr ? toDateStr(period.end) : todayStr
  };
  const plannedOf = (employeeId: string) => rows.filter((r) => !isExtra(r) && r.employeeId === employeeId);

  function exportCsv() {
    if (!period) return;
    const header = ["Datum", "Mitarbeiter", "Schicht", "Von", "Bis", "Pause (Min.)", "Stunden", "Bestätigt", "Notiz"];
    const body = rows.map((r) => [
      r.date,
      r.name,
      rowLabel(r),
      r.entry ? r.entry.actual_start.slice(0, 5) : "",
      r.entry ? r.entry.actual_end.slice(0, 5) : "",
      r.entry ? r.entry.break_minutes : "",
      r.hours.toFixed(2).replace(".", ","),
      r.byAdmin ? "vom Admin bearbeitet" : isExtra(r) ? "selbst eingetragen" : r.confirmed ? "ja" : r.entry ? "teilweise" : "nein",
      r.entry?.note ?? ""
    ]);
    const filename = `stundenzettel_${toDateStr(period.start)}_bis_${toDateStr(period.end)}${employeeFilter ? "_" + (employeeOptions.find((e) => e.id === employeeFilter)?.name ?? "") : ""}.csv`;
    downloadCsv(filename, [header, ...body]);
  }

  return (
    <div>
      <div className="page-head">
        <BillingPeriodNav billing={billing} />
        {period && (
          <p>
            {fmtHours(grandTotal)} Stunden gesamt
            {openCount > 0 && `, ${openCount} nicht bestätigt`}
            {ownHours > 0 && <span className="sub">davon {fmtHours(ownHours)} Stunden zusätzlich</span>}
          </p>
        )}
      </div>

      <div className="actions" style={{ flexWrap: "nowrap", marginBottom: 8 }}>
        <select className="grow" aria-label="Mitarbeiter" value={employeeFilter} onChange={(e) => setEmployeeFilter(e.target.value)}>
          <option value="">Alle Mitarbeiter</option>
          {employeeOptions.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}{!e.active && " (inaktiv)"}
            </option>
          ))}
        </select>
        <button className="btn" onClick={exportCsv} disabled={rows.length === 0 || loading || loadFailed}>
          CSV exportieren
        </button>
      </div>
      <p className="hint">Nicht bestätigte Schichten und Backtermine zählen mit 0 Stunden und sind im Export markiert.</p>

      {range && range.min <= range.max && (
        <button
          className="btn quiet"
          onClick={() => {
            setNewEmployeeId(employeeFilter);
            setEditing("new");
          }}
        >
          Zeit nachtragen
        </button>
      )}

      {loadFailed && (
        <p className="alert" role="alert">
          Die Stunden konnten nicht vollständig geladen werden. Bitte lade die Seite neu.
        </p>
      )}
      {loading && rows.length === 0 && <p className="soft">Lädt…</p>}
      {period && !loading && !loadFailed && rows.length === 0 && <p className="empty">Keine Stunden in diesem Zeitraum</p>}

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
                    {t.ownCount > 0 && `, ${t.ownCount} zusätzlich`}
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
          <h2>Einzelne Zeiten</h2>
          <p className="hint">Tippe auf eine Zeile, um sie zu ändern oder nachzutragen</p>
          <div className="list">
            {rows.map((r) => (
              <button className="row" key={r.key} onClick={() => setEditing(r)}>
                <span className="grow">
                  {r.name}
                  <span className="sub">
                    {fmtDayShort(r.date)} {rowLabel(r)}
                    {r.entry && `, ${fmtRange(r.entry.actual_start, r.entry.actual_end)}`}
                  </span>
                  {r.entry && r.entry.break_minutes > 0 && <span className="sub">{r.entry.break_minutes} Min. Pause</span>}
                  {r.entry?.note && <span className="sub">{r.entry.note}</span>}
                  {r.byAdmin && <span className="sub">vom Admin bearbeitet</span>}
                </span>
                <span className="end">
                  {fmtHours(r.hours)} Std.
                  {!r.confirmed && <span className="sub alert">{r.entry ? "teilweise bestätigt" : "nicht bestätigt"}</span>}
                </span>
                <IconChevronRight />
              </button>
            ))}
          </div>
        </section>
      )}

      {editing && editing !== "new" && (
        <Sheet
          title={editing.name}
          subtitle={
            isExtra(editing) ? "Zusätzliche Zeit" : `${fmtDayLong(editing.date)}, ${rowLabel(editing)}`
          }
          onClose={() => setEditing(null)}
        >
          <TimesheetForm
            key={editing.key}
            initial={
              editing.shifts
                ? {
                    actual_start: editing.entry?.actual_start ?? plannedStart(editing.shifts),
                    actual_end: editing.confirmed ? editing.entry!.actual_end : plannedEnd(editing.shifts),
                    break_minutes: editing.entry?.break_minutes ?? 0,
                    note: editing.entry?.note ?? null
                  }
                : editing.entry ?? { actual_start: "09:00", actual_end: "12:00", break_minutes: 0, note: null }
            }
            initialDate={editing.date}
            dateRange={isExtra(editing) ? range ?? undefined : undefined}
            notePlaceholder="z. B. nachgetragen nach Rücksprache"
            deleteLabel={isExtra(editing) ? "Löschen" : "Bestätigung löschen"}
            onSave={(values, date) => saveRow(editing, values, date)}
            onCancel={() => setEditing(null)}
            onDelete={editing.entry ? () => deleteRow(editing) : undefined}
          />
        </Sheet>
      )}

      {editing === "new" && range && (
        <Sheet title="Zeit nachtragen" subtitle="Für Arbeit, die nicht im Dienstplan stand" onClose={() => setEditing(null)}>
          <label className="field">
            <span className="label">Mitarbeiter</span>
            <select value={newEmployeeId} onChange={(e) => setNewEmployeeId(e.target.value)}>
              <option value="">Bitte wählen</option>
              {employeeOptions.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}{!e.active && " (inaktiv)"}
                </option>
              ))}
            </select>
          </label>
          <TimesheetForm
            initial={{ actual_start: "09:00", actual_end: "12:00", break_minutes: 0, note: null }}
            initialDate={range.max}
            dateRange={range}
            markedDates={new Set(plannedOf(newEmployeeId).map((r) => r.date))}
            shiftsOn={(date) =>
              plannedOf(newEmployeeId)
                .filter((r) => r.date === date)
                .map((r) => (r.shifts ? `${rowLabel(r)} ${fmtRange(plannedStart(r.shifts), plannedEnd(r.shifts))}` : rowLabel(r)))
            }
            notePlaceholder="z. B. eingesprungen, Einkauf"
            disabled={!newEmployeeId}
            onSave={addEntry}
            onCancel={() => setEditing(null)}
          />
        </Sheet>
      )}
    </div>
  );
}
