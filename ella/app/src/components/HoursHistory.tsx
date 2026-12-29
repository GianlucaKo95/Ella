import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { billingPeriod, parseDateStr, toDateStr } from "../lib/dates";
import { fmtHours, fmtPeriod } from "../lib/format";
import { fetchBakeDays, groupShifts, mergeEntries, netHours } from "../lib/workDays";
import { IconChevronRight } from "./icons";
import { Sheet } from "./ui";

type PeriodSum = { start: Date; end: Date; hours: number; open: number };

// Alle bisherigen Abrechnungszeiträume einer Person mit Summe, neueste zuerst.
// Gezählt wird wie im Seitenkopf: eingetragene Stunden, offene Schichten separat.
export function HoursHistory({
  employeeId,
  bakeTeamId,
  startDay,
  firstDay,
  onSelect,
  onClose
}: {
  employeeId: string;
  bakeTeamId: string | null;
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
        .select("id,date,start_time,end_time")
        .eq("status", "published")
        .eq("employee_id", employeeId)
        .gte("date", firstDay ?? "2000-01-01")
        .lte("date", toDateStr(new Date()))
        .order("date", { ascending: false }),
      supabase
        .from("timesheet_entries")
        .select("*")
        .eq("employee_id", employeeId)
        .order("submitted_at", { ascending: false }),
      fetchBakeDays(firstDay ?? "2000-01-01", toDateStr(new Date()), bakeTeamId, employeeId)
    ]).then(([shiftRes, entryRes, bakes]) => {
      if (cancelled) return;
      if (shiftRes.error || entryRes.error || bakes.error) {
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
      const byShift = new Map(entryRes.data.filter((e) => e.shift_id).map((e) => [e.shift_id, e]));
      for (const group of groupShifts(shiftRes.data)) {
        const saved = group.flatMap((s) => byShift.get(s.id) ?? []);
        const entry = mergeEntries(saved);
        const sum = sumFor(group[0].date);
        if (entry) sum.hours += netHours(entry);
        if (saved.length < group.length) sum.open += 1;
      }
      for (const e of entryRes.data) if (!e.shift_id && (!firstDay || e.date >= firstDay)) sumFor(e.date).hours += netHours(e);
      const baked = new Set(entryRes.data.filter((e) => e.is_baking).map((e) => e.date));
      for (const { date } of bakes.days) if (!baked.has(date)) sumFor(date).open += 1;
      setPeriods([...sums.values()].sort((a, b) => b.start.getTime() - a.start.getTime()));
    });
    return () => {
      cancelled = true;
    };
  }, [employeeId, bakeTeamId, startDay, firstDay]);

  return (
    <Sheet title="Frühere Stunden" subtitle="Tippe auf einen Zeitraum, um die einzelnen Zeiten zu sehen" onClose={onClose}>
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
                  {p.open} nicht bestätigt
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
