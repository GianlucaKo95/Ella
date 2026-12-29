import { useEffect, useMemo, useState } from "react";
import { supabase } from "./supabase";
import { addDays, billingPeriod, toDateStr } from "./dates";

// Abrechnungszeitraum laut Einstellungen, für Stunden und Stundenzettel.
// `period` bleibt null, bis die Einstellung geladen ist: für die Lohnabrechnung
// darf nie (auch nicht kurz oder bei einem Ladefehler) stillschweigend der
// Kalendermonat stehen.
export function useBillingPeriod() {
  const [startDay, setStartDay] = useState<number | null>(null);
  // Beginn der Zeiterfassung (Migration 0042), davor gibt es nichts anzuzeigen.
  const [firstDay, setFirstDay] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [refDate, setRefDate] = useState(new Date());

  useEffect(() => {
    supabase
      .from("app_settings")
      .select("*")
      .eq("id", true)
      .maybeSingle()
      .then(({ data, error }) => {
        if (error || !data) setFailed(true);
        else {
          setFirstDay(data.timesheet_start ?? null);
          setStartDay(data.billing_period_start_day);
        }
      });
  }, []);

  const period = useMemo(() => (startDay === null ? null : billingPeriod(refDate, startDay)), [refDate, startDay]);

  // Gibt es vor dem Zeitraum, der am `start` beginnt, noch erfasste Zeiträume?
  const hasEarlier = (start: Date) => !firstDay || toDateStr(start) > firstDay;

  return {
    startDay,
    period,
    failed,
    firstDay,
    hasPrev: !!period && hasEarlier(period.start),
    // Unabhängig davon, welcher Zeitraum gerade angezeigt wird.
    hasHistory: startDay !== null && hasEarlier(billingPeriod(new Date(), startDay).start),
    // Vom Rand des aktuellen Zeitraums aus blättern. Einen Kalendermonat
    // abzuziehen übersprang bei einem Beginn nach dem 1. ganze Zeiträume.
    prev: () => period && hasEarlier(period.start) && setRefDate(addDays(period.start, -1)),
    next: () => period && setRefDate(addDays(period.end, 1)),
    current: () => setRefDate(new Date()),
    goTo: setRefDate
  };
}
