import type { ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import type { Employee } from "../lib/supabase";
import { IconHome, IconCalendar, IconUser, IconSliders, IconUsers, IconCake, IconCheck, IconClock, IconMore } from "./icons";

const MORE_PATHS = ["/mehr", "/stunden", "/backen", "/profil", "/admin/stundenzettel"];

// Höchstens fünf Tabs, sonst werden Beschriftung und Tippfläche zu klein: mit
// "Backen" entfällt der Profil-Tab, das Profil öffnet dann (wie überall) das
// Bild oben rechts. Sonst gilt: Profil steht bewusst ganz rechts (letzter Tab) — alle übrigen, häufiger
// gebrauchten Tabs bleiben links davon in fester Reihenfolge. Verfügbarkeit
// ist ein eigener Tab statt Teil des Profils (vorher dort unten, ging neben
// Profilbild/Name optisch unter) und nur für Mitarbeiter sichtbar — Admins
// müssen keine Verfügbarkeit abgeben (§9/§11). Admins haben mehr Seiten, als
// nebeneinander passen: Backen, Stunden, Stundenzettel und Profil liegen dort
// gesammelt unter "Mehr".
export function NavBar({ employee }: { employee: Employee }) {
  const { pathname } = useLocation();
  const tab = (to: string, label: string, icon: ReactNode, active?: boolean) => (
    <NavLink key={to} to={to} className={({ isActive }) => (active ?? isActive ? "active" : "")}>
      {icon}
      {label}
    </NavLink>
  );
  return (
    <nav className="nav-bar" aria-label="Hauptnavigation">
      <div>
        {tab("/home", "Home", <IconHome />)}
        {tab("/kalender", "Kalender", <IconCalendar />)}
        {employee.role === "admin" ? (
          <>
            {tab("/admin/planung", "Planung", <IconSliders />)}
            {tab("/admin/mitarbeiter", "Team", <IconUsers />)}
            {tab("/mehr", "Mehr", <IconMore />, MORE_PATHS.includes(pathname))}
          </>
        ) : (
          <>
            {tab("/verfuegbarkeit", "Verfügbarkeit", <IconCheck />)}
            {employee.bake_team_id && tab("/backen", "Backen", <IconCake />)}
            {tab("/stunden", "Stunden", <IconClock />)}
            {!employee.bake_team_id && tab("/profil", "Profil", <IconUser />)}
          </>
        )}
      </div>
    </nav>
  );
}
