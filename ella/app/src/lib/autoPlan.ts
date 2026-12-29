// Automatische Dienstplan-Besetzung (Feedback: "Können wir irgendwas bauen,
// das auf Knopfdruck die Dienstplan-Planung macht nach der Rückmeldung der
// Mitarbeiter und möglichst gleich verteilt? Aber ich in den Einstellungen
// vielleicht noch Ausschlüsse festlegen kann?" — "Nein Schichten passt schon.
// Aber wenn jemand natürlich nur an einem Tag ja sagt dann ist klar das es
// nicht passt.").
//
// Reine Funktion ohne React/Supabase, damit sie sich isoliert testen lässt.
// Gleichmäßig heißt: möglichst gleich viele SCHICHTEN pro Person (nicht
// Stunden), aber immer nur im Rahmen der angegebenen Verfügbarkeit — wer nur
// an wenigen Tagen "kann" sagt, bekommt entsprechend wenige, das wird nicht
// erzwungen.
//
// Bewusst nicht-destruktiv: bereits zugewiesene Schichten bleiben unverändert
// (zählen aber für die Fairness mit), veröffentlichte, offene Schichten (z. B.
// nach einer Krankmeldung) werden nicht angefasst, weil dort der "Ich kann
// übernehmen"-Ablauf mit Benachrichtigung greift.

export type ShiftKind = "frueh_kueche" | "frueh_service" | "spaet";

export type PlanEmployee = { id: string; name: string };

export type PlanShift = {
  id: string;
  date: string;
  shift_type: "frueh" | "spaet";
  role_tag: "kueche" | "service" | null;
  start_time: string;
  end_time: string;
  employee_id: string | null;
  status: "draft" | "published";
};

// dow: 0 = Montag .. 6 = Sonntag (wie überall in der App, isoDayOfWeek()).
export type PlanDay = { date: string; dow: number; allowsFrueh: boolean };

export type PlanRequirement = {
  day_of_week: number;
  shift_type: "frueh" | "spaet";
  role_tag: "kueche" | "service" | null;
  required_count: number;
};

export type PlanAvailability = {
  employee_id: string;
  kind: "recurring" | "one_time";
  day_of_week: number | null;
  specific_date: string | null;
  available: boolean;
  from_time: string | null;
  to_time: string | null;
};

export type PlanEitherOr = { employee_id: string; date_a: string; date_b: string };

export type PlanExclusion =
  | { kind: "shift_kind"; employee_id: string; shift_kind: ShiftKind }
  | { kind: "weekday"; employee_id: string; day_of_week: number }
  | { kind: "together"; employee_id: string; other_employee_id: string };

export type PlanInput = {
  employees: PlanEmployee[]; // aktive, nicht-Admin-Mitarbeiter
  days: PlanDay[];
  requirements: PlanRequirement[];
  shifts: PlanShift[];
  availability: PlanAvailability[];
  eitherOrPairs: PlanEitherOr[];
  exclusions: PlanExclusion[];
  vacations: { employee_id: string; start_date: string; end_date: string }[];
};

export type PlannedShift = {
  existingShiftId: string | null; // null = muss neu angelegt werden
  date: string;
  shift_type: "frueh" | "spaet";
  role_tag: "kueche" | "service" | null;
  start_time: string;
  end_time: string;
  employee_id: string;
};

export type OpenSlot = {
  date: string;
  shift_type: "frueh" | "spaet";
  role_tag: "kueche" | "service" | null;
  existingShiftId: string | null;
};

export type PlanResult = {
  planned: PlannedShift[];
  unfilled: OpenSlot[];
  // Schichten je Person nach der Planung (bestehende + neu geplante).
  counts: Record<string, number>;
};

type Slot = {
  key: string;
  existingShiftId: string | null;
  date: string;
  dow: number;
  shift_type: "frueh" | "spaet";
  role_tag: "kueche" | "service" | null;
  start_time: string;
  end_time: string;
};

function timeToMinutes(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + (m || 0);
}

export function shiftKindOf(shift_type: "frueh" | "spaet", role_tag: "kueche" | "service" | null): ShiftKind {
  if (shift_type === "spaet") return "spaet";
  return role_tag === "service" ? "frueh_service" : "frueh_kueche";
}

// Dieselben Standardzeiten wie addShift() in AdminPlanning.tsx.
export function defaultTimes(
  dow: number,
  shift_type: "frueh" | "spaet",
  role_tag: "kueche" | "service" | null
): { start_time: string; end_time: string } {
  if (shift_type === "frueh") return { start_time: role_tag === "service" ? "08:30" : "07:00", end_time: "13:00" };
  return { start_time: dow === 3 || dow === 4 ? "11:30" : "13:00", end_time: "18:00" };
}

