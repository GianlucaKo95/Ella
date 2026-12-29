import { hoursBetween, timeToMinutes } from "./dates";
import { typeLabel, type ShiftType } from "./format";

// Wer Früh und Spät am selben Tag hat, ist ganztags da und bestätigt das mit
// einem Eintrag. Gespeichert wird weiter eine Zeile je Schicht (darauf bauen
// Sperre, Erinnerung und RLS auf), hier wird zusammengefasst und aufgeteilt.

type DayShift = { id: string; date: string; employee_id?: string | null; start_time: string; end_time: string };
type Worked = { actual_start: string; actual_end: string; break_minutes: number; note?: string | null };

export const netHours = (e: Worked) => hoursBetween(e.actual_start, e.actual_end) - e.break_minutes / 60;

/** Schichten nach Person und Tag bündeln, innerhalb nach Beginn sortiert. */
export function groupShifts<S extends DayShift>(shifts: S[]): S[][] {
  const groups = new Map<string, S[]>();
  for (const s of shifts) {
    const key = `${s.date} ${s.employee_id ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  return [...groups.values()].map((g) => g.sort((a, b) => a.start_time.localeCompare(b.start_time)));
}

export const plannedStart = (group: DayShift[]) => group[0].start_time;
export const plannedEnd = (group: DayShift[]) => group.map((s) => s.end_time).sort()[group.length - 1];

export function dayLabel(group: { shift_type: ShiftType }[]): string {
  const types = new Set(group.map((s) => s.shift_type));
  return types.size > 1 ? "Ganztags" : typeLabel(group[0].shift_type);
}

/** Mehrere Zeilen eines Tages als eine Zeit. Lücken dazwischen zählen als Pause, Überschneidungen nur einmal. */
export function mergeEntries<E extends Worked>(entries: E[]): E | null {
  if (entries.length < 2) return entries[0] ?? null;
  const sorted = [...entries].sort((a, b) => a.actual_start.localeCompare(b.actual_start));
  let end = sorted[0].actual_end;
  let pause = 0;
  for (const e of sorted) {
    pause += e.break_minutes + Math.max(0, timeToMinutes(e.actual_start) - timeToMinutes(end));
    if (e.actual_end > end) end = e.actual_end;
  }
  const notes = [...new Set(sorted.map((e) => e.note).filter(Boolean))];
  return { ...sorted[0], actual_end: end, break_minutes: pause, note: notes.join(", ") || null };
}

/** Eine Zeit auf die Schichten des Tages verteilen, Grenze ist der geplante Beginn der nächsten Schicht. */
export function splitEntry<V extends Worked>(group: DayShift[], values: V): (V & { shift_id: string })[] {
  let from = values.actual_start.slice(0, 5);
  const last = values.actual_end.slice(0, 5);
  let pause = values.break_minutes;
  return group.map((shift, i) => {
    const next = group[i + 1]?.start_time.slice(0, 5) ?? last;
    const to = next < from ? from : next > last ? last : next;
    // Die Pause darf in keinem Teil länger sein als der Teil selbst.
    const part = Math.min(pause, timeToMinutes(to) - timeToMinutes(from));
    pause -= part;
    const row = { ...values, shift_id: shift.id, actual_start: from, actual_end: to, break_minutes: part, note: i === 0 ? values.note : null };
    from = to;
    return row;
  });
}
