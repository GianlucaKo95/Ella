import { useEffect, useState } from "react";
import { deleteEmployee, resetEmployeePassword, supabase } from "../lib/supabase";
import { fail } from "../lib/errors";
import { ask, tell } from "../lib/dialog";
import { toDateStr } from "../lib/dates";
import { fetchVacations, vacationRange, type Vacation } from "../lib/vacations";
import { Vacations } from "../components/Vacations";
import { Avatar } from "../components/Avatar";
import { IconChevronDown } from "../components/icons";

type EmployeeRow = {
  id: string;
  name: string;
  role: "admin" | "employee";
  active: boolean;
  bake_team_id: string | null;
  auth_user_id: string | null;
  avatar_url: string | null;
};
type BakeTeam = { id: string; name: string };

const APP_URL = "https://ella.heimdns.de";

// Erzeugt den Einladungstext für WhatsApp/Kopieren.
function inviteMessage(name: string): string {
  return (
    `Hallo ${name}! 👋\n\n` +
    `Du bist jetzt für den Ella Dienst- und Backplan freigeschaltet. So geht's:\n\n` +
    `1. ${APP_URL} öffnen\n` +
    `2. Mit deinem Namen "${name}" anmelden\n` +
    `3. Beim ersten Login legst du dein eigenes Passwort fest\n\n` +
    `Bis bald! 🧁`
  );
}

