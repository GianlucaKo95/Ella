import { useEffect, useMemo, useState, type ReactNode } from "react";
import { fetchAppSettings, notifyEmployees, supabase, type Employee } from "../lib/supabase";
import { usePushToggle } from "../lib/push";
import { PushToggleButton } from "../components/PushToggleButton";
import { fmtDayLong, fmtDayShort, fmtRange, joinNames, roleLabel, shiftLabel, typeLabel } from "../lib/format";
import { ClaimRequest, SwapRequest } from "../components/Requests";
import { PeriodNav, Sheet, TimeSelect } from "../components/ui";
import { IconChevronDown, IconClose, IconStar } from "../components/icons";
import { autoPlan, type PlanExclusion, type ShiftKind } from "../lib/autoPlan";
import {
  monthDaysMatching,
  mergeUniqueDates,
  toDateStr,
  parseDateStr,
  daysInMonthCount,
  isoDayOfWeek,
  DAY_NAMES,
  MONTH_NAMES,
  nextMonthStart,
  monthLabel,
  toMonthStr,
  billingPeriod,
  formatDayMonth,
  timeToMinutes,
  addDays,
  addMonths,
  defaultPlanningMonth,
  weekStartOf,
  addWeeks,
  weekDaysMatching,
  weekLabel
} from "../lib/dates";

type EmployeeRow = { id: string; name: string; role: "admin" | "employee"; active: boolean; bake_team_id: string | null };
type SpecialDay = { id: string; date: string; label: string; service_exception: boolean; frueh_exception: boolean };
type AvailabilityRow = {
  employee_id: string;
  kind: "recurring" | "one_time";
  day_of_week: number | null;
  specific_date: string | null;
  available: boolean;
  from_time: string | null;
  to_time: string | null;
  note: string | null;
};
// Mitarbeiter können mehrere solcher Paare anlegen (Verfuegbarkeit.tsx,
// Feedback: "wenn ich für Tag 1 eingeplant werde, kann ich an Tag 2 nicht
// oder wenn ich an Tag 2 eingeplant bin, kann ich an Tag 1 nicht") — reine
// Zusatzinformation für den dezenten Hinweis in availabilityFor(), keine
// harte Sperre.
type EitherOrPair = { employee_id: string; date_a: string; date_b: string };
type StaffingReq = {
  id: string;
  day_of_week: number;
  shift_type: "frueh" | "spaet";
  role_tag: "kueche" | "service" | null;
  required_count: number;
};
type ShiftRow = {
  id: string;
  date: string;
  shift_type: "frueh" | "spaet";
  role_tag: "kueche" | "service" | null;
  start_time: string;
  end_time: string;
  employee_id: string | null;
  status: "draft" | "published";
  sort_order: number;
};
type CakeItem = {
  id: string;
  name: string;
  default_unit: string;
  ingredients: string | null;
  recipe_note: string | null;
  is_favorite: boolean;
};
type CakeRecipeIngredient = {
  id: string;
  cake_item_id: string;
  sort_order: number;
  ingredient: string;
  quantity: number | null;
  unit: string | null;
  note: string | null;
};
type BakeEntryRow = {
  id: string;
  date: string;
  cake_item_id: string;
  quantity: number;
  bake_team_id: string | null;
  status: "draft" | "published";
  category: "kuchen" | "boden";
  // Feedback: "Es gibt vereinzelt Kuchen, die in der Planung ein Notizfeld
  // benötigen. Käse-Sahne-Torte, Blaubeer-Mascarpone (oder anderes Obst) und
  // Veganer Kuchen mit Zimtstreusel" — die Spalte existiert in der DB schon
  // seit Migration 0001, war aber nie an ein Eingabefeld angebunden.
  note: string | null;
};
type BakeTeam = { id: string; name: string };
type PendingSwap = {
  id: string;
  status: "accepted";
  shift_id: string;
  offered_to: string;
  requested_by_employee: { name: string } | null;
  offered_to_employee: { name: string } | null;
  shifts: { date: string; shift_type: "frueh" | "spaet" } | null;
};
// Feedback: "Dort soll dann ein Button hin mit dem ich sagen kann, dass ich
// die Schicht übernehmen kann" — Freiwillige für eine offene (durch
// Krankmeldung freigewordene) Schicht, Migration 0035 (shift_claims).
type PendingClaim = {
  id: string;
  shift_id: string;
  employee_id: string;
  claimant: { name: string } | null;
  shifts: { date: string; shift_type: "frueh" | "spaet" } | null;
};
// Schlankere Neuauflage des in Migration 0031 entfernten Änderungsprotokolls
// (Feedback: "Das Änderungsprotokoll wird auch nur für Schichten gebraucht
// die getauscht werden nicht für Schichten die vom Admin geändert wurden")
// — nur Schichttausch-Bestätigungen, s. confirmSwap().
type SwapLogEntry = { id: string; date: string; change_summary: string; changed_at: string };
type Tab = "schicht" | "back" | "einstellungen";

// Aufklappbarer Abschnitt für den Einstellungen-Tab (war vorher eine einzige
// lange Karte mit allem offen untereinander — Feedback: "unübersichtlich").
// Zugeklappt zeigt jeder Abschnitt Titel + eine kurze Zusammenfassung des
// aktuellen Stands, damit ein Überblick auch ohne Aufklappen möglich ist.
// Gleiches Auf-/Zuklapp-Muster wie die einzelnen Kuchen weiter unten.
function SettingsSection({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="fold">
      <button type="button" className="row" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="grow">
          <span className="strong">{title}</span>
          {subtitle && <span className="sub">{subtitle}</span>}
        </span>
        <IconChevronDown />
      </button>
      {open && <div className="fold-body">{children}</div>}
    </div>
  );
}

