-- Stundenzettel: Ist ein Abrechnungszeitraum vorbei, können Mitarbeiter ihn
-- nicht mehr ändern. Admins bleiben über "timesheet_entries_admin_all" (0038)
-- unbeschränkt, für Korrekturen.

-- Beginn des laufenden Abrechnungszeitraums nach deutscher Zeit, gleiche
-- Rechnung wie billingPeriod() in lib/dates.ts.
create or replace function current_billing_period_start()
returns date
language sql stable security definer set search_path = public
as $$
  select date_trunc('month', (now() at time zone 'Europe/Berlin')::date - (billing_period_start_day - 1))::date
         + (billing_period_start_day - 1)
  from app_settings
  where id = true;
$$;

-- Darf ich für diese Schicht bzw. dieses Datum (genau eins ist gesetzt) noch
-- etwas eintragen? Deckt auch ab: nur eigene Schichten, nichts im Voraus.
create or replace function can_edit_timesheet(entry_shift_id uuid, entry_date date)
returns boolean
language sql stable security definer set search_path = public
as $$
  select case
    when entry_shift_id is null then
      coalesce(
        entry_date between current_billing_period_start() and (now() at time zone 'Europe/Berlin')::date,
        false
      )
    else exists (
      select 1 from shifts s
      where s.id = entry_shift_id
        and s.employee_id = current_employee_id()
        and s.date >= current_billing_period_start()
    )
  end;
$$;

drop policy if exists "timesheet_entries_own_insert" on timesheet_entries;
create policy "timesheet_entries_own_insert" on timesheet_entries for insert
  with check (employee_id = current_employee_id() and can_edit_timesheet(shift_id, date));

drop policy if exists "timesheet_entries_own_update" on timesheet_entries;
create policy "timesheet_entries_own_update" on timesheet_entries for update
  using (employee_id = current_employee_id() and can_edit_timesheet(shift_id, date))
  with check (employee_id = current_employee_id() and can_edit_timesheet(shift_id, date));

drop policy if exists "timesheet_entries_own_delete" on timesheet_entries;
create policy "timesheet_entries_own_delete" on timesheet_entries for delete
  using (employee_id = current_employee_id() and shift_id is null and can_edit_timesheet(shift_id, date));
