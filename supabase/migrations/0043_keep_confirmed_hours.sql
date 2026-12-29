-- Bestätigte Stunden dürfen nicht nebenbei verschwinden oder bei der falschen
-- Person landen. Bisher löschte "Schicht löschen" die Bestätigung per CASCADE
-- mit, "Wieder freigeben" nahm sie aus der Auswertung und eine Umbesetzung
-- schrieb sie der neuen Person gut. Wer das wirklich will, löscht vorher
-- bewusst die Bestätigung im Stundenzettel.

create or replace function shifts_keep_confirmed_hours() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- Nur eine echte Änderung von Person oder Datum zählt.
  if tg_op = 'UPDATE' then
    if new.employee_id is not distinct from old.employee_id and new.date = old.date then
      return new;
    end if;
  end if;
  if exists (select 1 from timesheet_entries where shift_id = old.id) then
    raise exception 'Für diese Schicht sind schon Stunden bestätigt. Lösche zuerst die Bestätigung im Stundenzettel.';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke execute on function shifts_keep_confirmed_hours() from public, anon, authenticated;

drop trigger if exists shifts_keep_confirmed_hours on shifts;
create trigger shifts_keep_confirmed_hours
  before delete or update of employee_id, date on shifts
  for each row execute function shifts_keep_confirmed_hours();

-- Zweite Sicherung an den Verweisen selbst. Mitarbeiter mit eingetragenen
-- Stunden lassen sich nur noch deaktivieren, nicht löschen.
alter table timesheet_entries drop constraint timesheet_entries_shift_id_fkey;
alter table timesheet_entries add constraint timesheet_entries_shift_id_fkey
  foreign key (shift_id) references shifts (id) on delete restrict;
alter table timesheet_entries drop constraint timesheet_entries_employee_id_fkey;
alter table timesheet_entries add constraint timesheet_entries_employee_id_fkey
  foreign key (employee_id) references employees (id) on delete restrict;