export function AdminPlanning({ employee }: { employee: Employee }) {
  const [tab, setTab] = useState<Tab>("schicht");

  // Beim Tab-Wechsel wieder nach oben springen, statt mitten in der neuen
  // Tab-Ansicht stehen zu bleiben, wenn im vorigen Tab weiter unten gescrollt war.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [tab]);

  const [planMonth, setPlanMonth] = useState(() => defaultPlanningMonth(new Date()));
  // Backplanung läuft wochenweise statt über den ganzen Monat — eigener,
  // unabhängiger Navigationszustand (siehe bkDays weiter unten).
  const [planWeek, setPlanWeek] = useState(() => weekStartOf(new Date()));
  const [employees, setEmployees] = useState<EmployeeRow[]>([]);
  const [availability, setAvailability] = useState<AvailabilityRow[]>([]);
  const [eitherOrPairs, setEitherOrPairs] = useState<EitherOrPair[]>([]);
  const [requirements, setRequirements] = useState<StaffingReq[]>([]);
  const [shifts, setShifts] = useState<ShiftRow[]>([]);
  const [cakeItems, setCakeItems] = useState<CakeItem[]>([]);
  const [recipeIngredients, setRecipeIngredients] = useState<CakeRecipeIngredient[]>([]);
  const [expandedCakeIds, setExpandedCakeIds] = useState<Set<string>>(new Set());
  // Entwurf für "Zutat hinzufügen" je Kuchen (nur während der Eingabe gehalten).
  const [newIngredientDraft, setNewIngredientDraft] = useState<
    Record<string, { ingredient: string; quantity: string; unit: string; note: string }>
  >({});
  const [bakeTeamDays, setBakeTeamDays] = useState<{ day_of_week: number; bake_team_id: string }[]>([]);
  const [bakeEntries, setBakeEntries] = useState<BakeEntryRow[]>([]);
  const [bakeTeams, setBakeTeams] = useState<BakeTeam[]>([]);
  const [deadline, setDeadline] = useState<string>("");
  const [submissions, setSubmissions] = useState<{ employee_id: string; submitted_at: string }[]>([]);
  const [billingStartDay, setBillingStartDay] = useState(1);
  // Zuletzt gespeicherte Einstellungen — bestimmen, was tatsächlich geplant wird.
  const [savedServiceDays, setSavedServiceDays] = useState<number[]>([3, 4, 5, 6]);
  const [savedBakeDays, setSavedBakeDays] = useState<number[]>([2, 3, 4]);
  const [savedFruehDays, setSavedFruehDays] = useState<number[]>([5, 6]);
  // Unsaved Entwurf der Checkbox-Auswahl, bis "Tage speichern" geklickt wird.
  const [serviceDays, setServiceDaysState] = useState<number[]>(savedServiceDays);
  const [bakeDays, setBakeDaysState] = useState<number[]>(savedBakeDays);
  const [fruehDays, setFruehDaysState] = useState<number[]>(savedFruehDays);
  const [savingSettings, setSavingSettings] = useState(false);
  // Sondertage (Feiertage, Muttertag, ...): der Admin legt einzelne Tage mit
  // Zusatzöffnung und/oder Zusatz-Frühschicht fest — persistiert, damit sie
  // auch in der Verfügbarkeitsabfrage der Mitarbeiter (Profil) auftauchen,
  // anders als die frühere rein clientseitige "+ Ausnahme: Frühschicht".
  const [specialDays, setSpecialDays] = useState<SpecialDay[]>([]);
  const todaySd = new Date();
  const [sdYear, setSdYear] = useState(todaySd.getFullYear());
  const [sdMonth, setSdMonth] = useState(todaySd.getMonth() + 1);
  const [sdDay, setSdDay] = useState(todaySd.getDate());
  const [sdLabel, setSdLabel] = useState("");
  const [sdServiceException, setSdServiceException] = useState(true);
  const [sdFruehException, setSdFruehException] = useState(false);
  const [newTeamName, setNewTeamName] = useState("");
  const [newCakeName, setNewCakeName] = useState("");
  const [newCakeUnit, setNewCakeUnit] = useState("blech");
  const [newCakeIngredients, setNewCakeIngredients] = useState("");
  const [newCakeRecipe, setNewCakeRecipe] = useState("");
  const [pendingSwaps, setPendingSwaps] = useState<PendingSwap[]>([]);
  const [pendingClaims, setPendingClaims] = useState<PendingClaim[]>([]);
  const [swapLog, setSwapLog] = useState<SwapLogEntry[]>([]);
  // Ausschlüsse für die automatische Besetzung (Migration 0037). `exclusionsMissing`
  // = Tabelle existiert (noch) nicht — dann bleibt die Funktion nutzbar, nur
  // ohne Ausschlüsse, und die Einstellungen weisen auf die fehlende Migration hin.
  const [exclusions, setExclusions] = useState<(PlanExclusion & { id: string })[]>([]);
  const [exclusionsMissing, setExclusionsMissing] = useState(false);
  const [exclEmployee, setExclEmployee] = useState("");
  const [exclType, setExclType] = useState<"shift_kind" | "weekday" | "together">("shift_kind");
  const [exclValue, setExclValue] = useState("");
  const [autoPlanning, setAutoPlanning] = useState(false);
  const [publishWarningAck, setPublishWarningAck] = useState(false);
  const push = usePushToggle(employee.id);
  // Schichtplanung: der ganze Monat steht als Tabelle da (Lücken sofort
  // sichtbar), bearbeitet wird in einem Bogen von unten. Ohne `shiftId` zeigt
  // er den ganzen Tag, mit `shiftId` eine einzelne Schicht.
  const [planSheet, setPlanSheet] = useState<{ date: string; shiftId: string | null } | null>(null);
  // Backplanung: nur ein Tag gleichzeitig aufgeklappt, startet mit heute.
  const [expandedBakeDay, setExpandedBakeDay] = useState<string | null>(() => toDateStr(new Date()));
  const [reminderSending, setReminderSending] = useState(false);
  const [reminderSent, setReminderSent] = useState(false);
  const dayRulesDirty =
    serviceDays.join() !== savedServiceDays.join() ||
    bakeDays.join() !== savedBakeDays.join() ||
    fruehDays.join() !== savedFruehDays.join();

  const nextMonth = nextMonthStart(new Date());
  const nextMonthStr = toMonthStr(nextMonth);
  const previewPeriod = useMemo(() => billingPeriod(new Date(), billingStartDay), [billingStartDay]);

  // Die Planung erfolgt bewusst immer für den ganzen Kalendermonat — unabhängig
  // vom admin-einstellbaren Abrechnungszeitraum, der nur die Stundenanzeige
  // der Mitarbeiter im Kalender betrifft, nicht was geplant werden muss. Welche
  // Wochentage überhaupt Service- bzw. Back-Tage sind, kommt aus den zuletzt
  // GESPEICHERTEN Einstellungen — ein unsaved Toggle ändert die Planung unten
  // erst nach "Tage speichern" (siehe dayRulesDirty-Hinweis im UI). Sondertage
  // mit "zusätzlich geöffnet" ODER "zusätzlich Frühschicht" ergänzen einzelne
  // Zusatztermine unabhängig vom Wochentag (z. B. ein sonst schichtfreier
  // Montag für Muttertag) — auch ein reiner frueh_exception-Sondertag braucht
  // eine Tageskarte, sonst gäbe es dort gar keinen "+ Früh"-Button zum
  // Anlegen der besonderen Schicht.
  const svcDays = useMemo(() => {
    const base = monthDaysMatching(planMonth, savedServiceDays);
    const extra = specialDays
      .filter((sd) => sd.service_exception || sd.frueh_exception)
      .map((sd) => parseDateStr(sd.date))
      .filter((d) => d.getFullYear() === planMonth.getFullYear() && d.getMonth() === planMonth.getMonth());
    return mergeUniqueDates(base, extra);
  }, [planMonth, savedServiceDays, specialDays]);
  // Anders als die Schichtplanung läuft die Backplanung nur wochenweise
  // (Feedback: "gilt immer nur eine Woche und nicht den ganzen Monat") —
  // eigener Wochenzustand statt des gemeinsamen planMonth.
  const bkDays = useMemo(() => weekDaysMatching(planWeek, savedBakeDays), [planWeek, savedBakeDays]);
  const svcDateStrs = svcDays.map(toDateStr);
  const bkDateStrs = bkDays.map(toDateStr);

  // Admins müssen keine Verfügbarkeit abgeben (§9/§11) — für den
  // Verfügbarkeits-Stichtag/Erinnerungen bewusst ausgeklammert. Für die
  // Schicht-Zuweisung (weiter unten) bleiben sie Teil von `employees`, tauchen
  // dort aber gesondert am Ende der Auswahl auf (Notfall-Besetzung).
  const nonAdminEmployees = useMemo(() => employees.filter((e) => e.role !== "admin"), [employees]);
  const adminEmployees = useMemo(() => employees.filter((e) => e.role === "admin"), [employees]);
  // Favoriten (Kuchen-Verwaltung, §8) tauchen im Kuchen-Dropdown der
  // Backplanung zusätzlich oben in einer eigenen Gruppe auf, bleiben aber
  // auch unten in der vollständigen Liste — Feedback: "sollen aber auch
  // weiterhin in der zweiten Gruppe Kuchen weiterhin angezeigt werden."
  const favoriteCakeItems = useMemo(() => cakeItems.filter((c) => c.is_favorite), [cakeItems]);

  // `shifts`/`bake_plan_entries` bekommen bewusst ein explizites `.order(...)`
  // — ohne eigene Sortierung ist die von Postgres zurückgegebene Reihenfolge
  // nicht garantiert stabil und kann sich nach einem UPDATE ändern (Feedback:
  // "wenn ich zwei Schichten hinzugefügt habe und die erste eintrage, rutscht
  // diese dann an die zweite Position"). `shifts.sort_order` startet als reine
  // Anlagereihenfolge, wird aber beim Zuklappen eines Tages einmalig nach
  // Startzeit neu vergeben (`reorderShiftsByStartTime()`), `created_at` bleibt
  // nur als Tiebreaker bei gleichem `sort_order`.
  async function loadAll() {
    const [
      emp,
      avail,
      eitherOr,
      req,
      sh,
      cakes,
      cakeIngr,
      bakes,
      teams,
      teamDays,
      deadlineRes,
      submissionsRes,
      swapsRes,
      claimsRes,
      swapLogRes,
      specialRes
    ] = await Promise.all([
      supabase.from("employees").select("id,name,role,active,bake_team_id").eq("active", true),
      supabase.from("availability_entries").select("*"),
      supabase.from("availability_either_or_pairs").select("employee_id,date_a,date_b"),
      supabase.from("staffing_requirements").select("*"),
      supabase.from("shifts").select("*").in("date", svcDateStrs).order("sort_order").order("created_at"),
      supabase.from("cake_items").select("*").order("name"),
      supabase.from("cake_recipe_ingredients").select("*").order("sort_order"),
      supabase.from("bake_plan_entries").select("*").in("date", bkDateStrs).order("created_at"),
      supabase.from("bake_teams").select("*"),
      supabase.from("bake_team_days").select("*"),
      supabase.from("availability_deadlines").select("deadline").eq("month", nextMonthStr).maybeSingle(),
      supabase.from("availability_submissions").select("employee_id, submitted_at").eq("month", nextMonthStr),
      supabase
        .from("shift_swap_requests")
        .select(
          "id,status,shift_id,offered_to,shifts(date,shift_type),requested_by_employee:requested_by(name),offered_to_employee:offered_to(name)"
        )
        .eq("status", "accepted"),
      supabase
        .from("shift_claims")
        .select("id,shift_id,employee_id,shifts(date,shift_type),claimant:employee_id(name)")
        .eq("status", "pending"),
      supabase
        .from("shift_swap_log")
        .select("id,date,change_summary,changed_at")
        .gte("date", toDateStr(planMonth))
        .lt("date", toDateStr(addMonths(planMonth, 1)))
        .order("changed_at", { ascending: false })
        .limit(50),
      supabase.from("special_days").select("*").order("date")
    ]);
    setEmployees((emp.data as EmployeeRow[]) || []);
    setAvailability((avail.data as AvailabilityRow[]) || []);
    setEitherOrPairs((eitherOr.data as EitherOrPair[]) || []);
    setRequirements((req.data as StaffingReq[]) || []);
    setShifts((sh.data as ShiftRow[]) || []);
    setCakeItems((cakes.data as CakeItem[]) || []);
    setRecipeIngredients((cakeIngr.data as CakeRecipeIngredient[]) || []);
    setBakeEntries((bakes.data as BakeEntryRow[]) || []);
    setBakeTeams((teams.data as BakeTeam[]) || []);
    setBakeTeamDays((teamDays.data as { day_of_week: number; bake_team_id: string }[]) || []);
    setDeadline(deadlineRes.data?.deadline ?? "");
    setSubmissions(submissionsRes.data || []);
    setPendingSwaps((swapsRes.data as unknown as PendingSwap[]) || []);
    setPendingClaims((claimsRes.data as unknown as PendingClaim[]) || []);
    setSwapLog((swapLogRes.data as SwapLogEntry[]) || []);
    setSpecialDays((specialRes.data as SpecialDay[]) || []);
    // Bewusst getrennt von der großen Promise.all oben: fehlt die Tabelle noch
    // (Migration 0037 nicht angewendet), darf das nicht den ganzen Ladevorgang
    // der Planung scheitern lassen.
    const { data: exclData, error: exclError } = await supabase
      .from("planning_exclusions")
      .select("id,kind,employee_id,other_employee_id,shift_kind,day_of_week");
    setExclusionsMissing(!!exclError);
    setExclusions(
      exclError
        ? []
        : ((exclData || []) as {
            id: string;
            kind: "shift_kind" | "weekday" | "together";
            employee_id: string;
            other_employee_id: string | null;
            shift_kind: ShiftKind | null;
            day_of_week: number | null;
          }[]).map((r) =>
            r.kind === "shift_kind"
              ? { id: r.id, kind: "shift_kind" as const, employee_id: r.employee_id, shift_kind: r.shift_kind as ShiftKind }
              : r.kind === "weekday"
              ? { id: r.id, kind: "weekday" as const, employee_id: r.employee_id, day_of_week: r.day_of_week as number }
              : {
                  id: r.id,
                  kind: "together" as const,
                  employee_id: r.employee_id,
                  other_employee_id: r.other_employee_id as string
                }
          )
    );
  }

  async function saveDeadline() {
    if (!deadline) return;
    await supabase
      .from("availability_deadlines")
      .upsert({ month: nextMonthStr, deadline }, { onConflict: "month" });
    loadAll();
  }

  async function saveBillingStartDay(value: number) {
    setSavingSettings(true);
    await supabase.from("app_settings").update({ billing_period_start_day: value }).eq("id", true);
    setBillingStartDay(value);
    setSavingSettings(false);
  }

  function toggleDay(list: number[], setList: (v: number[]) => void, day: number) {
    setList(list.includes(day) ? list.filter((d) => d !== day) : [...list, day].sort((a, b) => a - b));
  }

  async function saveDayRules() {
    if (serviceDays.length === 0 || bakeDays.length === 0) return;
    setSavingSettings(true);
    await supabase
      .from("app_settings")
      .update({ service_days: serviceDays, bake_days: bakeDays, frueh_days: fruehDays })
      .eq("id", true);
    setSavedServiceDays(serviceDays);
    setSavedBakeDays(bakeDays);
    setSavedFruehDays(fruehDays);
    setSavingSettings(false);
  }

  async function addSpecialDay() {
    if (!sdLabel.trim()) return;
    const maxDay = daysInMonthCount(sdYear, sdMonth);
    const dateStr = `${sdYear}-${String(sdMonth).padStart(2, "0")}-${String(Math.min(sdDay, maxDay)).padStart(2, "0")}`;
    await supabase.from("special_days").upsert(
      { date: dateStr, label: sdLabel.trim(), service_exception: sdServiceException, frueh_exception: sdFruehException },
      { onConflict: "date" }
    );
    setSdLabel("");
    loadAll();
  }

  async function deleteSpecialDay(id: string) {
    await supabase.from("special_days").delete().eq("id", id);
    loadAll();
  }

  async function addBakeTeam() {
    if (!newTeamName.trim()) return;
    await supabase.from("bake_teams").insert({ name: newTeamName.trim() });
    setNewTeamName("");
    loadAll();
  }

  async function renameBakeTeam(id: string, name: string) {
    await supabase.from("bake_teams").update({ name }).eq("id", id);
    loadAll();
  }

  async function deleteBakeTeam(id: string) {
    await supabase.from("bake_teams").delete().eq("id", id);
    loadAll();
  }

  async function setEmployeeTeam(employeeId: string, teamId: string | null) {
    await supabase.from("employees").update({ bake_team_id: teamId }).eq("id", employeeId);
    loadAll();
  }

  function toggleCakeExpanded(id: string) {
    setExpandedCakeIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function addCakeItem() {
    if (!newCakeName.trim()) return;
    await supabase.from("cake_items").insert({
      name: newCakeName.trim(),
      default_unit: newCakeUnit.trim() || "stück",
      ingredients: newCakeIngredients.trim() || null,
      recipe_note: newCakeRecipe.trim() || null
    });
    setNewCakeName("");
    setNewCakeUnit("blech");
    setNewCakeIngredients("");
    setNewCakeRecipe("");
    loadAll();
  }

  async function updateCakeItem(id: string, patch: Partial<CakeItem>) {
    await supabase.from("cake_items").update(patch).eq("id", id);
    loadAll();
  }

  async function deleteCakeItem(id: string) {
    const { error } = await supabase.from("cake_items").delete().eq("id", id);
    if (error) {
      alert("Kuchen wird noch in der Backplanung verwendet und kann nicht gelöscht werden.");
      return;
    }
    loadAll();
  }

  function ingredientDraftFor(cakeItemId: string) {
    return newIngredientDraft[cakeItemId] ?? { ingredient: "", quantity: "", unit: "", note: "" };
  }

  async function addRecipeIngredient(cakeItemId: string) {
    const draft = newIngredientDraft[cakeItemId];
    if (!draft?.ingredient.trim()) return;
    const existingCount = recipeIngredients.filter((i) => i.cake_item_id === cakeItemId).length;
    await supabase.from("cake_recipe_ingredients").insert({
      cake_item_id: cakeItemId,
      sort_order: existingCount,
      ingredient: draft.ingredient.trim(),
      quantity: draft.quantity.trim() ? Number(draft.quantity) : null,
      unit: draft.unit.trim() || null,
      note: draft.note.trim() || null
    });
    setNewIngredientDraft((prev) => ({ ...prev, [cakeItemId]: { ingredient: "", quantity: "", unit: "", note: "" } }));
    loadAll();
  }

  async function deleteRecipeIngredient(id: string) {
    await supabase.from("cake_recipe_ingredients").delete().eq("id", id);
    loadAll();
  }

  async function setBakeTeamDay(dayOfWeek: number, teamId: string | null) {
    if (teamId) {
      await supabase.from("bake_team_days").upsert({ day_of_week: dayOfWeek, bake_team_id: teamId }, { onConflict: "day_of_week" });
    } else {
      await supabase.from("bake_team_days").delete().eq("day_of_week", dayOfWeek);
    }
    loadAll();
  }

  // Mindestbesetzung je Wochentag/Schichtart(/Rolle) — bisher nur einmalig als
  // Platzhalter-Werte per Migration (0002_seed.sql) angelegt, ohne dass der
  // Admin sie je im UI sehen oder ändern konnte. role_tag ist bei 'spaet'
  // immer null, und der unique-Constraint (day_of_week, shift_type, role_tag)
  // behandelt zwei NULL-Werte in Postgres nicht als gleich — ein `.upsert()`
  // mit onConflict würde eine zweite 'spaet'-Zeile für denselben Tag also
  // nicht zuverlässig treffen. Stattdessen wie bei setDayAvailability() erst
  // die vorhandene Zeile suchen, dann gezielt UPDATE oder INSERT.
  function requirementCount(dayOfWeek: number, shiftType: "frueh" | "spaet", roleTag: "kueche" | "service" | null): number {
    return (
      requirements.find((r) => r.day_of_week === dayOfWeek && r.shift_type === shiftType && r.role_tag === roleTag)
        ?.required_count ?? 0
    );
  }

  async function setStaffingRequirement(dayOfWeek: number, shiftType: "frueh" | "spaet", roleTag: "kueche" | "service" | null, count: number) {
    const existing = requirements.find(
      (r) => r.day_of_week === dayOfWeek && r.shift_type === shiftType && r.role_tag === roleTag
    );
    if (existing) {
      await supabase.from("staffing_requirements").update({ required_count: count }).eq("id", existing.id);
    } else if (count > 0) {
      await supabase.from("staffing_requirements").insert({
        day_of_week: dayOfWeek,
        shift_type: shiftType,
        role_tag: roleTag,
        required_count: count
      });
    }
    loadAll();
  }

  useEffect(() => {
    fetchAppSettings().then((s) => {
      setBillingStartDay(s.billing_period_start_day);
      setSavedServiceDays(s.service_days);
      setSavedBakeDays(s.bake_days);
      setServiceDaysState(s.service_days);
      setBakeDaysState(s.bake_days);
      setSavedFruehDays(s.frueh_days);
      setFruehDaysState(s.frueh_days);
    });
  }, []);

  async function sendReminder() {
    // Admins müssen keine Verfügbarkeit abgeben (§9/§11) — ohne diesen Filter
    // stünde ein Admin dauerhaft als "ausstehend" da und könnte sich selbst
    // eine Erinnerung schicken.
    const missingIds = employees
      .filter((e) => e.role !== "admin" && !submissions.some((s) => s.employee_id === e.id))
      .map((e) => e.id);
    if (missingIds.length === 0) return;
    setReminderSending(true);
    setReminderSent(false);
    await notifyEmployees(
      missingIds,
      "reminder",
      `Bitte gib deine Verfügbarkeit für ${monthLabel(nextMonth)} ab${deadline ? ` (Stichtag ${new Date(deadline).toLocaleDateString("de-DE")})` : ""}.`
    );
    setReminderSending(false);
    setReminderSent(true);
  }

  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planMonth, planWeek, savedServiceDays, savedBakeDays]);

  // Lücken zwischen Personalbedarf (Einstellungen) und tatsächlich angelegten
  // Schichten. Ohne sie bliebe unsichtbar, dass an einem Tag eine Schicht noch
  // gar nicht angelegt wurde (Feedback: "auf den ersten Blick einsehbar, ob da
  // noch Leute fehlen").
  type SlotKind = { type: "frueh" | "spaet"; role: "kueche" | "service" | null };
  function missingSlots(dateStr: string, { type, role }: SlotKind): number {
    const dow = isoDayOfWeek(parseDateStr(dateStr));
    const required = requirements
      .filter((r) => r.day_of_week === dow && r.shift_type === type && (type === "spaet" || r.role_tag === role))
      .reduce((sum, r) => sum + r.required_count, 0);
    return Math.max(0, required - slotShifts(dateStr, { type, role }).length);
  }

  // Ältere Frühschichten ohne Rolle stehen mit in der Service-Spalte.
  function slotShifts(dateStr: string, { type, role }: SlotKind): ShiftRow[] {
    return shifts.filter(
      (s) =>
        s.date === dateStr &&
        s.shift_type === type &&
        (type === "spaet" || s.role_tag === role || (role === "service" && s.role_tag === null))
    );
  }

  // Vorname reicht in der Tabelle; bei gleichen Vornamen kommt der Anfang des
  // Nachnamens dazu.
  function shortName(id: string): string {
    const name = employees.find((e) => e.id === id)?.name;
    if (!name) return "?";
    const [first, ...rest] = name.trim().split(/\s+/);
    const twin = employees.some((e) => e.id !== id && e.name.trim().split(/\s+/)[0] === first);
    return twin && rest.length > 0 ? `${first} ${rest[rest.length - 1][0]}.` : first;
  }

  function closePlanSheet() {
    if (planSheet) reorderShiftsByStartTime(planSheet.date);
    setPlanSheet(null);
  }

  // shiftStartTime prüft bei gesetztem Zeitfenster (from_time/to_time, "nur
  // Früh"/"nur Spät" aus dem Profil) zusätzlich, ob die konkrete Schicht in
  // dieses Fenster fällt — ohne Fenster (ganztags) zählt die Verfügbarkeit
  // für jede Schicht des Tages.
  function availabilityFor(employeeId: string, date: Date, dateStr: string, shiftStartTime: string): string {
    // Entweder/Oder-Tage (Verfuegbarkeit.tsx, Feedback: "wenn ich für Tag 1
    // eingeplant werde, kann ich an Tag 2 nicht oder wenn ich an Tag 2
    // eingeplant bin, kann ich an Tag 1 nicht") überschreiben die normale
    // Verfügbarkeit für beide Tage des Paares von Anfang an, nicht erst nach
    // einer Zuweisung (Feedback: "es müssen dann aber beide erstmal als Kann
    // Tage angezeigt werden mit dem Zusatz Entweder/Oder-Tag, damit der Admin
    // sich da entscheiden kann") — erst wenn die Person bereits für den
    // *anderen* Tag des Paares eingeteilt ist, kippt dieser Tag auf "kann
    // nicht", weil dann schon entschieden ist, welcher der beiden es wird.
    const pair = eitherOrPairs.find(
      (p) => p.employee_id === employeeId && (p.date_a === dateStr || p.date_b === dateStr)
    );
    if (pair) {
      const otherDate = pair.date_a === dateStr ? pair.date_b : pair.date_a;
      const otherDayTaken = shifts.some((s) => s.employee_id === employeeId && s.date === otherDate);
      return otherDayTaken ? "kann nicht – Entweder/Oder-Tag" : "kann – Entweder/Oder-Tag";
    }
    const dow = isoDayOfWeek(date);
    const entry =
      availability.find((a) => a.employee_id === employeeId && a.kind === "one_time" && a.specific_date === dateStr) ??
      availability.find((a) => a.employee_id === employeeId && a.kind === "recurring" && a.day_of_week === dow);
    if (!entry) return "keine Angabe";
    // Feedback: "Ich bräuchte auch noch bei den Verfügbarkeiten pro Tag ein
    // Notizfeld" — die Notiz wäre für die Zuweisung sonst unsichtbar, deshalb
    // an jedes Ergebnis anhängen statt nur auf der Verfügbarkeit-Seite selbst.
    const noteSuffix = entry.note ? ` – ${entry.note}` : "";
    if (!entry.available) return `kann nicht${noteSuffix}`;
    if (entry.from_time && entry.to_time) {
      const start = timeToMinutes(shiftStartTime);
      const from = timeToMinutes(entry.from_time);
      const to = timeToMinutes(entry.to_time);
      return (start >= from && start < to ? "kann" : "kann nicht") + noteSuffix;
    }
    return `kann${noteSuffix}`;
  }

  async function addShift(date: string, shift_type: "frueh" | "spaet", role_tag: "kueche" | "service" | null) {
    // Donnerstags/freitags beginnt die Spätschicht bereits um 11:30 statt
    // 13:00 (Feedback: "Donnerstags und Freitags beginnen die Spätschichten
    // bereits um 11:30 Uhr. Kannst du das als Default einstellen?") — die
    // Startzeit bleibt danach wie jede andere Schicht frei änderbar.
    const dow = isoDayOfWeek(parseDateStr(date));
    const spaetStart = dow === 3 || dow === 4 ? "11:30" : "13:00";
    // Früh/Küche startet um 07:00, Früh/Service erst um 08:30 (Feedback:
    // "Früh Küche fängt immer um 07:00 Uhr an und Früh Service um 08:30 Uhr").
    const fruehStart = role_tag === "service" ? "08:30" : "07:00";
    const existingCount = shifts.filter((s) => s.date === date).length;
    await supabase.from("shifts").insert({
      date,
      shift_type,
      role_tag,
      start_time: shift_type === "frueh" ? fruehStart : spaetStart,
      end_time: shift_type === "frueh" ? "13:00" : "18:00",
      status: "draft",
      sort_order: existingCount
    });
    loadAll();
  }

  // Reiht die Schichten eines Tages neu nach Startzeit ein (statt weiterhin
  // nach Anlagereihenfolge) — Feedback: "wenn der Tag zugeklappt wird, sollen
  // die Schichten im Hintergrund nach Startzeitpunkt geordnet werden". Läuft
  // bewusst erst beim Schließen des Bogens (nicht laufend während der Bearbeitung), damit
  // eine Schicht nicht mitten im Bearbeiten unter der Maus wegspringt.
  async function reorderShiftsByStartTime(date: string) {
    const sorted = [...shifts.filter((s) => s.date === date)].sort((a, b) => a.start_time.localeCompare(b.start_time));
    await Promise.all(
      sorted.map((s, i) => (s.sort_order === i ? null : supabase.from("shifts").update({ sort_order: i }).eq("id", s.id)))
    );
    loadAll();
  }

  // Feedback: "Ich kann als Admin eine veröffentlichte Backplanung nicht
  // nochmal ändern" (Hinzufügen eines Kuchens an einem bereits
  // veröffentlichten Tag gab keine Rückmeldung) — die Datenbank-Ebene
  // erlaubt das Ändern/Hinzufügen/Löschen auch bei status='published'
  // uneingeschränkt (bereits mit Migration 0029/0031 sichergestellt), ein
  // unerwarteter Fehler hier wäre aber bisher unbemerkt durchgerutscht, noch
  // vor loadAll(). Alle Mutations-Funktionen dieser Seite bekommen deshalb
  // dieselbe try/catch-Absicherung wie publishShiftMonth()/publishBakeWeek().
  async function assignShift(id: string, employee_id: string | null) {
    try {
      const { error } = await supabase.from("shifts").update({ employee_id }).eq("id", id);
      if (error) {
        alert(`Mitarbeiter konnte nicht zugewiesen werden: ${error.message}`);
        return;
      }
      loadAll();
    } catch (e) {
      alert(`Mitarbeiter konnte nicht zugewiesen werden: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // Start-/Endzeit bleiben nach dem Anlegen weiterhin änderbar (Feedback:
  // "auch wenn vorverlegt zusätzlich bearbeitbar") — z. B. wenn eine
  // Frühschicht ausnahmsweise später beginnt.
  async function updateShiftTime(id: string, patch: Partial<Pick<ShiftRow, "start_time" | "end_time">>) {
    try {
      const { error } = await supabase.from("shifts").update(patch).eq("id", id);
      if (error) {
        alert(`Zeit konnte nicht geändert werden: ${error.message}`);
        return;
      }
      loadAll();
    } catch (e) {
      alert(`Zeit konnte nicht geändert werden: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function deleteShift(id: string) {
    try {
      const { error } = await supabase.from("shifts").delete().eq("id", id);
      if (error) {
        alert(`Schicht konnte nicht gelöscht werden: ${error.message}`);
        return;
      }
      loadAll();
    } catch (e) {
      alert(`Schicht konnte nicht gelöscht werden: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function addBakeEntry(date: string) {
    if (cakeItems.length === 0) return;
    try {
      const dow = isoDayOfWeek(parseDateStr(date));
      const defaultTeamId = bakeTeamDays.find((t) => t.day_of_week === dow)?.bake_team_id ?? null;
      const { error } = await supabase.from("bake_plan_entries").insert({
        date,
        cake_item_id: cakeItems[0].id,
        // Default 2 statt 1 — in der Praxis wird fast nie nur ein einzelnes
        // Stück/Blech gebacken (Feedback: "sollte immer direkt bei Menge 2 stehen").
        quantity: 2,
        bake_team_id: defaultTeamId,
        status: "draft"
      });
      if (error) {
        alert(`Kuchen konnte nicht hinzugefügt werden: ${error.message}`);
        return;
      }
      loadAll();
    } catch (e) {
      alert(`Kuchen konnte nicht hinzugefügt werden: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function updateBakeEntry(id: string, patch: Partial<BakeEntryRow>) {
    try {
      const { error } = await supabase.from("bake_plan_entries").update(patch).eq("id", id);
      if (error) {
        alert(`Backeintrag konnte nicht geändert werden: ${error.message}`);
        return;
      }
      loadAll();
    } catch (e) {
      alert(`Backeintrag konnte nicht geändert werden: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function deleteBakeEntry(id: string) {
    try {
      const { error } = await supabase.from("bake_plan_entries").delete().eq("id", id);
      if (error) {
        alert(`Backeintrag konnte nicht gelöscht werden: ${error.message}`);
        return;
      }
      loadAll();
    } catch (e) {
      alert(`Backeintrag konnte nicht gelöscht werden: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // Back-Einträge ohne zugeordnete Truppe — blockieren das Veröffentlichen,
  // bis entweder eine Truppe gewählt wird oder der Admin bewusst überstimmt.
  const unassignedBakeEntries = useMemo(
    () => bakeEntries.filter((b) => b.status === "draft" && !b.bake_team_id),
    [bakeEntries]
  );

  // Kollisions-Warnung: Mitglied einer Back-Truppe ist am selben Tag auch für
  // eine Service-Schicht eingeteilt.
  function collisionsFor(dateStr: string, teamId: string | null): string[] {
    if (!teamId) return [];
    const memberIds = new Set(employees.filter((e) => e.bake_team_id === teamId).map((e) => e.id));
    const dayShifts = shifts.filter((s) => s.date === dateStr && s.employee_id);
    return dayShifts.filter((s) => memberIds.has(s.employee_id as string)).map((s) => {
      const emp = employees.find((e) => e.id === s.employee_id);
      return emp?.name ?? "?";
    });
  }

  // Dienstplan und Backplan werden bewusst unabhängig voneinander
  // veröffentlicht — das eine hat mit dem anderen nichts zu tun.
  async function publishShiftMonth() {
    // Feedback: "Momentan ist es nicht möglich einen Backplan zu erstellen"
    // (Veröffentlichen gab weder eine Fehlermeldung noch sonst eine
    // Rückmeldung) — der bisherige Code fing nur den Supabase-`error` ab,
    // ein unerwarteter Fehler danach (z. B. in notifyEmployees()) hätte die
    // Funktion unbemerkt abbrechen lassen, noch vor dem abschließenden
    // alert(). try/catch um die ganze Funktion macht jeden solchen Fehler
    // jetzt sichtbar statt ihn verschwinden zu lassen.
    try {
      const { data: publishedShifts, error } = await supabase
        .from("shifts")
        .update({ status: "published" })
        .in("date", svcDateStrs)
        .eq("status", "draft")
        .select("employee_id");
      if (error) {
        alert(`Dienstplan konnte nicht veröffentlicht werden: ${error.message}`);
        return;
      }
      const notifyIds = Array.from(
        new Set((publishedShifts || []).map((s) => s.employee_id).filter((id): id is string => !!id))
      );
      // Absichtlich nicht mehr abgewartet (Feedback: "Das Veröffentlichen des
      // Plans dauert bis zu 20 Sekunden bis die Meldung kommt") — die Schichten
      // sind an dieser Stelle bereits veröffentlicht, der eigentliche Versand
      // (Edge Function `send-push`, verschickt Web-Push an jedes Gerät) darf die
      // Bestätigung nicht länger blockieren.
      notifyEmployees(
        notifyIds,
        "shift_published",
        `Dienstplan für ${monthLabel(planMonth)} veröffentlicht`,
        `/kalender?date=${toMonthStr(planMonth)}`
      );
      // Feedback: "Auch das ist still. Ein Pop-Up wäre schon oder einfach eine
      // Meldung das der Plan veröffentlicht wurde." — bislang gab es außer dem
      // Neuladen der Liste keine sichtbare Bestätigung.
      alert(
        publishedShifts.length > 0
          ? `Dienstplan für ${monthLabel(planMonth)} veröffentlicht (${publishedShifts.length} Schicht${publishedShifts.length === 1 ? "" : "en"}).`
          : `Keine offenen Entwürfe für ${monthLabel(planMonth)} zu veröffentlichen.`
      );
      loadAll();
    } catch (e) {
      alert(`Dienstplan konnte nicht veröffentlicht werden: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function publishBakeWeek(force = false) {
    if (!force && unassignedBakeEntries.length > 0) {
      setPublishWarningAck(true);
      return;
    }
    // Feedback: "Momentan ist es nicht möglich einen Backplan zu erstellen"
    // (Veröffentlichen gab weder eine Fehlermeldung noch sonst eine
    // Rückmeldung) — der bisherige Code fing nur den Supabase-`error` ab,
    // ein unerwarteter Fehler danach (z. B. in notifyEmployees()) hätte die
    // Funktion unbemerkt abbrechen lassen, noch vor dem abschließenden
    // alert(). try/catch um die ganze Funktion macht jeden solchen Fehler
    // jetzt sichtbar statt ihn verschwinden zu lassen.
    try {
      const { data: publishedEntries, error } = await supabase
        .from("bake_plan_entries")
        .update({ status: "published" })
        .in("date", bkDateStrs)
        .eq("status", "draft")
        .select("id, bake_team_id");
      if (error) {
        alert(`Backplan konnte nicht veröffentlicht werden: ${error.message}`);
        return;
      }
      // Feedback: "Die Backplanung Benachrichtigung muss noch ergänzt werden"
      // — bisher löste nur das Veröffentlichen des Dienstplans eine
      // Benachrichtigung aus. Zuweisung läuft bei Backeinträgen über die ganze
      // Truppe (bake_team_id), nicht pro Person — Ziel sind deshalb alle
      // Mitglieder jeder betroffenen Truppe. Ein Backeintrag ohne Truppe
      // (bake_team_id null) betrifft niemanden. Backen.tsx hat (anders als der
      // Kalender) keine eigene Wochen-/Monatsnavigation, zeigt immer alle
      // veröffentlichten Termine ab heute — der Link braucht deshalb keinen
      // Datums-Parameter.
      const publishedTeamIds = new Set(
        (publishedEntries || []).map((e) => e.bake_team_id).filter((id): id is string => !!id)
      );
      const notifyIds = employees.filter((e) => e.bake_team_id && publishedTeamIds.has(e.bake_team_id)).map((e) => e.id);
      notifyEmployees(notifyIds, "bake_plan_published", `Backplan für Woche ${weekLabel(planWeek)} veröffentlicht`, "/backen");
      setPublishWarningAck(false);
      alert(
        publishedEntries.length > 0
          ? `Backplan für Woche ${weekLabel(planWeek)} veröffentlicht (${publishedEntries.length} Eintrag${publishedEntries.length === 1 ? "" : "e"}).`
          : `Keine offenen Entwürfe für Woche ${weekLabel(planWeek)} zu veröffentlichen.`
      );
      loadAll();
    } catch (e) {
      alert(`Backplan konnte nicht veröffentlicht werden: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function confirmSwap(swap: PendingSwap) {
    await supabase.from("shifts").update({ employee_id: swap.offered_to }).eq("id", swap.shift_id);
    await supabase.from("shift_swap_requests").update({ status: "confirmed" }).eq("id", swap.id);
    // Nur diese Stelle schreibt ins Schichttausch-Protokoll — eine normale
    // Zuweisung/Zeitänderung durch den Admin (assignShift(), updateShiftTime())
    // bleibt bewusst unprotokolliert (Feedback: "Das Änderungsprotokoll wird
    // auch nur für Schichten gebraucht die getauscht werden nicht für
    // Schichten die vom Admin geändert wurden").
    if (swap.shifts) {
      await supabase.from("shift_swap_log").insert({
        shift_id: swap.shift_id,
        date: swap.shifts.date,
        change_summary: `${swap.requested_by_employee?.name ?? "?"} → ${swap.offered_to_employee?.name ?? "?"} (${
          swap.shifts.shift_type === "frueh" ? "Früh" : "Spät"
        })`
      });
    }
    loadAll();
  }

  async function declineSwap(swapId: string) {
    await supabase.from("shift_swap_requests").update({ status: "declined" }).eq("id", swapId);
    loadAll();
  }

  // Feedback: "Dort soll dann ein Button hin mit dem ich sagen kann, dass
  // ich die Schicht übernehmen kann" — bestätigt wie bei confirmSwap() erst
  // der Admin die tatsächliche Zuweisung. Mehrere Kolleg:innen können sich
  // für dieselbe offene Schicht melden; bei Bestätigung werden die übrigen
  // offenen Meldungen für diese Schicht automatisch zurückgezogen, damit sie
  // nicht als "wartet auf Bestätigung" hängen bleiben.
  async function confirmClaim(claim: PendingClaim) {
    await supabase.from("shifts").update({ employee_id: claim.employee_id }).eq("id", claim.shift_id);
    await supabase
      .from("shift_claims")
      .update({ status: "confirmed", responded_at: new Date().toISOString() })
      .eq("id", claim.id);
    await supabase
      .from("shift_claims")
      .update({ status: "cancelled", responded_at: new Date().toISOString() })
      .eq("shift_id", claim.shift_id)
      .eq("status", "pending");
    loadAll();
  }

  async function declineClaim(claimId: string) {
    await supabase
      .from("shift_claims")
      .update({ status: "declined", responded_at: new Date().toISOString() })
      .eq("id", claimId);
    loadAll();
  }

  // --- Automatische Dienstplan-Besetzung (lib/autoPlan.ts, Migration 0037) ---

  const SHIFT_KIND_LABEL: Record<ShiftKind, string> = {
    frueh_kueche: "Früh, Küche",
    frueh_service: "Früh, Service",
    spaet: "Spät"
  };

  function employeeName(id: string): string {
    return employees.find((e) => e.id === id)?.name ?? "?";
  }

  function describeExclusion(ex: PlanExclusion): string {
    if (ex.kind === "shift_kind") return `${employeeName(ex.employee_id)}: nie ${SHIFT_KIND_LABEL[ex.shift_kind]}`;
    if (ex.kind === "weekday") return `${employeeName(ex.employee_id)}: nie ${DAY_NAMES[ex.day_of_week]}`;
    return `${employeeName(ex.employee_id)} und ${employeeName(ex.other_employee_id)}: nie zusammen in einer Schicht`;
  }

  async function addExclusion() {
    if (!exclEmployee || !exclValue) return;
    try {
      const row: Record<string, string | number> =
        exclType === "shift_kind"
          ? { kind: "shift_kind", employee_id: exclEmployee, shift_kind: exclValue }
          : exclType === "weekday"
          ? { kind: "weekday", employee_id: exclEmployee, day_of_week: Number(exclValue) }
          : { kind: "together", employee_id: exclEmployee, other_employee_id: exclValue };
      const { error } = await supabase.from("planning_exclusions").insert(row);
      if (error) {
        alert(`Ausschluss konnte nicht gespeichert werden: ${error.message}`);
        return;
      }
      setExclValue("");
      loadAll();
    } catch (e) {
      alert(`Ausschluss konnte nicht gespeichert werden: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function deleteExclusion(id: string) {
    try {
      const { error } = await supabase.from("planning_exclusions").delete().eq("id", id);
      if (error) {
        alert(`Ausschluss konnte nicht gelöscht werden: ${error.message}`);
        return;
      }
      loadAll();
    } catch (e) {
      alert(`Ausschluss konnte nicht gelöscht werden: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // Feedback: "Können wir irgendwas bauen, das auf Knopfdruck die
  // Dienstplan-Planung macht nach der Rückmeldung der Mitarbeiter und
  // möglichst gleich verteilt?" — besetzt nur offene ENTWURFS-Schichten und
  // legt fehlende laut Personalbedarf als Entwurf an; bereits zugewiesene
  // Schichten bleiben unangetastet, veröffentlichte offene (z. B. nach einer
  // Krankmeldung) ebenso. Ergebnis ist immer ein Entwurf — erst "Dienstplan
  // veröffentlichen" macht ihn für die Mitarbeiter sichtbar.
  async function autoFillMonth() {
    setAutoPlanning(true);
    try {
      const result = autoPlan({
        employees: nonAdminEmployees.map((e) => ({ id: e.id, name: e.name })),
        days: svcDays.map((d) => {
          const dateStr = toDateStr(d);
          const dow = isoDayOfWeek(d);
          const specialDay = specialDays.find((sd) => sd.date === dateStr);
          return { date: dateStr, dow, allowsFrueh: savedFruehDays.includes(dow) || !!specialDay?.frueh_exception };
        }),
        requirements,
        shifts,
        availability,
        eitherOrPairs,
        exclusions
      });

      if (result.planned.length === 0 && result.unfilled.length === 0) {
        alert(`Für ${monthLabel(planMonth)} gibt es nichts automatisch zu besetzen (keine offenen Entwurfs-Schichten, Personalbedarf bereits gedeckt).`);
        return;
      }

      const newCount = result.planned.filter((p) => !p.existingShiftId).length;
      const distribution = nonAdminEmployees
        .map((e) => `${e.name}: ${result.counts[e.id] ?? 0}`)
        .join(", ");
      const unfilledText =
        result.unfilled.length > 0
          ? `\n\nNicht besetzbar (niemand verfügbar bzw. durch Ausschlüsse gesperrt): ${result.unfilled.length}\n` +
            result.unfilled
              .slice(0, 8)
              .map(
                (u) =>
                  `• ${formatDayMonth(parseDateStr(u.date))} ${
                    shiftLabel(u.shift_type, u.role_tag)
                  }`
              )
              .join("\n") +
            (result.unfilled.length > 8 ? `\n• … und ${result.unfilled.length - 8} weitere` : "")
          : "";
      const ok = confirm(
        `${result.planned.length} Schichten für ${monthLabel(planMonth)} automatisch besetzen` +
          (newCount > 0 ? ` (davon ${newCount} neu angelegt)` : "") +
          `?\n\nBereits zugewiesene Schichten bleiben unverändert, das Ergebnis ist ein Entwurf.\n\nSchichten je Person danach: ${distribution}` +
          unfilledText
      );
      if (!ok) return;

      const perDateCount = new Map<string, number>();
      for (const s of shifts) perDateCount.set(s.date, (perDateCount.get(s.date) ?? 0) + 1);
      const inserts: Record<string, unknown>[] = [];
      const updates: Promise<{ error: { message: string } | null }>[] = [];
      for (const p of result.planned) {
        if (p.existingShiftId) {
          updates.push(
            Promise.resolve(supabase.from("shifts").update({ employee_id: p.employee_id }).eq("id", p.existingShiftId))
          );
        } else {
          const order = perDateCount.get(p.date) ?? 0;
          perDateCount.set(p.date, order + 1);
          inserts.push({
            date: p.date,
            shift_type: p.shift_type,
            role_tag: p.role_tag,
            start_time: p.start_time,
            end_time: p.end_time,
            employee_id: p.employee_id,
            status: "draft",
            sort_order: order
          });
        }
      }
      const results = await Promise.all(updates);
      const failed = results.find((r) => r.error);
      if (failed?.error) {
        alert(`Nicht alle Schichten konnten zugewiesen werden: ${failed.error.message}`);
      }
      if (inserts.length > 0) {
        const { error } = await supabase.from("shifts").insert(inserts);
        if (error) {
          alert(`Neue Schichten konnten nicht angelegt werden: ${error.message}`);
        }
      }
      loadAll();
    } catch (e) {
      alert(`Automatische Besetzung fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setAutoPlanning(false);
    }
  }

  const SLOT_COLUMNS: (SlotKind & { label: string })[] = [
    { type: "frueh", role: "kueche", label: "Küche" },
    { type: "frueh", role: "service", label: "Service" },
    { type: "spaet", role: null, label: "Spät" }
  ];
  const openSlotCount =
    shifts.filter((s) => !s.employee_id).length +
    svcDateStrs.reduce((sum, d) => sum + SLOT_COLUMNS.reduce((n, c) => n + missingSlots(d, c), 0), 0);
  const hasDraft = shifts.some((s) => s.status === "draft");
  const planStatus = shifts.length === 0 ? "Noch keine Schichten angelegt" : hasDraft ? "Entwurf" : "Veröffentlicht";

  const sheetShifts = planSheet ? shifts.filter((s) => s.date === planSheet.date) : [];
  const sheetShift = planSheet?.shiftId ? sheetShifts.find((s) => s.id === planSheet.shiftId) ?? null : null;

  // Personen zur Auswahl: wer kann, steht oben. Admins bleiben am Ende (nur
  // Notfall-Besetzung), unabhängig von ihrer Verfügbarkeit.
  function candidatesFor(shift: ShiftRow) {
    const rank = (a: string) => (a.startsWith("kann nicht") ? 2 : a.startsWith("kann") ? 0 : 1);
    const withAvailability = (list: EmployeeRow[]) =>
      list
        .map((emp) => ({ emp, text: availabilityFor(emp.id, parseDateStr(shift.date), shift.date, shift.start_time) }))
        .sort((a, b) => rank(a.text) - rank(b.text) || a.emp.name.localeCompare(b.emp.name, "de"));
    return [
      ...withAvailability(nonAdminEmployees),
      ...withAvailability(adminEmployees).map((c) => ({ ...c, text: `${c.text}, Admin` }))
    ];
  }

  function planSheetContent() {
    if (!planSheet) return null;
    const { date } = planSheet;
    const dow = isoDayOfWeek(parseDateStr(date));
    const specialDay = specialDays.find((sd) => sd.date === date);

    if (sheetShift) {
      return (
        <Sheet
          title={fmtDayLong(date)}
          subtitle={shiftLabel(sheetShift.shift_type, sheetShift.role_tag)}
          onClose={closePlanSheet}
        >
          <div className="time-range">
            <TimeSelect label="Von" value={sheetShift.start_time} onChange={(v) => updateShiftTime(sheetShift.id, { start_time: v })} />
            <TimeSelect label="Bis" value={sheetShift.end_time} onChange={(v) => updateShiftTime(sheetShift.id, { end_time: v })} />
          </div>
          <h3>Wer übernimmt?</h3>
          <div className="list">
            {candidatesFor(sheetShift).map(({ emp, text }) => {
              const selected = sheetShift.employee_id === emp.id;
              const cannot = text.startsWith("kann nicht");
              return (
                <button
                  key={emp.id}
                  className="row"
                  aria-pressed={selected}
                  onClick={() => {
                    if (!selected) assignShift(sheetShift.id, emp.id);
                    closePlanSheet();
                  }}
                >
                  <span className="grow">
                    <span className={selected ? "strong" : cannot ? "soft" : ""}>{emp.name}</span>
                    <span className={cannot ? "sub alert" : "sub"}>{text}</span>
                  </span>
                  {selected && <span className="end strong" style={{ color: "var(--accent)" }}>Eingeteilt</span>}
                </button>
              );
            })}
          </div>
          <div className="actions" style={{ marginTop: 16 }}>
            {sheetShift.employee_id && (
              <button className="btn quiet" onClick={() => assignShift(sheetShift.id, null)}>
                Wieder freigeben
              </button>
            )}
            <button
              className="btn text danger"
              onClick={() => {
                const who = sheetShift.employee_id ? ` von ${employeeName(sheetShift.employee_id)}` : "";
                if (!confirm(`Schicht${who} am ${fmtDayLong(date)} löschen?`)) return;
                deleteShift(sheetShift.id);
                setPlanSheet({ date, shiftId: null });
              }}
            >
              Schicht löschen
            </button>
          </div>
        </Sheet>
      );
    }

    const needs = requirements.filter((r) => r.day_of_week === dow && r.required_count > 0);
    return (
      <Sheet
        title={fmtDayLong(date)}
        subtitle={
          <>
            {specialDay && <span className="sub">{specialDay.label}</span>}
            {needs.length > 0 &&
              `Bedarf: ${joinNames(needs.map((r) => `${r.required_count} ${r.role_tag ? roleLabel(r.role_tag) : typeLabel(r.shift_type)}`))}`}
          </>
        }
        onClose={closePlanSheet}
      >
        {sheetShifts.length === 0 && <p className="empty">Noch keine Schichten</p>}
        <div className="list">
          {sheetShifts.map((s) => (
            <button key={s.id} className="row" onClick={() => setPlanSheet({ date, shiftId: s.id })}>
              <span className="grow">
                {s.employee_id ? employeeName(s.employee_id) : <span className="strong alert">Offen</span>}
                <span className="sub">{shiftLabel(s.shift_type, s.role_tag)}</span>
              </span>
              <span className="end">{fmtRange(s.start_time, s.end_time)}</span>
            </button>
          ))}
        </div>
        <span className="label" style={{ marginTop: 16 }}>
          Schicht hinzufügen
        </span>
        <div className="actions">
          {(savedFruehDays.includes(dow) || specialDay?.frueh_exception) && (
            <>
              <button className="btn quiet" onClick={() => addShift(date, "frueh", "kueche")}>
                Früh, Küche
              </button>
              <button className="btn quiet" onClick={() => addShift(date, "frueh", "service")}>
                Früh, Service
              </button>
            </>
          )}
          <button className="btn quiet" onClick={() => addShift(date, "spaet", null)}>
            Spät
          </button>
        </div>
      </Sheet>
    );
  }

  return (
    <div>
      <div className="segmented">
        <button type="button" className={tab === "schicht" ? "on" : ""} aria-pressed={tab === "schicht"} onClick={() => setTab("schicht")}>
          Dienstplan
        </button>
        <button type="button" className={tab === "back" ? "on" : ""} aria-pressed={tab === "back"} onClick={() => setTab("back")}>
          Backplan
        </button>
        <button
          type="button"
          className={tab === "einstellungen" ? "on" : ""}
          aria-pressed={tab === "einstellungen"}
          onClick={() => setTab("einstellungen")}
        >
          Einstellungen
        </button>
      </div>

      {tab === "schicht" && (
        <>
          <div className="page-head">
            <PeriodNav
              title={monthLabel(planMonth)}
              onPrev={() => setPlanMonth((m) => addMonths(m, -1))}
              onNext={() => setPlanMonth((m) => addMonths(m, 1))}
              onToday={() => setPlanMonth(defaultPlanningMonth(new Date()))}
            />
            <p>
              {planStatus}
              {openSlotCount > 0 && `, ${openSlotCount} ${openSlotCount === 1 ? "Schicht ist" : "Schichten sind"} noch offen`}
            </p>
          </div>
          <div className="actions">
            <button className="btn" onClick={publishShiftMonth} disabled={!hasDraft}>
              Veröffentlichen
            </button>
            <button className="btn quiet" onClick={autoFillMonth} disabled={autoPlanning}>
              {autoPlanning ? "Plane…" : "Automatisch besetzen"}
            </button>
          </div>
          <p className="hint" style={{ margin: "8px 0 20px" }}>
            Automatisch besetzen füllt offene Schichten nach Verfügbarkeit, möglichst gleich verteilt. Bestehende
            Zuweisungen bleiben, das Ergebnis ist ein Entwurf.
          </p>

          {pendingSwaps.length > 0 && (
            <section className="section" style={{ marginBottom: 24 }}>
              <h2>Schichttausch bestätigen</h2>
              {pendingSwaps.map((s) => (
                <SwapRequest key={s.id} swap={s} onConfirm={() => confirmSwap(s)} onDecline={() => declineSwap(s.id)} />
              ))}
            </section>
          )}

          {pendingClaims.length > 0 && (
            <section className="section" style={{ marginBottom: 24 }}>
              <h2>Freiwillige für offene Schichten</h2>
              {pendingClaims.map((c) => (
                <ClaimRequest key={c.id} claim={c} onConfirm={() => confirmClaim(c)} onDecline={() => declineClaim(c.id)} />
              ))}
            </section>
          )}

          <table className="plan">
            <thead>
              <tr>
                <th>Tag</th>
                {SLOT_COLUMNS.map((c) => (
                  <th key={c.label}>{c.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {svcDays.map((d, i) => {
                const dateStr = svcDateStrs[i];
                const specialDay = specialDays.find((sd) => sd.date === dateStr);
                return (
                  <tr key={dateStr}>
                    <td>
                      <button
                        className={specialDay ? "plan-day special" : "plan-day"}
                        onClick={() => setPlanSheet({ date: dateStr, shiftId: null })}
                        aria-label={`${fmtDayLong(d)}${specialDay ? `, ${specialDay.label}` : ""}, Tag bearbeiten`}
                      >
                        {DAY_NAMES[isoDayOfWeek(d)].slice(0, 2)} {d.getDate()}
                      </button>
                    </td>
                    {SLOT_COLUMNS.map((c) => (
                      <td key={c.label}>
                        <div className={c.type === "spaet" ? "slots two" : "slots"}>
                          {slotShifts(dateStr, c).map((s) => (
                            <button
                              key={s.id}
                              className={s.employee_id ? "slot" : "slot open"}
                              onClick={() => setPlanSheet({ date: dateStr, shiftId: s.id })}
                              aria-label={`${s.employee_id ? employeeName(s.employee_id) : "Offen"}, ${c.label}, ${fmtRange(s.start_time, s.end_time)}`}
                            >
                              {s.employee_id ? shortName(s.employee_id) : "Offen"}
                            </button>
                          ))}
                          {Array.from({ length: missingSlots(dateStr, c) }, (_, n) => (
                            <button
                              key={n}
                              className="slot missing"
                              onClick={() => addShift(dateStr, c.type, c.role)}
                              aria-label={`${c.label} am ${fmtDayLong(d)} fehlt, Schicht anlegen`}
                            >
                              Fehlt
                            </button>
                          ))}
                        </div>
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="hint" style={{ marginTop: 12 }}>
            Tippe auf einen Namen, um Person oder Zeit zu ändern, und auf den Tag, um Schichten hinzuzufügen. „Fehlt“ legt
            eine laut Personalbedarf nötige Schicht an. Gelb unterstrichen sind Sondertage.
          </p>

          {swapLog.length > 0 && (
            <section className="section">
              <h2>Bestätigte Tausche</h2>
              <div className="list">
                {swapLog.map((a) => (
                  <div className="row" key={a.id}>
                    <span className="day">{fmtDayShort(a.date)}</span>
                    <span className="grow">
                      {a.change_summary}
                      <span className="sub">
                        bestätigt {fmtDayShort(new Date(a.changed_at))}{" "}
                        {new Date(a.changed_at).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}
                      </span>
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
          {planSheetContent()}
        </>
      )}

      {tab === "back" && (
        <>
          <div className="page-head">
            <PeriodNav
              title={`${formatDayMonth(planWeek)}–${formatDayMonth(addDays(planWeek, 6))}`}
              onPrev={() => setPlanWeek((w) => addWeeks(w, -1))}
              onNext={() => setPlanWeek((w) => addWeeks(w, 1))}
              onToday={() => setPlanWeek(weekStartOf(new Date()))}
            />
            <p>
              {bakeEntries.length === 0
                ? "Noch keine Kuchen eingeplant"
                : `${bakeEntries.some((b) => b.status === "draft") ? "Entwurf" : "Veröffentlicht"}, ${bakeEntries.length} Kuchen`}
            </p>
          </div>
          {unassignedBakeEntries.length > 0 && publishWarningAck ? (
            <div className="card" style={{ marginBottom: 20 }}>
              <p>
                {unassignedBakeEntries.length === 1
                  ? "Ein Kuchen hat noch keine Truppe."
                  : `${unassignedBakeEntries.length} Kuchen haben noch keine Truppe.`}{" "}
                Trotzdem veröffentlichen?
              </p>
              <div className="actions">
                <button className="btn" onClick={() => publishBakeWeek(true)}>
                  Trotzdem veröffentlichen
                </button>
                <button className="btn text" onClick={() => setPublishWarningAck(false)}>
                  Abbrechen
                </button>
              </div>
            </div>
          ) : (
            <button
              className="btn"
              disabled={!bakeEntries.some((b) => b.status === "draft")}
              style={{ marginBottom: 20 }}
              onClick={() => {
                if (unassignedBakeEntries.length > 0) setPublishWarningAck(true);
                else publishBakeWeek();
              }}
            >
              Veröffentlichen
            </button>
          )}
          <div className="stack-list">
            {bkDays.map((d, i) => {
              const dateStr = bkDateStrs[i];
              const dayEntries = bakeEntries.filter((b) => b.date === dateStr);
              const expanded = expandedBakeDay === dateStr;
              const missingTeamCount = dayEntries.filter((b) => !b.bake_team_id).length;
              return (
                <div className="fold" key={dateStr}>
                  <button
                    type="button"
                    className="row"
                    aria-expanded={expanded}
                    onClick={() => setExpandedBakeDay((prev) => (prev === dateStr ? null : dateStr))}
                  >
                    <span className="grow">
                      <span className="strong">{fmtDayLong(d)}</span>
                      <span className="sub">
                        {dayEntries.length === 0 ? "Keine Kuchen" : `${dayEntries.length} Kuchen`}
                        {missingTeamCount > 0 && <span className="alert">, {missingTeamCount} ohne Truppe</span>}
                      </span>
                    </span>
                    <IconChevronDown />
                  </button>
                  {expanded && (
                    <div className="fold-body">
                      {dayEntries.map((b) => {
                        const collisions = collisionsFor(dateStr, b.bake_team_id);
                        return (
                          <div className="block" key={b.id}>
                            <div className="fields">
                              <label className="field wide">
                                <span className="label">Kuchen</span>
                                <select value={b.cake_item_id} onChange={(e) => updateBakeEntry(b.id, { cake_item_id: e.target.value })}>
                                  {favoriteCakeItems.length > 0 && (
                                    <optgroup label="Favoriten">
                                      {favoriteCakeItems.map((c) => (
                                        <option key={c.id} value={c.id}>
                                          {c.name}
                                        </option>
                                      ))}
                                    </optgroup>
                                  )}
                                  <optgroup label="Kuchen">
                                    {cakeItems.map((c) => (
                                      <option key={c.id} value={c.id}>
                                        {c.name}
                                      </option>
                                    ))}
                                  </optgroup>
                                </select>
                              </label>
                              <label className="field">
                                <span className="label">
                                  Menge ({cakeItems.find((c) => c.id === b.cake_item_id)?.default_unit ?? "Stück"})
                                </span>
                                <input
                                  type="number"
                                  inputMode="numeric"
                                  value={b.quantity}
                                  min={1}
                                  onChange={(e) => updateBakeEntry(b.id, { quantity: Number(e.target.value) })}
                                />
                              </label>
                              <label className="field">
                                <span className="label">Kategorie</span>
                                <select
                                  value={b.category}
                                  onChange={(e) => updateBakeEntry(b.id, { category: e.target.value as "kuchen" | "boden" })}
                                >
                                  <option value="kuchen">Kuchen</option>
                                  <option value="boden">Böden</option>
                                </select>
                              </label>
                              <label className="field wide">
                                <span className="label">Truppe</span>
                                <select
                                  value={b.bake_team_id ?? ""}
                                  onChange={(e) => updateBakeEntry(b.id, { bake_team_id: e.target.value || null })}
                                >
                                  <option value="">Noch keine Truppe</option>
                                  {bakeTeams.map((t) => (
                                    <option key={t.id} value={t.id}>
                                      {t.name}
                                    </option>
                                  ))}
                                </select>
                                {collisions.length > 0 && (
                                  <span className="sub alert">{joinNames(collisions)}: an dem Tag auch im Dienstplan</span>
                                )}
                              </label>
                              <label className="field wide">
                                <span className="label">Notiz</span>
                                {/* Speichert beim Verlassen des Feldes statt bei jedem Buchstaben. */}
                                <input
                                  key={b.note ?? ""}
                                  type="text"
                                  placeholder="z. B. Sorte"
                                  defaultValue={b.note ?? ""}
                                  onBlur={(e) => e.target.value !== (b.note ?? "") && updateBakeEntry(b.id, { note: e.target.value || null })}
                                />
                              </label>
                            </div>
                            <button className="btn text danger flush" onClick={() => confirm(`${cakeItems.find((c) => c.id === b.cake_item_id)?.name ?? "Kuchen"} am ${fmtDayLong(d)} entfernen?`) && deleteBakeEntry(b.id)}>
                              Kuchen entfernen
                            </button>
                          </div>
                        );
                      })}
                      <button className="btn quiet" style={{ marginTop: 8 }} onClick={() => addBakeEntry(dateStr)}>
                        Kuchen hinzufügen
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {tab === "einstellungen" && (
        <div className="stack-list">
          <SettingsSection
            title="Benachrichtigungen"
            subtitle={
              push.state === "subscribed"
                ? "Auf diesem Gerät aktiv"
                : push.state === "unsupported"
                ? "Von diesem Browser nicht unterstützt"
                : push.state === "denied"
                ? "Vom Browser gesperrt"
                : "Auf diesem Gerät nicht aktiviert"
            }
          >
            <p className="hint" style={{ marginTop: 0 }}>
              Meldet sich auf diesem Gerät, wenn ein Schichttausch auf Bestätigung wartet oder jemand seine
              Verfügbarkeit eingereicht hat, auch bei geschlossener App.
            </p>
            <PushToggleButton state={push.state} busy={push.busy} error={push.error} onToggle={push.toggle} />
          </SettingsSection>

          <SettingsSection
            title="Abrechnungszeitraum"
            subtitle={`Beginnt am ${billingStartDay}., aktuell ${formatDayMonth(previewPeriod.start)}–${formatDayMonth(previewPeriod.end)}`}
          >
            <div className="field">
              <span className="label">Beginnt am Tag des Monats (1 bis 28)</span>
              <div className="actions">
                <input
                  type="number"
                  min={1}
                  max={28}
                  className="w-num"
                  value={billingStartDay}
                  onChange={(e) => setBillingStartDay(Number(e.target.value))}
                />
                <button
                  className="btn quiet"
                  disabled={savingSettings}
                  onClick={() => saveBillingStartDay(billingStartDay)}
                >
                  Speichern
                </button>
              </div>
              <p className="hint">
                Gilt für Stundenzettel und die voraussichtlichen Stunden im Kalender. 1 ist der normale Kalendermonat.
              </p>
            </div>
          </SettingsSection>

          <SettingsSection
            title="Öffnungs- und Back-Tage"
            subtitle={`Service: ${savedServiceDays.map((d) => DAY_NAMES[d].slice(0, 2)).join(", ")}. Backen: ${savedBakeDays.map((d) => DAY_NAMES[d].slice(0, 2)).join(", ")}. Früh: ${savedFruehDays.length > 0 ? savedFruehDays.map((d) => DAY_NAMES[d].slice(0, 2)).join(", ") : "nie"}`}
          >
            <div className="field">
              <span className="label">Café geöffnet (Dienstplan)</span>
              <div className="choices days">
                {DAY_NAMES.map((name, idx) => (
                  <button
                    key={name}
                    type="button"
                    className={serviceDays.includes(idx) ? "on" : ""} aria-pressed={serviceDays.includes(idx)}
                    onClick={() => toggleDay(serviceDays, setServiceDaysState, idx)}
                  >
                    {name.slice(0, 2)}
                  </button>
                ))}
              </div>
            </div>

            <div className="field">
              <span className="label">Backtage (Backplan)</span>
              <div className="choices days">
                {DAY_NAMES.map((name, idx) => (
                  <button
                    key={name}
                    type="button"
                    className={bakeDays.includes(idx) ? "on" : ""} aria-pressed={bakeDays.includes(idx)}
                    onClick={() => toggleDay(bakeDays, setBakeDaysState, idx)}
                  >
                    {name.slice(0, 2)}
                  </button>
                ))}
              </div>
            </div>

            <div className="field">
              <span className="label">Feste Truppe je Backtag (optional)</span>
              <p className="hint" style={{ marginTop: 0 }}>
                Wird bei neuen Kuchen an diesem Wochentag automatisch vorausgewählt.
              </p>
              {savedBakeDays.map((dow) => (
                <div key={dow} className="actions" style={{ marginTop: 8, flexWrap: "nowrap" }}>
                  <span style={{ width: 96, flex: "none" }}>{DAY_NAMES[dow]}</span>
                  <select
                    className="grow"
                    aria-label={`Truppe am ${DAY_NAMES[dow]}`}
                    value={bakeTeamDays.find((t) => t.day_of_week === dow)?.bake_team_id ?? ""}
                    onChange={(e) => setBakeTeamDay(dow, e.target.value || null)}
                  >
                    <option value="">jedes Mal wählen</option>
                    {bakeTeams.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>

            <div className="field">
              <span className="label">Tage mit Frühschicht</span>
              <div className="choices days">
                {DAY_NAMES.map((name, idx) => (
                  <button
                    key={name}
                    type="button"
                    className={fruehDays.includes(idx) ? "on" : ""} aria-pressed={fruehDays.includes(idx)}
                    onClick={() => toggleDay(fruehDays, setFruehDaysState, idx)}
                  >
                    {name.slice(0, 2)}
                  </button>
                ))}
              </div>
              <p className="hint">
                Einzelne Ausnahmen wie Feiertage legst du weiter unten bei „Sondertage“ an.
              </p>
            </div>

            {(serviceDays.length === 0 || bakeDays.length === 0) && (
              <p className="hint warn">Öffnungs- und Backtage brauchen mindestens einen Tag.</p>
            )}
            {dayRulesDirty && serviceDays.length > 0 && bakeDays.length > 0 && (
              <p className="hint warn">Noch nicht gespeichert, die Planung nutzt weiter die alten Tage.</p>
            )}
            <button
              className="btn"
              disabled={savingSettings || serviceDays.length === 0 || bakeDays.length === 0 || !dayRulesDirty}
              onClick={saveDayRules}
            >
              Tage speichern
            </button>
          </SettingsSection>

          <SettingsSection title="Personalbedarf" subtitle="Mindestbesetzung je Wochentag">
            <p className="hint" style={{ marginTop: 0 }}>
              So viele Personen brauchst du mindestens. Lücken erscheinen im Dienstplan als „Fehlt“.
            </p>
            {savedServiceDays.map((dow) => (
              <div className="block" key={dow}>
                <h3 style={{ marginBottom: 8 }}>{DAY_NAMES[dow]}</h3>
                <div className="fields" style={{ gridTemplateColumns: "1fr 1fr 1fr", marginBottom: 0 }}>
                  {SLOT_COLUMNS.map((c) => (
                    <label className="field" key={c.label}>
                      <span className="label">{shiftLabel(c.type, c.role)}</span>
                      <input
                        type="number"
                        inputMode="numeric"
                        min={0}
                        value={requirementCount(dow, c.type, c.role)}
                        onChange={(e) => setStaffingRequirement(dow, c.type, c.role, Math.max(0, Number(e.target.value)))}
                      />
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </SettingsSection>

          <SettingsSection
            title="Ausschlüsse beim automatischen Besetzen"
            subtitle={exclusionsMissing ? "Migration 0037 fehlt noch" : `${exclusions.length} Regel${exclusions.length === 1 ? "" : "n"}`}
          >
            <p className="hint" style={{ marginTop: 0 }}>
              Die Verfügbarkeit wird immer beachtet. Hier legst du fest, was darüber hinaus nie automatisch
              vergeben wird. Von Hand kannst du weiterhin alles zuweisen.
            </p>
            {exclusionsMissing ? (
              <p className="hint warn">
                Die Tabelle <code>planning_exclusions</code> existiert noch nicht. Bitte die Migration{" "}
                <code>0037_planning_exclusions.sql</code> in Supabase ausführen. Bis dahin plant die
                Automatik ohne Ausschlüsse.
              </p>
            ) : (
              <>
                {exclusions.length === 0 && <p className="empty">Noch keine Ausschlüsse</p>}
                {exclusions.map((ex) => (
                  <div className="row" key={ex.id}>
                    <span className="grow">{describeExclusion(ex)}</span>
                    <button className="icon-btn" onClick={() => deleteExclusion(ex.id)} aria-label="Ausschluss löschen">
                      <IconClose />
                    </button>
                  </div>
                ))}
                <div style={{ marginTop: 16 }}>
                  <label className="field">
                    <span className="label">Person</span>
                    <select value={exclEmployee} onChange={(e) => setExclEmployee(e.target.value)}>
                      <option value="">Bitte wählen</option>
                      {nonAdminEmployees.map((emp) => (
                        <option key={emp.id} value={emp.id}>
                          {emp.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span className="label">Regel</span>
                    <select
                      value={exclType}
                      onChange={(e) => {
                        setExclType(e.target.value as "shift_kind" | "weekday" | "together");
                        setExclValue("");
                      }}
                    >
                      <option value="shift_kind">nie in dieser Schichtart</option>
                      <option value="weekday">nie an diesem Wochentag</option>
                      <option value="together">nie zusammen mit</option>
                    </select>
                  </label>
                  <label className="field">
                    <span className="label">{exclType === "together" ? "Andere Person" : exclType === "weekday" ? "Wochentag" : "Schichtart"}</span>
                    <select value={exclValue} onChange={(e) => setExclValue(e.target.value)}>
                      <option value="">Bitte wählen</option>
                      {exclType === "shift_kind" &&
                        (Object.keys(SHIFT_KIND_LABEL) as ShiftKind[]).map((k) => (
                          <option key={k} value={k}>
                            {SHIFT_KIND_LABEL[k]}
                          </option>
                        ))}
                      {exclType === "weekday" &&
                        savedServiceDays.map((dow) => (
                          <option key={dow} value={dow}>
                            {DAY_NAMES[dow]}
                          </option>
                        ))}
                      {exclType === "together" &&
                        nonAdminEmployees
                          .filter((emp) => emp.id !== exclEmployee)
                          .map((emp) => (
                            <option key={emp.id} value={emp.id}>
                              {emp.name}
                            </option>
                          ))}
                    </select>
                  </label>
                  <button className="btn quiet" disabled={!exclEmployee || !exclValue} onClick={addExclusion}>
                    Regel hinzufügen
                  </button>
                </div>
              </>
            )}
          </SettingsSection>

          <SettingsSection
            title="Sondertage"
            subtitle={specialDays.length === 0 ? "Keine angelegt" : `${specialDays.length} Termin${specialDays.length === 1 ? "" : "e"}`}
          >
            <p className="hint" style={{ marginTop: 0 }}>
              Feiertage, Muttertag und Ähnliches. Der Tag erscheint automatisch im Dienstplan und in der
              Verfügbarkeitsabfrage.
            </p>
            <div className="fields" style={{ gridTemplateColumns: "72px 1fr 92px", gap: 8 }}>
              <select aria-label="Tag" value={sdDay} onChange={(e) => setSdDay(Number(e.target.value))}>
                {Array.from({ length: daysInMonthCount(sdYear, sdMonth) }, (_, i) => i + 1).map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
              <select aria-label="Monat" value={sdMonth} onChange={(e) => setSdMonth(Number(e.target.value))}>
                {MONTH_NAMES.map((name, idx) => (
                  <option key={name} value={idx + 1}>
                    {name}
                  </option>
                ))}
              </select>
              <select aria-label="Jahr" value={sdYear} onChange={(e) => setSdYear(Number(e.target.value))}>
                {[todaySd.getFullYear(), todaySd.getFullYear() + 1].map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
              <input
                aria-label="Bezeichnung des Sondertags"
                placeholder="Bezeichnung, z. B. Muttertag"
                className="wide"
                value={sdLabel}
                onChange={(e) => setSdLabel(e.target.value)}
              />
            </div>
            <label className="check">
              <input
                type="checkbox"
                checked={sdServiceException}
                onChange={(e) => setSdServiceException(e.target.checked)}
              />
              Café zusätzlich geöffnet
            </label>
            <label className="check">
              <input type="checkbox" checked={sdFruehException} onChange={(e) => setSdFruehException(e.target.checked)} />
              Zusätzlich Frühschicht
            </label>
            <button className="btn quiet" style={{ marginTop: 8 }} onClick={addSpecialDay} disabled={!sdLabel.trim()}>
              Sondertag hinzufügen
            </button>
            <div className="list" style={{ marginTop: 16 }}>
              {specialDays.map((sd) => (
                <div className="row" key={sd.id}>
                  <span className="grow">
                    {sd.label}
                    <span className="sub">
                      {fmtDayLong(sd.date)} {sd.date.slice(0, 4)}
                      {sd.service_exception && ", geöffnet"}
                      {sd.frueh_exception && ", mit Frühschicht"}
                    </span>
                  </span>
                  <button className="icon-btn" onClick={() => confirm(`${sd.label} entfernen?`) && deleteSpecialDay(sd.id)} aria-label={`${sd.label} entfernen`}>
                    <IconClose />
                  </button>
                </div>
              ))}
            </div>
          </SettingsSection>

          <SettingsSection
            title="Back-Truppen"
            subtitle={bakeTeams.length === 0 ? "Keine angelegt" : `${bakeTeams.length} Truppe${bakeTeams.length === 1 ? "" : "n"}`}
          >
            {bakeTeams.map((t) => {
              const members = employees.filter((e) => e.bake_team_id === t.id);
              const candidates = employees.filter((e) => e.bake_team_id !== t.id);
              return (
                <div className="block" key={t.id}>
                  <div className="actions" style={{ flexWrap: "nowrap" }}>
                    <input
                      className="grow"
                      aria-label="Name der Truppe"
                      defaultValue={t.name}
                      onBlur={(e) => e.target.value.trim() && e.target.value !== t.name && renameBakeTeam(t.id, e.target.value.trim())}
                    />
                    <button className="icon-btn" onClick={() => confirm(`${t.name} löschen?`) && deleteBakeTeam(t.id)} aria-label={`${t.name} löschen`}>
                      <IconClose />
                    </button>
                  </div>
                  {members.length === 0 && <p className="empty">Noch niemand zugeordnet</p>}
                  <div className="list">
                    {members.map((m) => (
                      <div className="row" key={m.id}>
                        <span className="grow">{m.name}</span>
                        <button className="btn text" onClick={() => setEmployeeTeam(m.id, null)}>
                          Entfernen
                        </button>
                      </div>
                    ))}
                  </div>
                  {candidates.length > 0 && (
                    <select
                      style={{ width: "100%", marginTop: 8 }}
                      aria-label={`Mitarbeiter zu ${t.name} hinzufügen`}
                      value=""
                      onChange={(e) => e.target.value && setEmployeeTeam(e.target.value, t.id)}
                    >
                      <option value="">Mitarbeiter hinzufügen</option>
                      {candidates.map((e) => {
                        const currentTeam = bakeTeams.find((bt) => bt.id === e.bake_team_id);
                        return (
                          <option key={e.id} value={e.id}>
                            {e.name}
                            {currentTeam ? ` (bisher ${currentTeam.name})` : ""}
                          </option>
                        );
                      })}
                    </select>
                  )}
                </div>
              );
            })}
            <div className="actions" style={{ flexWrap: "nowrap", marginTop: 16 }}>
              <input
                className="grow"
                aria-label="Name der neuen Truppe"
                placeholder="Name der neuen Truppe"
                value={newTeamName}
                onChange={(e) => setNewTeamName(e.target.value)}
              />
              <button className="btn quiet" onClick={addBakeTeam} disabled={!newTeamName.trim()}>
                Anlegen
              </button>
            </div>
          </SettingsSection>

          <SettingsSection
            title="Kuchen"
            subtitle={
              cakeItems.length === 0
                ? "Keine hinterlegt"
                : `${cakeItems.length} Kuchen hinterlegt${favoriteCakeItems.length > 0 ? `, ${favoriteCakeItems.length} Favoriten` : ""}`
            }
          >
            <p className="hint" style={{ marginTop: 0 }}>
              Diese Kuchen stehen im Backplan zur Auswahl. Mit Stern markierte erscheinen dort zuerst.
            </p>
            {cakeItems.map((c) => {
              const expanded = expandedCakeIds.has(c.id);
              const draft = ingredientDraftFor(c.id);
              const setDraft = (patch: Partial<typeof draft>) =>
                setNewIngredientDraft((prev) => ({ ...prev, [c.id]: { ...ingredientDraftFor(c.id), ...patch } }));
              return (
                <div key={c.id} style={{ borderTop: "1px solid var(--line)" }}>
                  <div className="actions" style={{ flexWrap: "nowrap", gap: 4 }}>
                    <button
                      type="button"
                      className={c.is_favorite ? "icon-btn on" : "icon-btn"}
                      style={{ marginLeft: -10 }}
                      onClick={() => updateCakeItem(c.id, { is_favorite: !c.is_favorite })}
                      aria-pressed={c.is_favorite}
                      aria-label={`${c.name} als Favorit`}
                    >
                      <IconStar />
                    </button>
                    <button
                      type="button"
                      className="row"
                      style={{ borderBottom: 0 }}
                      aria-expanded={expanded}
                      onClick={() => toggleCakeExpanded(c.id)}
                    >
                      <span className="grow">{c.name}</span>
                      <IconChevronDown />
                    </button>
                  </div>
                  {expanded && (
                    <div style={{ padding: "4px 0 16px" }}>
                      <div className="fields" style={{ gridTemplateColumns: "1fr 96px" }}>
                        <label className="field">
                          <span className="label">Name</span>
                          <input
                            defaultValue={c.name}
                            onBlur={(e) => e.target.value.trim() && e.target.value !== c.name && updateCakeItem(c.id, { name: e.target.value.trim() })}
                          />
                        </label>
                        <label className="field">
                          <span className="label">Einheit</span>
                          <input
                            defaultValue={c.default_unit}
                            onBlur={(e) =>
                              e.target.value.trim() && e.target.value !== c.default_unit && updateCakeItem(c.id, { default_unit: e.target.value.trim() })
                            }
                          />
                        </label>
                      </div>
                      <span className="label">Zutaten</span>
                      <div className="list">
                        {recipeIngredients
                          .filter((i) => i.cake_item_id === c.id)
                          .map((i) => (
                            <div className="row" key={i.id}>
                              <span className="soft" style={{ width: 80, flex: "none" }}>
                                {i.quantity != null && `${i.quantity.toLocaleString("de-DE")} `}
                                {i.unit}
                              </span>
                              <span className="grow">
                                {i.ingredient}
                                {i.note && <span className="soft">, {i.note}</span>}
                              </span>
                              <button className="icon-btn" onClick={() => deleteRecipeIngredient(i.id)} aria-label={`${i.ingredient} entfernen`}>
                                <IconClose />
                              </button>
                            </div>
                          ))}
                      </div>
                      <div className="fields" style={{ marginTop: 8, gap: 8 }}>
                        <input aria-label="Menge" placeholder="Menge" value={draft.quantity} onChange={(e) => setDraft({ quantity: e.target.value })} />
                        <input aria-label="Einheit" placeholder="Einheit" value={draft.unit} onChange={(e) => setDraft({ unit: e.target.value })} />
                        <input aria-label="Zutat" placeholder="Zutat" value={draft.ingredient} onChange={(e) => setDraft({ ingredient: e.target.value })} />
                        <input aria-label="Notiz" placeholder="Notiz (optional)" value={draft.note} onChange={(e) => setDraft({ note: e.target.value })} />
                      </div>
                      <button className="btn quiet" onClick={() => addRecipeIngredient(c.id)} disabled={!draft.ingredient.trim()}>
                        Zutat hinzufügen
                      </button>
                      <label className="field" style={{ marginTop: 16 }}>
                        <span className="label">Zutaten als Freitext (nur ohne Liste sichtbar)</span>
                        <textarea
                          rows={2}
                          defaultValue={c.ingredients ?? ""}
                          onBlur={(e) => e.target.value !== (c.ingredients ?? "") && updateCakeItem(c.id, { ingredients: e.target.value || null })}
                        />
                      </label>
                      <label className="field" style={{ marginBottom: 8 }}>
                        <span className="label">Backanleitung</span>
                        <textarea
                          rows={3}
                          defaultValue={c.recipe_note ?? ""}
                          onBlur={(e) => e.target.value !== (c.recipe_note ?? "") && updateCakeItem(c.id, { recipe_note: e.target.value || null })}
                        />
                      </label>
                      <button className="btn text danger flush" onClick={() => confirm(`${c.name} mit Rezept löschen?`) && deleteCakeItem(c.id)}>
                        Kuchen löschen
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
            <div className="block">
              <h3 style={{ marginBottom: 8 }}>Neuer Kuchen</h3>
              <div className="fields" style={{ gridTemplateColumns: "1fr 96px" }}>
                <label className="field">
                  <span className="label">Name</span>
                  <input value={newCakeName} onChange={(e) => setNewCakeName(e.target.value)} />
                </label>
                <label className="field">
                  <span className="label">Einheit</span>
                  <input value={newCakeUnit} onChange={(e) => setNewCakeUnit(e.target.value)} />
                </label>
              </div>
              <label className="field">
                <span className="label">Zutaten</span>
                <textarea rows={2} value={newCakeIngredients} onChange={(e) => setNewCakeIngredients(e.target.value)} />
              </label>
              <label className="field">
                <span className="label">Backanleitung</span>
                <textarea rows={3} value={newCakeRecipe} onChange={(e) => setNewCakeRecipe(e.target.value)} />
              </label>
              <button className="btn quiet" onClick={addCakeItem} disabled={!newCakeName.trim()}>
                Kuchen anlegen
              </button>
            </div>
          </SettingsSection>

          <SettingsSection
            title={`Verfügbarkeit für ${monthLabel(nextMonth)}`}
            subtitle={`${submissions.length} von ${nonAdminEmployees.length} eingereicht${deadline ? `, Stichtag ${fmtDayShort(deadline)}` : ""}`}
          >
            <span className="label">Stichtag</span>
            <div className="actions" style={{ flexWrap: "nowrap" }}>
              <input className="grow" type="date" aria-label="Stichtag" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
              <button className="btn quiet" onClick={saveDeadline} disabled={!deadline}>
                Speichern
              </button>
            </div>
            <div className="list" style={{ margin: "12px 0" }}>
              {nonAdminEmployees.map((emp) => {
                const sub = submissions.find((s) => s.employee_id === emp.id);
                return (
                  <div className="row" key={emp.id}>
                    <span className="grow">{emp.name}</span>
                    {sub ? (
                      <span className="end">{fmtDayShort(new Date(sub.submitted_at))}</span>
                    ) : (
                      <span className="end alert">steht aus</span>
                    )}
                  </div>
                );
              })}
            </div>
            {(() => {
              const missing = nonAdminEmployees.filter((e) => !submissions.some((s) => s.employee_id === e.id));
              if (missing.length === 0) return null;
              return (
                <button className="btn quiet" disabled={reminderSending || reminderSent} onClick={sendReminder}>
                  {reminderSending
                    ? "Sende…"
                    : reminderSent
                      ? "Erinnerung gesendet"
                      : `${missing.length} ${missing.length === 1 ? "Person" : "Personen"} erinnern`}
                </button>
              );
            })()}
          </SettingsSection>
        </div>
      )}
    </div>
  );
}
