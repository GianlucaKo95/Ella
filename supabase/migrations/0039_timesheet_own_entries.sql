-- Stundenzettel: Mitarbeiter können zusätzlich zu ihren geplanten Schichten
-- eigene Zeiten mit frei gewähltem Datum eintragen (z.B. eingesprungen,
-- Einkauf, Inventur). Solche Zeilen haben kein shift_id, dafür ein eigenes
-- Datum; bei Einträgen zu einer Schicht kommt das Datum weiter von dort.

alter table timesheet_entries alter column shift_id drop not null;
alter table timesheet_entries add column date date;
alter table timesheet_entries add constraint timesheet_entries_shift_or_date
  check (num_nonnulls(shift_id, date) = 1);

create index on timesheet_entries (date) where shift_id is null;

-- Eigene Zeiten nur für sich selbst und nicht im Voraus. "Heute" nach
-- deutscher Zeit, die Datenbank selbst rechnet in UTC.
-- Ersetzt beide Policies aus 0038 vollständig, inklusive der Schicht-Prüfung
-- beim Bearbeiten — egal, in welcher Fassung 0038 eingespielt wurde.
drop policy if exists "timesheet_entries_own_insert" on timesheet_entries;
create policy "timesheet_entries_own_insert" on timesheet_entries for insert
  with check (
    employee_id = current_employee_id()
    and (
      (shift_id is null and date <= (now() at time zone 'Europe/Berlin')::date)
      or exists (
        select 1 from shifts s
        where s.id = timesheet_entries.shift_id and s.employee_id = current_employee_id()
      )
    )
  );

drop policy if exists "timesheet_entries_own_update" on timesheet_entries;
create policy "timesheet_entries_own_update" on timesheet_entries for update
  using (employee_id = current_employee_id())
  with check (
    employee_id = current_employee_id()
    and (
      (shift_id is null and date <= (now() at time zone 'Europe/Berlin')::date)
      or exists (
        select 1 from shifts s
        where s.id = timesheet_entries.shift_id and s.employee_id = current_employee_id()
      )
    )
  );

-- Selbst eingetragene Zeiten darf man auch wieder löschen, Bestätigungen zu
-- geplanten Schichten nur korrigieren.
create policy "timesheet_entries_own_delete" on timesheet_entries for delete
  using (employee_id = current_employee_id() and shift_id is null);
