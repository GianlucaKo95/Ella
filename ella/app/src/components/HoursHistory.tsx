import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { billingPeriod, hoursBetween, parseDateStr, toDateStr } from "../lib/dates";
import { fmtHours, fmtPeriod } from "../lib/format";
import { IconChevronRight } from "./icons";
import { Sheet } from "./ui";

type PeriodSum = { start: Date; end: Date; hours: number; open: number };

// Alle bisherigen Abrechnungszeiträume einer Person mit Summe, neueste zuerst.
// Gezählt wird wie im Seitenkopf: eingetragene Stunden, offene Schichten separat.
export function HoursHistory({
  employeeId,
  startDay,
  firstDay,
  onSelect,
  onClose
}: {
  employeeId: string;
  startDay: number;
  firstDay: string | null;
  onSelect: (periodStart: Date) => void;
  onClose: () => void;
}) {
  const [periods, setPeriods] = useState<PeriodSum[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      supabase
        .from("shifts")
        .select("id,date")
        .eq("status", "published")
        .eq("employee_id", employeeId)
        .gte("date", firstDay ?? "2000-01-01")
        .lte("date", toDateStr(new Date()))
        .order("date", { ascending: false }),
      supabase
        .from("timesheet_entries")
        .select("shift_id,date,actual_start,actual_end,break_minutes")
        .eq("employee_id", employeeId)
        .order("submitted_at", { ascending: false })
    ]).then(([shiftRes, entryRes]) => {
      if (cancelled) return;
      if (shiftRes.error || entryRes.error) {
        setFailed(true);
        return;
      }
      const sums = new Map<string, PeriodSum>();
      const sumFor = (date: string) => {
        const p = billingPeriod(parseDateStr(date), startDay);
        const key = toDateStr(p.start);
        if (!sums.has(key)) sums.set(key, { ...p, hours: 0, open: 0 });
        return sums.get(key)!;
      };
      const hoursOf = (e: { actual_start: string; actual_end: string; break_minutes: number }) =>
        hoursBetween(e.actual_start, e.actual_end) - e.break_minutes / 60;
      const byShift = new Map(entryRes.data.filter((e) => e.shift_id).map((e) => [e.shift_id, e]));
      for (const s of shiftRes.data) {
        const entry = byShift.get(s.id);
        if (entry) sumFor(s.date).hours += hoursOf(entry);
        else sumFor(s.date).open += 1;
      }
      for (const e of entryRes.data) if (!e.shift_id && (!firstDay || e.date >= firstDay)) sumFor(e.date).hours += hoursOf(e);
      setPeriods([...sums.values()].sort((a, b) => b.start.getTime() - a.start.getTime()));
    });
    return () => {
      cancelled = true;
    };
  }, [employeeId, startDay, firstDay]);

  return (
    <Sheet title="Frühere Stunden" subtitle="Tippe auf einen Zeitraum, um die einzelnen Schichten zu sehen" onClose={onClose}>
      {failed && (
        <p className="alert" role="alert">
          Die früheren Stunden konnten nicht geladen werden.
        </p>
      )}
      {!failed && !periods && <p className="soft">Lädt…</p>}
      {periods?.length === 0 && <p className="empty">Noch keine Stunden vorhanden</p>}
      <div className="list">
        {periods?.map((p) => (
          <button className="row" key={toDateStr(p.start)} onClick={() => onSelect(p.start)}>
            <span className="grow">
              {fmtPeriod(p)}
              {p.open > 0 && (
                <span className={toDateStr(p.end) < toDateStr(new Date()) ? "sub" : "sub alert"}>
                  {p.open} {p.open === 1 ? "Schicht" : "Schichten"} nicht bestätigt
                </span>
              )}
            </span>
            <span className="end strong" style={{ color: "var(--ink)" }}>
              {fmtHours(p.hours)} Std.
            </span>
            <IconChevronRight />
          </button>
        ))}
      </div>
    </Sheet>
  );
}