export function AdminEmployees({ currentEmployeeId }: { currentEmployeeId: string }) {
  const [employees, setEmployees] = useState<EmployeeRow[]>([]);
  const [teams, setTeams] = useState<BakeTeam[]>([]);
  const [vacations, setVacations] = useState<Vacation[]>([]);
  // Wer Push auf mindestens einem Gerät eingeschaltet hat, null = unbekannt.
  const [withPush, setWithPush] = useState<Set<string> | null>(null);
  const [newName, setNewName] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  // Standardmäßig zugeklappt (Feedback: bei vielen Mitarbeitern ging der Name
  // zwischen all den Feldern/Buttons unter) — nur ein frisch angelegter
  // Mitarbeiter startet aufgeklappt, damit man ihn direkt fertig einrichten kann.
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  function toggleExpanded(id: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function load() {
    const [emp, t, away, push] = await Promise.all([
      supabase.from("employees").select("*").order("name"),
      supabase.from("bake_teams").select("*").order("name"),
      fetchVacations(toDateStr(new Date())),
      supabase.rpc("employees_with_push")
    ]);
    setVacations(away.vacations);
    setWithPush(push.error ? null : new Set((push.data as { employee_id: string }[]).map((p) => p.employee_id)));
    setEmployees((emp.data as EmployeeRow[]) || []);
    setTeams((t.data as BakeTeam[]) || []);
  }

  useEffect(() => {
    load();
  }, []);

  async function updateEmployee(id: string, patch: Partial<EmployeeRow>) {
    const { error } = await supabase.from("employees").update(patch).eq("id", id);
    if (error) fail("Die Änderung wurde nicht gespeichert", error);
    load();
  }

  async function addEmployee() {
    if (!newName.trim()) return;
    const { data, error } = await supabase
      .from("employees")
      .insert({ name: newName.trim(), role: "employee" })
      .select("id")
      .single();
    if (error) return fail(`${newName.trim()} konnte nicht angelegt werden`, error);
    setNewName("");
    if (data) setExpandedIds((prev) => new Set(prev).add(data.id));
    load();
  }

  async function resetPassword(e: EmployeeRow) {
    const text = `${e.name} legt bei der nächsten Anmeldung selbst ein neues fest.`;
    if (!(await ask({ title: "Passwort zurücksetzen?", text, confirm: "Zurücksetzen", danger: true }))) return;
    const error = await resetEmployeePassword(e.id);
    if (error) void tell("Passwort wurde nicht zurückgesetzt", error);
    load();
  }

  async function removeEmployee(e: EmployeeRow) {
    // Eingetragene Stunden braucht die Abrechnung noch, die Datenbank lässt das
    // Löschen dann auch nicht zu (Migration 0043).
    const { count } = await supabase
      .from("timesheet_entries")
      .select("id", { count: "exact", head: true })
      .eq("employee_id", e.id);
    if (count) {
      void tell(
        `${e.name} kann nicht gelöscht werden`,
        "Es sind schon Stunden eingetragen. Nimm stattdessen den Haken bei „Aktiv, kann eingeplant werden“ heraus."
      );
      return;
    }
    const text = "Zugewiesene Schichten werden frei und die Anmeldung wird entfernt. Das lässt sich nicht rückgängig machen.";
    if (!(await ask({ title: `${e.name} endgültig löschen?`, text, confirm: "Löschen", danger: true }))) return;
    const error = await deleteEmployee(e.id);
    if (error) void tell(`${e.name} wurde nicht gelöscht`, error);
    load();
  }

  function inviteViaWhatsapp(name: string) {
    window.open(`https://wa.me/?text=${encodeURIComponent(inviteMessage(name))}`, "_blank");
  }

  async function copyInvite(e: EmployeeRow) {
    const text = inviteMessage(e.name);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(e.id);
      setTimeout(() => setCopiedId((id) => (id === e.id ? null : id)), 2000);
    } catch {
      window.prompt("Text zum manuellen Kopieren:", text);
    }
  }

  const noPush = (e: EmployeeRow) => !!withPush && e.active && !!e.auth_user_id && !withPush.has(e.id);
  const noPushCount = employees.filter(noPush).length;

  return (
    <div>
      <div className="page-head">
        <h1>Team</h1>
        <p>Neue Mitarbeiter melden sich mit ihrem Namen an und legen beim ersten Mal selbst ein Passwort fest.</p>
      </div>

      <div className="actions" style={{ flexWrap: "nowrap", marginBottom: 20 }}>
        <input
          className="grow"
          aria-label="Name des neuen Mitarbeiters"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="Name"
        />
        <button className="btn" onClick={addEmployee} disabled={!newName.trim()}>
          Anlegen
        </button>
      </div>

      {noPushCount > 0 && (
        <p className="hint">
          {noPushCount} {noPushCount === 1 ? "Person bekommt" : "Personen bekommen"} keine Benachrichtigungen aufs Handy. Einschalten
          kann sie nur jede Person selbst, in der App unter Profil.
        </p>
      )}
      {employees.length === 0 && <p className="empty">Noch keine Mitarbeiter angelegt</p>}
      <div className="fold list">
        {employees.map((e) => {
          const expanded = expandedIds.has(e.id);
          const teamName = teams.find((t) => t.id === e.bake_team_id)?.name;
          const vacation = vacations.find((v) => v.employee_id === e.id);
          const facts = [e.role === "admin" ? "Admin" : "", e.active ? "" : "inaktiv", teamName ?? ""].filter(Boolean);
          return (
            <div key={e.id}>
              <button type="button" className="row" aria-expanded={expanded} onClick={() => toggleExpanded(e.id)}>
                <Avatar name={e.name} avatarUrl={e.avatar_url} />
                <span className="grow">
                  <span className={e.active ? "strong" : "strong soft"}>{e.name}</span>
                  {facts.length > 0 && <span className="sub">{facts.join(", ")}</span>}
                  {vacation && <span className="sub">Urlaub {vacationRange(vacation)}</span>}
                  {noPush(e) && <span className="sub alert">Benachrichtigungen aus</span>}
                  {!e.auth_user_id && <span className="sub alert">noch nie angemeldet</span>}
                </span>
                <IconChevronDown />
              </button>
              {expanded && (
                <div className="row-detail">
                  <div className="fields">
                    <label className="field">
                      <span className="label">Rolle</span>
                      <select value={e.role} onChange={(ev) => updateEmployee(e.id, { role: ev.target.value as any })}>
                        <option value="employee">Mitarbeiter</option>
                        <option value="admin">Admin</option>
                      </select>
                    </label>
                    <label className="field">
                      <span className="label">Back-Truppe</span>
                      <select
                        value={e.bake_team_id ?? ""}
                        onChange={(ev) => updateEmployee(e.id, { bake_team_id: ev.target.value || null })}
                      >
                        <option value="">keine</option>
                        {teams.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={e.active}
                      onChange={(ev) => updateEmployee(e.id, { active: ev.target.checked })}
                    />
                    Aktiv, kann eingeplant werden
                  </label>
                  <div style={{ margin: "8px 0 16px" }}>
                    <span className="label">Urlaub</span>
                    <Vacations
                      employeeId={e.id}
                      employeeName={e.name}
                      self={false}
                      onLoaded={(own) => setVacations((prev) => [...prev.filter((v) => v.employee_id !== e.id), ...own])}
                    />
                  </div>
                  <div className="actions" style={{ marginTop: 8 }}>
                    {e.auth_user_id ? (
                      <button className="btn quiet" onClick={() => resetPassword(e)}>
                        Passwort zurücksetzen
                      </button>
                    ) : (
                      <>
                        <button className="btn quiet" onClick={() => inviteViaWhatsapp(e.name)}>
                          Per WhatsApp einladen
                        </button>
                        <button className="btn text flush" onClick={() => copyInvite(e)}>
                          {copiedId === e.id ? "Kopiert" : "Text kopieren"}
                        </button>
                      </>
                    )}
                  </div>
                  {e.id !== currentEmployeeId && (
                    <button className="btn text danger flush" style={{ marginTop: 8 }} onClick={() => removeEmployee(e)}>
                      Mitarbeiter löschen
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
