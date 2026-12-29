import { formatDayMonth, parseDateStr } from "./dates";
import { supabase } from "./supabase";

// Urlaub von-bis (Migration 0046). Geht der Verfügbarkeit vor.
export type Vacation = { id: string; employee_id: string; start_date: string; end_date: string };

/** Urlaube, die den Zeitraum berühren, wahlweise nur für eine Person. */
export async function fetchVacations(from: string, to?: string, employeeId?: string) {
  let query = supabase.from("vacations").select("id,employee_id,start_date,end_date").gte("end_date", from).order("start_date");
  if (to) query = query.lte("start_date", to);
  if (employeeId) query = query.eq("employee_id", employeeId);
  const { data, error } = await query;
  return { vacations: (data as Vacation[]) ?? [], error };
}

export const vacationOn = (vacations: Vacation[], employeeId: string, date: string) =>
  vacations.find((v) => v.employee_id === employeeId && v.start_date <= date && date <= v.end_date);

export const vacationRange = (v: Pick<Vacation, "start_date" | "end_date">) =>
  [...new Set([v.start_date, v.end_date])].map((d) => formatDayMonth(parseDateStr(d))).join("–");
