-- Digitale Stundenzettel: Mitarbeiter bestätigen pro (eigener, bereits
-- veröffentlichter) Schicht die tatsächlich gearbeitete Zeit inkl. Pause,
-- der Admin sieht/exportiert alle Einträge für die Lohnabrechnung.
--
-- Bewusst 1:1 an eine konkrete shifts-Zeile gebunden (nicht frei erfasst):
-- so bleibt die Zuordnung zu Datum/Mitarbeiter/geplanter Zeit eindeutig und
-- es kann kein Stundenzettel für eine nicht existierende Schicht entstehen.

create table timesheet_entries (
  id uuid primary key default gen_random_uuid(),
  shift_id uuid not null unique references shifts (id) on delete cascade,
  employee_id uuid not null references employees (id) on delete cascade,
  actual_start time not null,
  actual_end time not null,
  break_minutes smallint not null default 0 check (break_minutes >= 0),
  note text,
  submitted_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index on timesheet_entries (employee_id);

alter table timesheet_entries enable row level security;

-- Mitarbeiter sieht nur eigene Einträge, Admin alle (für Export/Lohnabrechnung).
create policy "timesheet_entries_select" on timesheet_entries for select
  using (employee_id = current_employee_id() or is_admin());

-- Mitarbeiter darf nur für sich selbst und nur für eine ihm tatsächlich
-- zugewiesene Schicht einen Stundenzettel anlegen (verhindert, dass jemand
-- Stunden für eine fremde Schicht einträgt).
create policy "timesheet_entries_own_insert" on timesheet_entries for insert
  with check (
    employee_id = current_employee_id()
    and exists (
      select 1 from shifts
      where id = shift_id and employee_id = current_employee_id()
    )
  );

-- Nachträgliche Korrektur der eigenen Angaben bleibt möglich. Gleiche
-- Schicht-Prüfung wie beim Anlegen, damit ein Eintrag nicht per Update auf
-- eine fremde Schicht umgehängt werden kann.
create policy "timesheet_entries_own_update" on timesheet_entries for update
  using (employee_id = current_employee_id())
  with check (
    employee_id = current_employee_id()
    and exists (
      select 1 from shifts
      where id = shift_id and employee_id = current_employee_id()
    )
  );

-- Admin darf zusätzlich alles (u.a. löschen, z.B. bei Korrekturen).
create policy "timesheet_entries_admin_all" on timesheet_entries for all
  using (is_admin()) with check (is_admin());
