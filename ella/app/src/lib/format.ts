import { DAY_NAMES, MONTH_NAMES, formatDayMonth, isoDayOfWeek, parseDateStr } from "./dates";

// Einheitliche Anzeigeformate. Die Datenbank liefert Zeiten als "HH:MM:SS",
// Daten als "YYYY-MM-DD" und Rollen als "kueche" — nichts davon soll je roh
// in der Oberfläche landen.

export type ShiftType = "frueh" | "spaet";
export type RoleTag = "kueche" | "service" | null;

export const fmtTime = (t: string) => t.slice(0, 5);
export const fmtRange = (from: string, to: string) => `${fmtTime(from)}–${fmtTime(to)}`;

export const typeLabel = (t: ShiftType) => (t === "frueh" ? "Früh" : "Spät");
export const roleLabel = (r: RoleTag) => (r === "kueche" ? "Küche" : r === "service" ? "Service" : "");
export const shiftLabel = (t: ShiftType, r: RoleTag) => (r ? `${typeLabel(t)}, ${roleLabel(r)}` : typeLabel(t));

const asDate = (d: string | Date) => (typeof d === "string" ? parseDateStr(d.slice(0, 10)) : d);

/** "Samstag, 9. Januar" */
export function fmtDayLong(value: string | Date): string {
  const d = asDate(value);
  return `${DAY_NAMES[isoDayOfWeek(d)]}, ${d.getDate()}. ${MONTH_NAMES[d.getMonth()]}`;
}

/** "Sa, 09.01." */
export function fmtDayShort(value: string | Date): string {
  const d = asDate(value);
  return `${DAY_NAMES[isoDayOfWeek(d)].slice(0, 2)}, ${formatDayMonth(d)}`;
}

/** "15.12.–14.01.2027" */
export const fmtPeriod = (p: { start: Date; end: Date }) =>
  `${formatDayMonth(p.start)}–${formatDayMonth(p.end)}${p.end.getFullYear()}`;

/** 62.5 -> "62,50", 5 -> "5,00": immer zwei Stellen, damit Spalten vergleichbar bleiben */
export const fmtHours = (h: number) => h.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** ["Lea", "Tom", "Nina"] -> "Lea, Tom und Nina" */
export function joinNames(names: string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} und ${names[names.length - 1]}`;
}
