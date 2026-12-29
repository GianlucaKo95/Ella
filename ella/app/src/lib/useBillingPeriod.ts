import { useEffect, useMemo, useState } from "react";
import { supabase } from "./supabase";
import { addDays, billingPeriod } from "./dates";

// Abrechnungszeitraum laut Einstellungen, für Stunden und Stundenzettel.
// `period` bleibt null, bis die Einstellung geladen ist: für die Lohnabrechnung
// darf nie (auch nicht kurz oder bei einem Ladefehler) stillschweigend der
// Kalendermonat stehen.
export function useBillingPeriod() {
  const [startDay, setStartDay] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [refDate, setRefDate] = useState(new Date());

  useEffect(() => {
    supabase
      .from("app_settings")
      .select("billing_period_start_day")
      .eq("id", true)
      .maybeSingle()
      .then(({ data, error }) => {
        if (error || !data) setFailed(true);
        else setStartDay(data.billing_period_start_day);
      });
  }, []);

  const period = useMemo(() => (startDay === null ? null : billingPeriod(refDate, startDay)), [refDate, startDay]);

  return {
    startDay,
    period,
    failed,
    // Vom Rand des aktuellen Zeitraums aus blättern. Einen Kalendermonat
    // abzuziehen übersprang bei einem Beginn nach dem 1. ganze Zeiträume.
    prev: () => period && setRefDate(addDays(period.start, -1)),
    next: () => period && setRefDate(addDays(period.end, 1)),
    current: () => setRefDate(new Date()),
    goTo: setRefDate
  };
}
