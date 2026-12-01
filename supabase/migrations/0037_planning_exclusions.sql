-- Feedback: "Können wir irgendwas bauen, das auf Knopfdruck die
-- Dienstplan-Planung macht nach der Rückmeldung der Mitarbeiter und möglichst
-- gleich verteilt? Aber ich in den Einstellungen vielleicht noch Ausschlüsse
-- festlegen kann?"
--
-- Regeln, die die automatische Dienstplan-Besetzung (lib/autoPlan.ts) zusätzlich
-- zur Verfügbarkeit einhält. Drei Arten:
--   'shift_kind' : Person nie in dieser Schichtart (Früh/Küche, Früh/Service, Spät)
--   'weekday'    : Person nie an diesem Wochentag (0 = Montag .. 6 = Sonntag)
--   'together'   : Person nie zusammen mit einer anderen in derselben Schicht
-- Nur Admins lesen/schreiben (reine Planungs-Hilfe, nichts für Mitarbeiter).
create table planning_exclusions (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('shift_kind', 'weekday', 'together')),
  employee_id uuid not null references employees (id) on delete cascade,
  other_employee_id uuid references employees (id) on delete cascade,
  shift_kind text check (shift_kind in ('frueh_kueche', 'frueh_service', 'spaet')),
  day_of_week smallint check (day_of_week between 0 and 6),
  created_at timestamptz not null default now(),
  constraint exclusion_fields_match_kind check (
    (kind = 'shift_kind' and shift_kind is not null and other_employee_id is null and day_of_week is null) or
    (kind = 'weekday' and day_of_week is not null and other_employee_id is null and shift_kind is null) or
    (kind = 'together' and other_employee_id is not null and other_employee_id <> employee_id
       and shift_kind is null and day_of_week is null)
  )
);

create index on planning_exclusions (employee_id);

alter table planning_exclusions enable row level security;

create policy "planning_exclusions_admin" on planning_exclusions for all
  using (is_admin()) with check (is_admin());
