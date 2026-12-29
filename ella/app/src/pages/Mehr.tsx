import { Link } from "react-router-dom";
import type { Employee } from "../lib/supabase";
import { BackupStatus } from "../components/BackupStatus";
import { IconCake, IconChevronRight, IconClock, IconTimesheet, IconUser } from "../components/icons";

// Nur für Admins: acht Tabs passten nicht nebeneinander auf ein Handy ("Profil"
// war abgeschnitten) — die seltener gebrauchten Seiten liegen deshalb hier.
export function Mehr({ employee }: { employee: Employee }) {
  return (
    <div>
      <div className="page-head">
        <h1>Mehr</h1>
      </div>
      <div className="fold list">
        <Link className="row" to="/admin/stundenzettel">
          <IconTimesheet />
          <span className="grow">
            Stundenzettel
            <span className="sub">Stunden aller Mitarbeiter, CSV-Export</span>
          </span>
          <IconChevronRight />
        </Link>
        <Link className="row" to="/stunden">
          <IconClock />
          <span className="grow">
            Meine Stunden
            <span className="sub">Eigene Schichten bestätigen</span>
          </span>
          <IconChevronRight />
        </Link>
        {employee.bake_team_id && (
          <Link className="row" to="/backen">
            <IconCake />
            <span className="grow">
              Backen
              <span className="sub">Veröffentlichte Backtermine und Rezepte</span>
            </span>
            <IconChevronRight />
          </Link>
        )}
        <Link className="row" to="/profil">
          <IconUser />
          <span className="grow">
            Profil
            <span className="sub">Foto, Name, Urlaub, Passwort, Benachrichtigungen, Abmelden</span>
          </span>
          <IconChevronRight />
        </Link>
      </div>
      <BackupStatus />
    </div>
  );
}
