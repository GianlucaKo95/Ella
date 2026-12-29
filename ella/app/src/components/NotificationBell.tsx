import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  type AppNotification,
  type Employee,
  fetchMyNotifications,
  markAllNotificationsRead,
  markNotificationRead
} from "../lib/supabase";
import { fmtDayShort } from "../lib/format";
import { IconBell } from "./icons";

// Fragt periodisch (alle 60s) sowie beim Öffnen des Panels die eigenen
// Benachrichtigungen ab, für die In-App-Glocke selbst reicht das. Eine echte
// Zustellung außerhalb der offenen App läuft separat über Web Push
// (lib/push.ts, Edge Function send-push) — diese Liste liest nur das dabei
// gleich mitgeschriebene notifications_log, kein eigener Push-Empfang hier.
export function NotificationBell({ employee }: { employee: Employee }) {
  const navigate = useNavigate();
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [open, setOpen] = useState(false);
  const loadedOnce = useRef(false);

  async function load() {
    const rows = await fetchMyNotifications(employee.id);
    setNotifications(rows);
    loadedOnce.current = true;
  }

  useEffect(() => {
    load();
    const interval = setInterval(load, 60_000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employee.id]);

  const unreadCount = notifications.filter((n) => !n.read_at).length;

  async function onOpen() {
    setOpen((o) => !o);
    if (!loadedOnce.current) await load();
  }

  // Feedback: "wenn ich oben auf die Glocke tippe und dann auf die
  // Benachrichtigung wäre es schön wenn die Benachrichtigung dann gelesen
  // ist und ich in die Kalenderansicht oder Backansicht springe um die es
  // geht" — n.link (von send-push beim Anlegen mitgeschrieben, s.
  // publishShiftMonth() in AdminPlanning.tsx) legt fest, wohin.
  async function onItemClick(n: AppNotification) {
    if (!n.read_at) {
      await markNotificationRead(n.id);
      setNotifications((prev) => prev.map((x) => (x.id === n.id ? { ...x, read_at: new Date().toISOString() } : x)));
    }
    if (n.link) {
      setOpen(false);
      navigate(n.link);
    }
  }

  async function onMarkAll() {
    await markAllNotificationsRead(employee.id);
    setNotifications((prev) => prev.map((x) => ({ ...x, read_at: x.read_at ?? new Date().toISOString() })));
  }

  return (
    <div>
      <button
        className="icon-btn"
        onClick={onOpen}
        aria-label={unreadCount > 0 ? `Benachrichtigungen, ${unreadCount} ungelesen` : "Benachrichtigungen"}
        aria-expanded={open}
      >
        <IconBell />
        {unreadCount > 0 && <span className="badge-dot">{unreadCount > 9 ? "9+" : unreadCount}</span>}
      </button>
      {open && (
        <>
          <div className="notif-backdrop" onClick={() => setOpen(false)} />
          <div className="notif-panel">
            <div className="notif-header">
              <h2>Benachrichtigungen</h2>
              {unreadCount > 0 && (
                <button className="btn text" onClick={onMarkAll}>
                  Alle gelesen
                </button>
              )}
            </div>
            {notifications.length === 0 && <p className="empty">Noch keine Benachrichtigungen</p>}
            {notifications.map((n) => (
              <button key={n.id} className={`notif-item${n.read_at ? "" : " unread"}`} onClick={() => onItemClick(n)}>
                {n.body}
                <span className="sub">
                  {fmtDayShort(new Date(n.sent_at))},{" "}
                  {new Date(n.sent_at).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