export function autoPlan(input: PlanInput): PlanResult {
  const { employees, days, requirements, shifts, availability, eitherOrPairs, exclusions, vacations } = input;
  const dowByDate = new Map(days.map((d) => [d.date, d.dow]));

  // Feste Zuweisungen: jede bereits besetzte Schicht bleibt, wie sie ist.
  const fixed = shifts.filter((s) => s.employee_id && dowByDate.has(s.date));

  // Zu füllende Schichten: bestehende, unbesetzte ENTWÜRFE + fehlende laut
  // Personalbedarf. Veröffentlichte offene Schichten bleiben absichtlich außen
  // vor (s. o.), zählen aber als "vorhanden" für den Personalbedarf.
  const slots: Slot[] = [];
  let newCounter = 0;
  for (const day of days) {
    const dayShifts = shifts.filter((s) => s.date === day.date);
    for (const s of dayShifts) {
      if (!s.employee_id && s.status === "draft") {
        slots.push({
          key: `e:${s.id}`,
          existingShiftId: s.id,
          date: s.date,
          dow: day.dow,
          shift_type: s.shift_type,
          role_tag: s.role_tag,
          start_time: s.start_time,
          end_time: s.end_time
        });
      }
    }
    for (const req of requirements.filter((r) => r.day_of_week === day.dow)) {
      if (req.shift_type === "frueh" && !day.allowsFrueh) continue;
      const existing = dayShifts.filter((s) => s.shift_type === req.shift_type && s.role_tag === req.role_tag).length;
      const missing = Math.max(0, req.required_count - existing);
      for (let i = 0; i < missing; i++) {
        const t = defaultTimes(day.dow, req.shift_type, req.role_tag);
        slots.push({
          key: `n:${newCounter++}`,
          existingShiftId: null,
          date: day.date,
          dow: day.dow,
          shift_type: req.shift_type,
          role_tag: req.role_tag,
          ...t
        });
      }
    }
  }

  // Zuweisungsstand: Slot-Key -> Mitarbeiter. Feste Schichten zählen als
  // Pseudo-Slots (Key "f:<id>"), damit Konflikt- und Fairness-Prüfungen sie
  // gleichbehandeln.
  type Assigned = { date: string; shift_type: "frueh" | "spaet"; employee_id: string };
  const assigned = new Map<string, Assigned>();
  for (const s of fixed) {
    assigned.set(`f:${s.id}`, { date: s.date, shift_type: s.shift_type, employee_id: s.employee_id! });
  }

  const slotAt = new Map(slots.map((s) => [s.key, s]));

  const countOf = (employeeId: string) => {
    let n = 0;
    for (const a of assigned.values()) if (a.employee_id === employeeId) n++;
    return n;
  };

  const availabilityOk = (employeeId: string, slot: Slot): boolean => {
    const entry =
      availability.find((a) => a.employee_id === employeeId && a.kind === "one_time" && a.specific_date === slot.date) ??
      availability.find((a) => a.employee_id === employeeId && a.kind === "recurring" && a.day_of_week === slot.dow);
    if (!entry || !entry.available) return false;
    if (entry.from_time && entry.to_time) {
      const start = timeToMinutes(slot.start_time);
      return start >= timeToMinutes(entry.from_time) && start < timeToMinutes(entry.to_time);
    }
    return true;
  };

  // Entweder/Oder-Paare ersetzen die normale Verfügbarkeit für beide Tage
  // (wie availabilityFor() in AdminPlanning.tsx): "kann", solange die Person
  // nicht schon am anderen Tag des Paares eingeteilt ist.
  const eligible = (employeeId: string, slot: Slot, ignoreKey?: string): boolean => {
    const mine: Assigned[] = [];
    for (const [k, a] of assigned) {
      if (k === ignoreKey) continue;
      if (a.employee_id === employeeId) mine.push(a);
    }
    // Urlaub geht allem vor, auch Entweder/Oder.
    if (vacations.some((v) => v.employee_id === employeeId && v.start_date <= slot.date && slot.date <= v.end_date)) return false;
    // Eine Schicht pro Tag.
    if (mine.some((a) => a.date === slot.date)) return false;

    const pair = eitherOrPairs.find(
      (p) => p.employee_id === employeeId && (p.date_a === slot.date || p.date_b === slot.date)
    );
    if (pair) {
      const other = pair.date_a === slot.date ? pair.date_b : pair.date_a;
      if (mine.some((a) => a.date === other)) return false;
    } else if (!availabilityOk(employeeId, slot)) {
      return false;
    }

    const kind = shiftKindOf(slot.shift_type, slot.role_tag);
    for (const ex of exclusions) {
      if (ex.kind === "shift_kind" && ex.employee_id === employeeId && ex.shift_kind === kind) return false;
      if (ex.kind === "weekday" && ex.employee_id === employeeId && ex.day_of_week === slot.dow) return false;
      if (ex.kind === "together") {
        const partner =
          ex.employee_id === employeeId ? ex.other_employee_id : ex.other_employee_id === employeeId ? ex.employee_id : null;
        if (!partner) continue;
        for (const [k, a] of assigned) {
          if (k === ignoreKey) continue;
          if (a.employee_id === partner && a.date === slot.date && a.shift_type === slot.shift_type) return false;
        }
      }
    }
    return true;
  };

  const candidatesFor = (slot: Slot, ignoreKey?: string) =>
    employees.filter((e) => eligible(e.id, slot, ignoreKey));

  // Greedy: erst die Schicht mit den wenigsten Kandidat:innen (knappste
  // zuerst), darunter die Person mit den bisher wenigsten Schichten; bei
  // Gleichstand die mit den wenigsten verbleibenden Möglichkeiten (wer sonst
  // kaum eingesetzt werden kann, kommt zuerst dran), dann alphabetisch.
  const remaining = new Set(slots.map((s) => s.key));
  const unfilledKeys: string[] = [];
  while (remaining.size > 0) {
    let bestSlot: Slot | null = null;
    let bestCands: PlanEmployee[] = [];
    for (const key of remaining) {
      const slot = slotAt.get(key)!;
      const cands = candidatesFor(slot);
      if (cands.length === 0) {
        remaining.delete(key);
        unfilledKeys.push(key);
        continue;
      }
      if (
        !bestSlot ||
        cands.length < bestCands.length ||
        (cands.length === bestCands.length && slot.date < bestSlot.date)
      ) {
        bestSlot = slot;
        bestCands = cands;
      }
    }
    if (!bestSlot) break;

    const opportunities = (employeeId: string) => {
      let n = 0;
      for (const key of remaining) {
        if (key === bestSlot!.key) continue;
        if (eligible(employeeId, slotAt.get(key)!)) n++;
      }
      return n;
    };
    const chosen = [...bestCands].sort(
      (a, b) =>
        countOf(a.id) - countOf(b.id) ||
        opportunities(a.id) - opportunities(b.id) ||
        a.name.localeCompare(b.name, "de")
    )[0];
    assigned.set(bestSlot.key, { date: bestSlot.date, shift_type: bestSlot.shift_type, employee_id: chosen.id });
    remaining.delete(bestSlot.key);
  }

  // Ausgleichs-Durchlauf: eine neu geplante Schicht von jemandem mit deutlich
  // mehr Schichten auf jemanden mit deutlich weniger verschieben, solange das
  // die Spannweite verringert und alle Regeln eingehalten bleiben.
  for (let iter = 0; iter < 500; iter++) {
    let moved = false;
    const plannedKeys = [...assigned.keys()].filter((k) => k.startsWith("e:") || k.startsWith("n:"));
    plannedKeys.sort((a, b) => countOf(assigned.get(b)!.employee_id) - countOf(assigned.get(a)!.employee_id));
    for (const key of plannedKeys) {
      const slot = slotAt.get(key)!;
      const holder = assigned.get(key)!.employee_id;
      const holderCount = countOf(holder);
      const receivers = employees
        .filter((e) => e.id !== holder && countOf(e.id) <= holderCount - 2 && eligible(e.id, slot, key))
        .sort((a, b) => countOf(a.id) - countOf(b.id) || a.name.localeCompare(b.name, "de"));
      if (receivers.length > 0) {
        assigned.set(key, { date: slot.date, shift_type: slot.shift_type, employee_id: receivers[0].id });
        moved = true;
        break;
      }
    }
    if (!moved) break;
  }

  const planned: PlannedShift[] = [];
  for (const slot of slots) {
    const a = assigned.get(slot.key);
    if (!a) continue;
    planned.push({
      existingShiftId: slot.existingShiftId,
      date: slot.date,
      shift_type: slot.shift_type,
      role_tag: slot.role_tag,
      start_time: slot.start_time,
      end_time: slot.end_time,
      employee_id: a.employee_id
    });
  }
  const unfilled: OpenSlot[] = unfilledKeys.map((k) => {
    const s = slotAt.get(k)!;
    return { date: s.date, shift_type: s.shift_type, role_tag: s.role_tag, existingShiftId: s.existingShiftId };
  });
  const counts: Record<string, number> = {};
  for (const e of employees) counts[e.id] = countOf(e.id);
  return { planned, unfilled, counts };
}
