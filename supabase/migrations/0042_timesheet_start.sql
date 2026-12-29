-- Ab wann Stunden erfasst werden. Frühere Abrechnungszeiträume blendet die App
-- unter "Stunden" und "Stundenzettel" aus (sie stünden sonst komplett auf 0).
-- Startwert: Beginn des laufenden Zeitraums beim Einspielen.
alter table app_settings add column if not exists timesheet_start date;
update app_settings set timesheet_start = current_billing_period_start() where timesheet_start is null;
