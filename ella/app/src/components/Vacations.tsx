import { useEffect, useState } from "react";
import { addMonths, toDateStr } from "../lib/dates";
import { ask, tell } from "../lib/dialog";
import { fail } from "../lib/errors";
import { fmtDayShort } from "../lib/format";
import { notifyAdmins, supabase } from "../lib/supabase";
import { fetchVacations, vacationRange, type Vacation } from "../lib/vacations";
import { DatePicker } from "./DatePicker";
import { IconClose } from "./icons";

// Laufender und kommender Urlaub einer Person: für sich selbst unter
// "Verfügbarkeit" oder als Admin unter "Team".
export function Vacations({
  employeeId,
  employeeName,
  self,
  onLoaded
}: {
  employeeId: string;
  employeeName: string;
  self: boolean;
  onLoaded?: (vacations: Vacation[]) => void;
}) {
  const today = toDateStr(new Date());
  const [vacations, setVacations] = useState<Vacation[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);

  async function load() {
    const { vacations: list, error } = await fetchVacations(today, undefined, employeeId);
    setLoadFailed(!!error);
    if (error) return;
    setVacations(list);
    onLoaded?.(list);
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employeeId]);

  async function save() {
    const range = vacationRange({ start_date: from, end_date: to });
    const overlap = vacations.find((v) => v.start_date <= to && from <= v.end_date);
    if (overlap) {
      void tell("Der Zeitraum überschneidet sich", `Es gibt schon Urlaub ${vacationRange(overlap)}. Lösche ihn zuerst, wenn du ihn ändern willst.`);
      return;
    }
    setSaving(true);
    const { error } = await supabase.from("vacations").insert({ employee_id: employeeId, start_date: from, end_date: to });
    if (error) {
      setSaving(false);
      return fail("Der Urlaub wurde nicht gespeichert", error);
    }
    // Zugewiesene Schichten bleiben stehen, sonst fiele die Lücke niemandem auf.
    const { data: shifts } = await supabase
      .from("shifts")
      .select("date")
      .eq("employee_id", employeeId)
      .eq("status", "published")
      .gte("date", from)
      .lte("date", to)
      .order("date");
    const days = [...new Set((shifts ?? []).map((s) => fmtDayShort(s.date)))].join("; ");
    if (self) {
      await notifyAdmins(
        "availability_submitted",
        `${employeeName} hat Urlaub eingetragen: ${range}${days ? `. Noch eingeteilt: ${days}` : ""}`
      );
    }
    setSaving(false);
    setAdding(false);
    load();
    if (days) {
      void tell(
        self ? "Du bist in der Zeit noch eingeteilt" : `${employeeName} ist in der Zeit noch eingeteilt`,
        `${days}\n\n${self ? "Tausche die Schichten oder sage sie auf Home ab." : "Besetze die Schichten in der Planung um."}`
      );
    }
  }

  async function remove(v: Vacation) {
    if (!(await ask({ title: "Urlaub löschen?", text: vacationRange(v), confirm: "Löschen", danger: true }))) return;
    const { error } = await supabase.from("vacations").delete().eq("id", v.id);
    if (error) fail("Der Urlaub wurde nicht gelöscht", error);
    load();
  }

  const max = toDateStr(addMonths(new Date(), 18));
  return (
    <>
      {loadFailed && <p className="hint warn">Der Urlaub konnte nicht geladen werden</p>}
      {vacations.length > 0 && (
        <div className="list">
          {vacations.map((v) => (
            <div className="row" key={v.id}>
              <span className="grow">
                {vacationRange(v)}
                {v.start_date <= today && <span className="sub">läuft gerade</span>}
              </span>
              <button className="icon-btn" aria-label={`Urlaub ${vacationRange(v)} löschen`} onClick={() => remove(v)}>
                <IconClose />
              </button>
            </div>
          ))}
        </div>
      )}
      {adding ? (
        <div style={{ marginTop: 8 }}>
          <DatePicker
            label="Erster Urlaubstag"
            value={from}
            min={today}
            max={max}
            onChange={(d) => {
              setFrom(d);
              if (to < d) setTo(d);
            }}
          />
          <DatePicker label="Letzter Urlaubstag" value={to} min={from} max={max} onChange={setTo} />
          <div className="actions">
            <button className="btn" onClick={save} disabled={saving}>
              {saving ? "Speichert…" : "Urlaub speichern"}
            </button>
            <button className="btn text" onClick={() => setAdding(false)}>
              Abbrechen
            </button>
          </div>
        </div>
      ) : (
        <button
          className="btn quiet"
          style={{ marginTop: 8 }}
          onClick={() => {
            setFrom(today);
            setTo(today);
            setAdding(true);
          }}
        >
          Urlaub eintragen
        </button>
      )}
    </>
  );
}
