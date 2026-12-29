import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { supabase, notifyEmployees, notifyAdmins, uploadAnnouncementImage, type Employee } from "../lib/supabase";
import { fail } from "../lib/errors";
import { toDateStr, addDays, addMonths, monthLabel, monthStartOf, parseDateStr, toMonthStr } from "../lib/dates";
import {
  fmtDayLong,
  fmtDayShort,
  fmtRange,
  joinNames,
  roleLabel,
  shiftLabel,
  typeLabel
} from "../lib/format";
import { dayLabel, groupShifts, plannedEnd, plannedStart } from "../lib/workDays";
import { Avatar } from "../components/Avatar";
import { Awning, Sheet } from "../components/ui";
import { SwapPicker } from "../components/SwapPicker";
import { ClaimRequest, SwapRequest } from "../components/Requests";
import { IconChevronDown, IconImage } from "../components/icons";

type ShiftRow = {
  id: string;
  date: string;
  shift_type: "frueh" | "spaet";
  role_tag: "kueche" | "service" | null;
  start_time: string;
  end_time: string;
};
// Früh und Spät am selben Tag sind auf Home nur ein Eintrag "Ganztags".
const isFullDay = (group: ShiftRow[]) => new Set(group.map((s) => s.shift_type)).size > 1;
const groupLabel = (group: ShiftRow[]) => (isFullDay(group) ? "Ganztags" : shiftLabel(group[0].shift_type, group[0].role_tag));
const groupRange = (group: ShiftRow[]) => fmtRange(plannedStart(group), plannedEnd(group));

type TodayShiftRow = ShiftRow & {
  employee_id: string | null;
  employees: { name: string; avatar_url: string | null } | null;
};
type BakeRow = {
  id: string;
  date: string;
  quantity: number;
  note: string | null;
  cake_items: { name: string; default_unit: string } | null;
};
type Announcement = {
  id: string;
  body: string;
  image_url: string | null;
  created_at: string;
  employees: { name: string } | null;
};
type SwapRow = {
  id: string;
  status: "pending" | "accepted" | "declined" | "confirmed" | "cancelled";
  created_at: string;
  responded_at: string | null;
  shifts: { date: string; shift_type: "frueh" | "spaet" } | null;
  requested_by_employee: { name: string } | null;
  offered_to_employee: { name: string } | null;
};
// Feedback: "Können wir das, sollten Einträge dort vorhanden sein, und
// genau so mit Tauschanfrage als Kachel im Home Screen implementieren for
// Admins?" — dieselben zwei Admin-Planung-Karten ("Schichttausch-
// Bestätigungen", "Offene Schichten – Freiwillige") zusätzlich direkt auf
// Home, damit der Admin nicht extra in die Planung wechseln muss, um offene
// Vorgänge zu bemerken. Gleiche Typen/Logik wie in AdminPlanning.tsx.
type AdminPendingSwap = {
  id: string;
  shift_id: string;
  offered_to: string;
  requested_by_employee: { name: string } | null;
  offered_to_employee: { name: string } | null;
  shifts: { date: string; shift_type: "frueh" | "spaet" } | null;
};
type AdminPendingClaim = {
  id: string;
  shift_id: string;
  employee_id: string;
  claimant: { name: string } | null;
  shifts: { date: string; shift_type: "frueh" | "spaet" } | null;
};

