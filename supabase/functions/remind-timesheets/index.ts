// Supabase Edge Function: erinnert per Push an unbestätigte Schichten kurz vor
// Ende des Abrechnungszeitraums. Wird täglich von pg_cron aufgerufen
// (Einrichtung: README, "Erinnerung an offene Stunden").
//
// Wer wann erinnert wird, entscheidet claim_timesheet_reminders() in der
// Datenbank (Migration 0041). Die Function kommt ohne Anmeldung aus: Sie nimmt
// nichts entgegen, und pro Person und Tag entsteht höchstens eine Erinnerung,
// egal wie oft sie aufgerufen wird.

import { createClient } from "jsr:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

webpush.setVapidDetails(
  Deno.env.get("VAPID_SUBJECT") ?? "mailto:admin@example.com",
  Deno.env.get("VAPID_PUBLIC_KEY")!,
  Deno.env.get("VAPID_PRIVATE_KEY")!
);

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
  const { data, error } = await admin.rpc("claim_timesheet_reminders");
  if (error) {
    console.error(error);
    return jsonResponse({ error: "Erinnerungen konnten nicht ermittelt werden" }, 500);
  }
  const reminders = (data ?? []) as { employee_id: string; body: string }[];
  if (reminders.length === 0) return jsonResponse({ ok: true, reminded: 0, pushed: 0 });

  const bodyByEmployee = new Map(reminders.map((r) => [r.employee_id, r.body]));
  const { data: subscriptions } = await admin
    .from("push_subscriptions")
    .select("id, employee_id, endpoint, p256dh, auth")
    .in("employee_id", [...bodyByEmployee.keys()]);

  const subs = subscriptions ?? [];
  const results = await Promise.allSettled(
    subs.map((sub) =>
      webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify({ title: "Stunden bestätigen", body: bodyByEmployee.get(sub.employee_id), url: "/stunden" })
      )
    )
  );

  // 404/410 = Abo beim Push-Dienst nicht mehr gültig, wie in send-push aufräumen.
  const stale = subs.filter((_, i) => {
    const r = results[i];
    const status = r.status === "rejected" ? (r.reason as { statusCode?: number })?.statusCode : undefined;
    return status === 404 || status === 410;
  });
  if (stale.length > 0) {
    await admin.from("push_subscriptions").delete().in("id", stale.map((s) => s.id));
  }

  return jsonResponse({
    ok: true,
    reminded: reminders.length,
    pushed: results.filter((r) => r.status === "fulfilled").length
  });
});