export function Home({ employee }: { employee: Employee }) {
  const navigate = useNavigate();
  const [shifts, setShifts] = useState<ShiftRow[]>([]);
  const [todayShifts, setTodayShifts] = useState<TodayShiftRow[]>([]);
  const [bakes, setBakes] = useState<BakeRow[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [incomingSwaps, setIncomingSwaps] = useState<SwapRow[]>([]);
  const [outgoingSwaps, setOutgoingSwaps] = useState<SwapRow[]>([]);
  const [needsAvailability, setNeedsAvailability] = useState(false);
  const [availabilityTargetMonth, setAvailabilityTargetMonth] = useState<Date | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [newAnnouncement, setNewAnnouncement] = useState("");
  const [newAnnouncementImage, setNewAnnouncementImage] = useState<File | null>(null);
  const [postingAnnouncement, setPostingAnnouncement] = useState(false);
  const announcementImageInputRef = useRef<HTMLInputElement>(null);
  const [colleagues, setColleagues] = useState<{ id: string; name: string }[]>([]);
  const [swapRequestedShiftIds, setSwapRequestedShiftIds] = useState<Set<string>>(new Set());
  const [weekSwapPickerFor, setWeekSwapPickerFor] = useState<string | null>(null);
  const [weekSwapTarget, setWeekSwapTarget] = useState("");
  // Feedback: "Momentan werden mir beim Tauschvorschlag alle angezeigt und
  // nicht nur die die 'Kann' für diesen Tag und Schicht angeklickt haben" —
  // ersetzt die vorherige "alle anzeigen + nach Auswahl dezent warnen"-Logik
  // (is_colleague_available) durch eine echte Eingrenzung der Auswahl selbst
  // (colleagues_available_for, Migration 0033, s. Kalender.tsx).
  const [availableWeekSwapColleagues, setAvailableWeekSwapColleagues] = useState<{ id: string; name: string }[]>([]);
  const [weekSwapColleaguesLoading, setWeekSwapColleaguesLoading] = useState(false);
  const [sickReportFor, setSickReportFor] = useState<string | null>(null);
  const [sickReason, setSickReason] = useState("");
  // Bei Ganztags wählbar: ID einer der beiden Schichten, leer = ganzer Tag.
  const [sickPart, setSickPart] = useState("");
  const [sickSubmitting, setSickSubmitting] = useState(false);
  // Feedback: "Der ich kann übernehmen Button soll auch zusätzlich hier
  // direkt im Dashboard zu sehen sein wenn es um die Schicht heute geht" —
  // dieselbe shift_claims-Logik wie in Kalender.tsx, hier nur für die
  // "Heute im Dienst"-Liste statt den vollen Kalender.
  const [myPendingClaims, setMyPendingClaims] = useState<Set<string>>(new Set());
  const [claimSubmitting, setClaimSubmitting] = useState<string | null>(null);
  const [adminPendingSwaps, setAdminPendingSwaps] = useState<AdminPendingSwap[]>([]);
  const [adminPendingClaims, setAdminPendingClaims] = useState<AdminPendingClaim[]>([]);

  // Schichtkarte oben: wer arbeitet zeitgleich mit mir. `loaded` verhindert, dass
  // beim Öffnen kurz "Du hast frei" aufblitzt, bevor die Schichten da sind.
  const [nextMates, setNextMates] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [openWeekShift, setOpenWeekShift] = useState<string | null>(null);

  const today = toDateStr(new Date());
  const weekDays = Array.from({ length: 7 }, (_, i) => toDateStr(addDays(new Date(), i)));

  async function load() {
    const shiftsPromise = supabase
      .from("shifts")
      .select("id,date,shift_type,role_tag,start_time,end_time")
      .eq("employee_id", employee.id)
      .eq("status", "published")
      .gte("date", weekDays[0])
      .lte("date", weekDays[6])
      .order("date")
      .order("start_time");

    const colleaguesPromise = supabase.from("employees").select("id,name").eq("active", true).neq("id", employee.id).order("name");

    const pendingSwapShiftIdsPromise = supabase
      .from("shift_swap_requests")
      .select("shift_id")
      .eq("requested_by", employee.id)
      .eq("status", "pending");

    const myPendingClaimsPromise = supabase
      .from("shift_claims")
      .select("shift_id")
      .eq("employee_id", employee.id)
      .eq("status", "pending");

    // Admin-only: nur für Admins abgefragt, da RLS anderen Rollen ohnehin nur
    // eigene Zeilen zeigen würde ("eigene oder Admin") — für eine
    // Mitarbeiter-Session wäre das Ergebnis hier also irreführend (z. B. nur
    // die eigene gerade bestätigte Tauschanfrage statt aller).
    const adminPendingSwapsPromise =
      employee.role === "admin"
        ? supabase
            .from("shift_swap_requests")
            .select(
              "id,shift_id,offered_to,shifts(date,shift_type),requested_by_employee:requested_by(name),offered_to_employee:offered_to(name)"
            )
            .eq("status", "accepted")
        : Promise.resolve({ data: [] as unknown } as { data: unknown[] });
    const adminPendingClaimsPromise =
      employee.role === "admin"
        ? supabase
            .from("shift_claims")
            .select("id,shift_id,employee_id,shifts(date,shift_type),claimant:employee_id(name)")
            .eq("status", "pending")
        : Promise.resolve({ data: [] as unknown } as { data: unknown[] });

    const todayShiftsPromise = supabase
      .from("shifts")
      // `employees!employee_id(...)`: `shifts` hat mit `employee_id` und
      // `created_by` zwei Fremdschlüssel auf `employees`, der Spalten-Hint
      // löst die sonst mehrdeutige Einbettung auf (siehe Kalender.tsx).
      .select("id,date,shift_type,role_tag,start_time,end_time,employee_id,employees!employee_id(name,avatar_url)")
      .eq("date", today)
      .eq("status", "published")
      .order("start_time");

    const bakesPromise = employee.bake_team_id
      ? supabase
          .from("bake_plan_entries")
          .select("id,date,quantity,note,cake_items(name,default_unit)")
          .eq("bake_team_id", employee.bake_team_id)
          .eq("status", "published")
          .gte("date", today)
          .order("date")
          .limit(3)
      : Promise.resolve({ data: [] as unknown } as any);

    // Feedback: "ab Freigabe Schichtplan sollte es den MA möglich sein ihre
    // Verfügbarkeiten für den nächsten Monat einzugeben ... Es soll
    // unabhängig davon sein ob es eine offene Schicht im nächsten Monat gibt
    // oder nicht. Sobald der Schichtplan für bspw. Oktober veröffentlicht
    // ist, sollen die MA ihre Zeiten für November eintragen können." — der
    // einreichbare Monat ist deshalb nicht mehr "heute + 1 Monat", sondern
    // immer der Monat direkt nach dem zuletzt tatsächlich veröffentlichten
    // (s. Verfuegbarkeit.tsx, dieselbe Berechnung). Plant der Admin schon
    // einen Monat im Voraus, rückt die Erinnerungskarte hier entsprechend
    // gleich mit nach, statt weiterhin einen bereits veröffentlichten Monat
    // zu verlangen.
    const latestPublishedPromise = supabase.from("shifts").select("date").eq("status", "published").order("date", { ascending: false }).limit(1);

    const announcementsPromise = supabase
      .from("announcements")
      .select("id,body,image_url,created_at,employees(name)")
      .order("created_at", { ascending: false })
      .limit(10);

    const incomingSwapsPromise = supabase
      .from("shift_swap_requests")
      .select(
        "id,status,created_at,responded_at,shifts(date,shift_type),requested_by_employee:requested_by(name),offered_to_employee:offered_to(name)"
      )
      .eq("offered_to", employee.id)
      .eq("status", "pending")
      .order("created_at", { ascending: false });

    const outgoingSwapsPromise = supabase
      .from("shift_swap_requests")
      .select(
        "id,status,created_at,responded_at,shifts(date,shift_type),requested_by_employee:requested_by(name),offered_to_employee:offered_to(name)"
      )
      .eq("requested_by", employee.id)
      .in("status", ["pending", "accepted", "declined"])
      .order("created_at", { ascending: false })
      .limit(10);

    const [
      shiftsRes,
      todayShiftsRes,
      bakesRes,
      latestPublishedRes,
      announcementsRes,
      incomingSwapsRes,
      outgoingSwapsRes,
      colleaguesRes,
      pendingSwapShiftIdsRes,
      myPendingClaimsRes,
      adminPendingSwapsRes,
      adminPendingClaimsRes
    ] = await Promise.all([
      shiftsPromise,
      todayShiftsPromise,
      bakesPromise,
      latestPublishedPromise,
      announcementsPromise,
      incomingSwapsPromise,
      outgoingSwapsPromise,
      colleaguesPromise,
      pendingSwapShiftIdsPromise,
      myPendingClaimsPromise,
      adminPendingSwapsPromise,
      adminPendingClaimsPromise
    ]);

    const ownShifts = (shiftsRes.data as ShiftRow[]) || [];
    setShifts(ownShifts);
    setLoaded(true);
    setTodayShifts((todayShiftsRes.data as unknown as TodayShiftRow[]) || []);
    setBakes((bakesRes.data as BakeRow[]) || []);

    const latestPublishedDate = (latestPublishedRes.data as { date: string }[] | null)?.[0]?.date ?? null;
    const targetMonth = latestPublishedDate ? addMonths(monthStartOf(parseDateStr(latestPublishedDate)), 1) : null;
    setAvailabilityTargetMonth(targetMonth);
    // Admins müssen keine Verfügbarkeit abgeben (§9/§11) — für sie soll die
    // Erinnerung nie aufpoppen. Ebenso kein Aufpoppen, solange noch nie
    // irgendein Monat veröffentlicht wurde (s. o.).
    if (targetMonth && employee.role !== "admin") {
      const { data: submission } = await supabase
        .from("availability_submissions")
        .select("id")
        .eq("employee_id", employee.id)
        .eq("month", toMonthStr(targetMonth))
        .maybeSingle();
      setNeedsAvailability(!submission);
    } else {
      setNeedsAvailability(false);
    }
    setAnnouncements((announcementsRes.data as unknown as Announcement[]) || []);
    setIncomingSwaps((incomingSwapsRes.data as unknown as SwapRow[]) || []);
    setOutgoingSwaps((outgoingSwapsRes.data as unknown as SwapRow[]) || []);
    setColleagues(colleaguesRes.data || []);
    setSwapRequestedShiftIds(new Set((pendingSwapShiftIdsRes.data || []).map((r) => r.shift_id)));
    setMyPendingClaims(new Set((myPendingClaimsRes.data || []).map((r) => r.shift_id)));
    setAdminPendingSwaps((adminPendingSwapsRes.data as unknown as AdminPendingSwap[]) || []);
    setAdminPendingClaims((adminPendingClaimsRes.data as unknown as AdminPendingClaim[]) || []);
  }

  // Nächste eigene Schicht, die noch nicht vorbei ist (heute oder in den
  // kommenden 6 Tagen).
  const nowTime = new Date().toTimeString().slice(0, 5);
  const notOver = (s: ShiftRow) => s.date > today || s.end_time.slice(0, 5) > nowTime;
  // Offene Schichten bleiben einzeln, jede kann jemand anderes übernehmen.
  const todayGroups = [
    ...groupShifts(todayShifts.filter((s) => s.employee_id !== null)),
    ...todayShifts.filter((s) => s.employee_id === null).map((s) => [s])
  ].sort((a, b) => a[0].start_time.localeCompare(b[0].start_time));
  const nextShift = shifts.find(notOver) ?? null;
  const nextGroup = nextShift ? groupShifts(shifts.filter((s) => s.date === nextShift.date))[0] : null;

  useEffect(() => {
    setNextMates([]);
    if (!nextShift || !nextGroup) return;
    let cancelled = false;
    supabase
      .from("shifts")
      .select("start_time,end_time,employee_id,employees!employee_id(name)")
      .eq("date", nextShift.date)
      .eq("status", "published")
      .lt("start_time", plannedEnd(nextGroup))
      .gt("end_time", plannedStart(nextGroup))
      .order("start_time")
      .then(({ data }) => {
        if (cancelled) return;
        const mates = (data as unknown as { employee_id: string | null; employees: { name: string } | null }[]) || [];
        setNextMates([
          ...new Set(mates.filter((m) => m.employee_id && m.employee_id !== employee.id).map((m) => m.employees?.name ?? "?"))
        ]);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nextShift?.id, nextGroup?.length, employee.id]);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employee.id]);

  async function postAnnouncement() {
    if (!newAnnouncement.trim()) return;
    setPostingAnnouncement(true);
    const body = newAnnouncement.trim();
    let image_url: string | null = null;
    if (newAnnouncementImage) {
      const uploaded = await uploadAnnouncementImage(newAnnouncementImage);
      image_url = uploaded.url;
    }
    await supabase.from("announcements").insert({ body, image_url, created_by: employee.id });
    const { data: others } = await supabase.from("employees").select("id").eq("active", true).neq("id", employee.id);
    await notifyEmployees((others || []).map((e) => e.id), "announcement", body);
    setNewAnnouncement("");
    setNewAnnouncementImage(null);
    setPostingAnnouncement(false);
    load();
  }

  async function respondToSwap(swapId: string, accept: boolean) {
    const swap = incomingSwaps.find((s) => s.id === swapId);
    const { error } = await supabase
      .from("shift_swap_requests")
      .update({ status: accept ? "accepted" : "declined", responded_at: new Date().toISOString() })
      .eq("id", swapId);
    if (error) {
      fail("Deine Antwort konnte nicht gespeichert werden", error);
      return;
    }
    // Erst ab "angenommen" braucht der Admin tatsächlich etwas zu tun (finale
    // Bestätigung, siehe "Schichttausch-Bestätigungen" in der Admin-Planung) —
    // eine Ablehnung braucht keine Push, die sieht nur die anbietende Person selbst.
    if (accept && swap) {
      await notifyAdmins(
        "swap_accepted",
        `${employee.name} übernimmt die Schicht von ${swap.requested_by_employee?.name ?? "?"} (${swapLabel(swap)}) — wartet auf Bestätigung`
      );
    }
    load();
  }

  // Kurzform für Push-Texte an die Admins.
  function pushLabel(date: string, shiftType: "frueh" | "spaet") {
    return `${fmtDayShort(date)} ${typeLabel(shiftType)}`;
  }

  function swapLabel(s: SwapRow) {
    return s.shifts ? pushLabel(s.shifts.date, s.shifts.shift_type) : "";
  }

  const swapStatusLabel: Record<SwapRow["status"], string> = {
    pending: "offen",
    accepted: "angenommen, wartet auf Admin",
    declined: "abgelehnt",
    confirmed: "bestätigt",
    cancelled: "zurückgezogen"
  };

  // Feedback: "muss nur noch abgeglichen werden, welcher Kollege/in zu der
  // Zeit schon eingetragen ist und deshalb ja auch nicht kann" (Migration
  // 0034) — colleagues_available_for() schließt jetzt zusätzlich Personen
  // aus, die an dem Tag bereits eine zeitlich überlappende Schicht haben.
  async function openWeekSwapPicker(shiftId: string, dateStr: string, startTime: string, endTime: string) {
    setWeekSwapPickerFor(shiftId);
    setWeekSwapTarget("");
    setWeekSwapColleaguesLoading(true);
    const { data } = await supabase.rpc("colleagues_available_for", {
      check_date: dateStr,
      check_start_time: startTime,
      check_end_time: endTime
    });
    const availableIds = new Set((data || []).map((r: { employee_id: string }) => r.employee_id));
    setAvailableWeekSwapColleagues(colleagues.filter((c) => availableIds.has(c.id)));
    setWeekSwapColleaguesLoading(false);
  }

  async function offerWeekSwap(shiftId: string) {
    if (!weekSwapTarget) return;
    const { error } = await supabase
      .from("shift_swap_requests")
      .insert({ shift_id: shiftId, requested_by: employee.id, offered_to: weekSwapTarget });
    if (!error) {
      setSwapRequestedShiftIds((prev) => new Set(prev).add(shiftId));
      setWeekSwapPickerFor(null);
      setWeekSwapTarget("");
    } else {
      fail("Die Schicht konnte nicht angeboten werden", error);
    }
  }

  async function reportSickness(parts: ShiftRow[]) {
    const reason = sickReason.trim();
    if (!reason) return;
    setSickSubmitting(true);
    const cancelled: ShiftRow[] = [];
    let failure: unknown = null;
    for (const part of parts) {
      const { error } = await supabase.rpc("report_shift_absence", { target_shift_id: part.id, reason });
      if (error) {
        failure = error;
        break;
      }
      cancelled.push(part);
    }
    if (cancelled.length > 0) {
      // Feedback: "sollen alle und nicht nur die Admin Rolle eine Push
      // Benachrichtigung bekommen. Die Schicht wird dann ja als leer
      // angezeigt. Dort soll dann ein Button hin..." — Link springt direkt
      // zum Tag im Kalender, wo der "Ich kann übernehmen"-Button sitzt.
      const { date } = cancelled[0];
      await notifyAdmins(
        "shift_cancelled",
        `${employee.name} hat ${cancelled.length > 1 ? "den ganzen Tag" : "eine Schicht"} abgesagt (${fmtDayShort(date)} ${dayLabel(cancelled)}): ${reason}`,
        `/kalender?date=${date}`
      );
      load();
    }
    if (failure) {
      const done = cancelled.map((c) => `${typeLabel(c.shift_type)} ist abgesagt, der Rest nicht`).join("");
      fail(done || "Die Absage ist nicht angekommen", failure);
    } else {
      setSickReportFor(null);
      setSickReason("");
    }
    setSickSubmitting(false);
  }

  // Feedback: "Der ich kann übernehmen Button soll auch zusätzlich hier
  // direkt im Dashboard zu sehen sein wenn es um die Schicht heute geht" —
  // gleicher Ablauf wie claimShift() in Kalender.tsx (Migration 0035,
  // shift_claims): Meldung legt nur einen Vorschlag an, der Admin bestätigt
  // die Übernahme final.
  async function claimShift(shift: TodayShiftRow) {
    setClaimSubmitting(shift.id);
    const { error } = await supabase.from("shift_claims").insert({ shift_id: shift.id, employee_id: employee.id });
    if (!error) {
      setMyPendingClaims((prev) => new Set(prev).add(shift.id));
      await notifyAdmins(
        "shift_claim_submitted",
        `${employee.name} kann die offene Schicht übernehmen (${pushLabel(shift.date, shift.shift_type)})`
      );
    } else {
      fail("Konnte nicht gemeldet werden", error);
    }
    setClaimSubmitting(null);
  }

  // Admin-only. Nur diese Stelle schreibt ins Schichttausch-Protokoll: eine
  // normale Zuweisung/Zeitänderung in der Planung bleibt bewusst
  // unprotokolliert (Feedback: "Das Änderungsprotokoll wird auch nur für
  // Schichten gebraucht die getauscht werden nicht für Schichten die vom
  // Admin geändert wurden").
  async function confirmSwap(swap: AdminPendingSwap) {
    const { error } = await supabase.from("shifts").update({ employee_id: swap.offered_to }).eq("id", swap.shift_id);
    if (error) return fail("Die Schicht konnte nicht umbesetzt werden", error);
    await supabase.from("shift_swap_requests").update({ status: "confirmed" }).eq("id", swap.id);
    if (swap.shifts) {
      await supabase.from("shift_swap_log").insert({
        shift_id: swap.shift_id,
        date: swap.shifts.date,
        change_summary: `${swap.requested_by_employee?.name ?? "?"} → ${swap.offered_to_employee?.name ?? "?"} (${
          swap.shifts.shift_type === "frueh" ? "Früh" : "Spät"
        })`
      });
    }
    load();
  }

  async function declineSwap(swapId: string) {
    await supabase.from("shift_swap_requests").update({ status: "declined" }).eq("id", swapId);
    load();
  }

  // Admin-only. Mehrere Kolleg:innen können sich für dieselbe offene Schicht
  // melden; bei Bestätigung werden die übrigen Meldungen zurückgezogen, damit
  // sie nicht als "wartet auf Bestätigung" hängen bleiben.
  async function confirmClaim(claim: AdminPendingClaim) {
    const { error } = await supabase.from("shifts").update({ employee_id: claim.employee_id }).eq("id", claim.shift_id);
    if (error) return fail("Die Schicht konnte nicht umbesetzt werden", error);
    await supabase
      .from("shift_claims")
      .update({ status: "confirmed", responded_at: new Date().toISOString() })
      .eq("id", claim.id);
    await supabase
      .from("shift_claims")
      .update({ status: "cancelled", responded_at: new Date().toISOString() })
      .eq("shift_id", claim.shift_id)
      .eq("status", "pending");
    load();
  }

  async function declineClaim(claimId: string) {
    await supabase
      .from("shift_claims")
      .update({ status: "declined", responded_at: new Date().toISOString() })
      .eq("id", claimId);
    load();
  }

  // Aktionen zu einem eigenen Tag: auf der Schichtkarte direkt sichtbar, in
  // "Meine Woche" nach Antippen der Zeile. Ganztags wird nur im Kalender
  // getauscht, dort stehen Früh und Spät einzeln.
  function shiftActions(group: ShiftRow[]) {
    const [s] = group;
    const fullDay = isFullDay(group);
    const requested = group.some((g) => swapRequestedShiftIds.has(g.id));
    // Vergangene oder schon zum Tausch angebotene Teile lassen sich nicht mehr absagen.
    const cancellable = group.filter((g) => notOver(g) && !swapRequestedShiftIds.has(g.id));
    if (requested && !fullDay) return <p className="hint">Tauschanfrage gestellt, wartet auf Antwort</p>;
    if (weekSwapPickerFor === s.id) {
      return (
        <SwapPicker
          loading={weekSwapColleaguesLoading}
          colleagues={availableWeekSwapColleagues}
          target={weekSwapTarget}
          onTarget={setWeekSwapTarget}
          onOffer={() => offerWeekSwap(s.id)}
          onCancel={() => setWeekSwapPickerFor(null)}
        />
      );
    }
    if (sickReportFor === s.id && cancellable.length > 0) {
      const parts = sickPart ? cancellable.filter((g) => g.id === sickPart) : cancellable;
      return (
        <div className="form">
          {cancellable.length > 1 && (
            <label className="field">
              <span className="label">Was sagst du ab?</span>
              <select value={sickPart} onChange={(e) => setSickPart(e.target.value)}>
                <option value="">Ganzer Tag</option>
                {cancellable.map((g) => (
                  <option key={g.id} value={g.id}>
                    Nur {typeLabel(g.shift_type)}, {fmtRange(g.start_time, g.end_time)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="field" style={{ marginBottom: 8 }}>
            <span className="label">Warum kannst du nicht? (Pflichtfeld)</span>
            <textarea rows={2} placeholder="z. B. krank" value={sickReason} onChange={(e) => setSickReason(e.target.value)} />
          </label>
          <div className="actions">
            <button className="btn" disabled={!sickReason.trim() || sickSubmitting} onClick={() => reportSickness(parts)}>
              {parts.length > 1 ? "Ganzen Tag absagen" : fullDay ? `${typeLabel(parts[0].shift_type)}schicht absagen` : "Schicht absagen"}
            </button>
            <button
              className="btn text"
              onClick={() => {
                setSickReportFor(null);
                setSickReason("");
              }}
            >
              Abbrechen
            </button>
          </div>
        </div>
      );
    }
    return (
      <>
        {fullDay ? (
          <Link className="btn quiet" to={`/kalender?date=${s.date}`}>
            Im Kalender tauschen
          </Link>
        ) : (
          <button className="btn quiet" onClick={() => openWeekSwapPicker(s.id, s.date, s.start_time, s.end_time)}>
            Tauschen
          </button>
        )}
        {cancellable.length > 0 && (
          <button
            className="btn text"
            onClick={() => {
              setSickReason("");
              setSickPart("");
              setSickReportFor(s.id);
            }}
          >
            Absagen
          </button>
        )}
      </>
    );
  }

  return (
    <div>
      <h1 style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clipPath: "inset(50%)" }}>Home</h1>

      {needsAvailability && !dismissed && (
        <Sheet
          title={`Verfügbarkeit für ${availabilityTargetMonth ? monthLabel(availabilityTargetMonth) : "den nächsten Monat"} fehlt noch`}
          onClose={() => setDismissed(true)}
        >
          <p className="soft">Trag ein, an welchen Tagen du kannst, und reiche den Monat ein.</p>
          <div className="actions">
            <button className="btn" onClick={() => navigate("/verfuegbarkeit")}>
              Jetzt eintragen
            </button>
            <button className="btn text" onClick={() => setDismissed(true)}>
              Später
            </button>
          </div>
        </Sheet>
      )}

      <div className="sign" aria-busy={!loaded}>
          <Awning />
          <div className="sign-body">
            {!loaded ? (
              <span className="soft">Lädt…</span>
            ) : nextGroup ? (
              <>
                <span className="soft">
                  {nextGroup[0].date === today ? "Deine Schicht heute" : "Deine nächste Schicht"}
                </span>
                <div className="sign-time">{groupRange(nextGroup)}</div>
                <div className="strong">{fmtDayLong(nextGroup[0].date)}</div>
                <div>
                  {isFullDay(nextGroup)
                    ? "Ganztags"
                    : nextGroup[0].role_tag
                      ? roleLabel(nextGroup[0].role_tag)
                      : `${typeLabel(nextGroup[0].shift_type)}schicht`}
                  {nextMates.length > 0 && <span className="soft"> mit {joinNames(nextMates)}</span>}
                </div>
                <div className="actions">{shiftActions(nextGroup)}</div>
              </>
            ) : (
              <>
                <h2>In den nächsten 7 Tagen hast du frei</h2>
                <p className="soft" style={{ margin: "4px 0 0" }}>
                  Spätere Schichten stehen im Kalender.
                </p>
              </>
            )}
          </div>
      </div>

      {adminPendingSwaps.length > 0 && (
        <section className="section">
          <h2>Schichttausch bestätigen</h2>
          {adminPendingSwaps.map((s) => (
            <SwapRequest key={s.id} swap={s} onConfirm={() => confirmSwap(s)} onDecline={() => declineSwap(s.id)} />
          ))}
        </section>
      )}

      {adminPendingClaims.length > 0 && (
        <section className="section">
          <h2>Freiwillige für offene Schichten</h2>
          {adminPendingClaims.map((c) => (
            <ClaimRequest key={c.id} claim={c} onConfirm={() => confirmClaim(c)} onDecline={() => declineClaim(c.id)} />
          ))}
        </section>
      )}

      <section className="section">
        <h2>Heute im Dienst</h2>
        {loaded && todayShifts.length === 0 && <p className="empty">Heute ist niemand eingeteilt</p>}
        <div className="list">
          {todayGroups.map((group) => {
            const [s] = group;
            return s.employee_id === null ? (
              <div className="row" key={s.id}>
                <span className="grow">
                  <span className="strong alert">Noch offen</span>
                  <span className="sub">
                    {shiftLabel(s.shift_type, s.role_tag)}, {fmtRange(s.start_time, s.end_time)}
                  </span>
                </span>
                {myPendingClaims.has(s.id) ? (
                  <span className="end small">
                    Gemeldet, wartet
                    <br />
                    auf Bestätigung
                  </span>
                ) : (
                  <button className="btn quiet" disabled={claimSubmitting === s.id} onClick={() => claimShift(s)}>
                    {claimSubmitting === s.id ? "Melde…" : "Übernehmen"}
                  </button>
                )}
              </div>
            ) : (
              <div className="row" key={s.id}>
                <Avatar name={s.employees?.name ?? "?"} avatarUrl={s.employees?.avatar_url} />
                <span className="grow">
                  {s.employee_id === employee.id ? <span className="strong">Du</span> : s.employees?.name ?? "–"}
                  <span className="sub">{groupLabel(group)}</span>
                </span>
                <span className="end">{groupRange(group)}</span>
              </div>
            );
          })}
        </div>
      </section>

      {(incomingSwaps.length > 0 || outgoingSwaps.length > 0) && (
        <section className="section">
          <h2>Schichttausch</h2>
          {incomingSwaps.map((s) => (
            <div className="request" key={s.id}>
              <p>
                <span className="strong">{s.requested_by_employee?.name}</span> bietet dir eine{" "}
                {s.shifts ? `${typeLabel(s.shifts.shift_type)}schicht am ${fmtDayLong(s.shifts.date)}` : "Schicht"} an
              </p>
              <div className="actions">
                <button className="btn" onClick={() => respondToSwap(s.id, true)}>
                  Annehmen
                </button>
                <button className="btn text" onClick={() => respondToSwap(s.id, false)}>
                  Ablehnen
                </button>
              </div>
            </div>
          ))}
          <div className="list">
            {outgoingSwaps.map((s) => (
              <div className="row" key={s.id}>
                <span className="grow">
                  {s.shifts ? `${fmtDayShort(s.shifts.date)} ${typeLabel(s.shifts.shift_type)}` : "Schicht"} an{" "}
                  {s.offered_to_employee?.name}
                  <span className="sub">{swapStatusLabel[s.status]}</span>
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="section">
        <h2>Meine Woche</h2>
        <div className="list">
          {weekDays.map((d) => {
            const [group] = groupShifts(shifts.filter((s) => s.date === d));
            if (!group) {
              return (
                <div className="row" key={d}>
                  <span className="day">{fmtDayShort(d)}</span>
                  <span className="grow soft">frei</span>
                </div>
              );
            }
            const content = (
              <>
                <span className="day">{fmtDayShort(d)}</span>
                <span className="grow strong">{groupLabel(group)}</span>
                <span className="end">{groupRange(group)}</span>
              </>
            );
            // Der nächste Dienst trägt seine Aktionen schon oben auf der Karte.
            if (d === nextShift?.date) {
              return (
                <div className="row" key={d}>
                  {content}
                </div>
              );
            }
            const open = openWeekShift === d;
            return (
              <div key={d}>
                <button className="row" aria-expanded={open} onClick={() => setOpenWeekShift(open ? null : d)}>
                  {content}
                  <IconChevronDown />
                </button>
                {open && (
                  <div className="row-detail">
                    <div className="actions">{shiftActions(group)}</div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {employee.bake_team_id && (
        <section className="section">
          <h2>Nächste Backschicht</h2>
          {bakes.length === 0 && <p className="empty">Keine anstehenden Backtermine</p>}
          <div className="list">
            {bakes.map((b) => (
              <div className="row" key={b.id}>
                <span className="day">{fmtDayShort(b.date)}</span>
                <span className="grow">
                  {b.cake_items?.name}
                  {b.note && <span className="sub">{b.note}</span>}
                </span>
                <span className="end">
                  {b.quantity} {b.cake_items?.default_unit}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="section">
        <h2>Aktuelles</h2>
        {employee.role === "admin" && (
          <div style={{ margin: "8px 0 12px" }}>
            <textarea
              rows={2}
              aria-label="Neue Ankündigung"
              placeholder="Neue Ankündigung ans Team"
              value={newAnnouncement}
              onChange={(e) => setNewAnnouncement(e.target.value)}
            />
            <input
              ref={announcementImageInputRef}
              type="file"
              accept="image/*"
              style={{ display: "none" }}
              onChange={(e) => {
                setNewAnnouncementImage(e.target.files?.[0] ?? null);
                e.target.value = "";
              }}
            />
            <div className="actions" style={{ marginTop: 8 }}>
              <button className="btn" onClick={postAnnouncement} disabled={postingAnnouncement || !newAnnouncement.trim()}>
                {postingAnnouncement ? "Sende…" : "Teilen"}
              </button>
              {newAnnouncementImage ? (
                <button className="btn text" onClick={() => setNewAnnouncementImage(null)}>
                  Bild entfernen
                </button>
              ) : (
                <button className="btn text" onClick={() => announcementImageInputRef.current?.click()}>
                  <IconImage />
                  Bild anhängen
                </button>
              )}
            </div>
            {newAnnouncementImage && <p className="hint" style={{ overflowWrap: "anywhere" }}>{newAnnouncementImage.name}</p>}
          </div>
        )}
        {loaded && announcements.length === 0 && <p className="empty">Noch keine Neuigkeiten</p>}
        {announcements.map((a) => (
          <div className="news" key={a.id}>
            <p>{a.body}</p>
            {a.image_url && <img src={a.image_url} alt="" />}
            <span className="sub">
              {a.employees?.name ?? "Admin"}, {fmtDayShort(new Date(a.created_at))}
            </span>
          </div>
        ))}
      </section>
    </div>
  );
}
