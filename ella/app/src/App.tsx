import { useEffect, useState } from "react";
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { supabase, fetchCurrentEmployee, type Employee } from "./lib/supabase";
import { NotificationBell } from "./components/NotificationBell";
import { ThemeToggle } from "./components/ThemeToggle";
import { NavBar } from "./components/NavBar";
import { Avatar } from "./components/Avatar";
import { Brand } from "./components/ui";
import { Login } from "./pages/Login";
import { Home } from "./pages/Home";
import { Kalender } from "./pages/Kalender";
import { Verfuegbarkeit } from "./pages/Verfuegbarkeit";
import { Profil } from "./pages/Profil";
import { Backen } from "./pages/Backen";
import { Mehr } from "./pages/Mehr";
import { Stunden } from "./pages/Stunden";
import { AdminPlanning } from "./pages/AdminPlanning";
import { AdminEmployees } from "./pages/AdminEmployees";
import { AdminStundenzettel } from "./pages/AdminStundenzettel";

// React Router scrollt beim Wechsel der Seite (Navbar-Tabs) nicht von selbst
// nach oben — ohne das bleibt man z. B. nach dem Wechsel von einer lang
// gescrollten Kalenderansicht mittendrin auf der neuen Seite stehen.
function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

export default function App() {
  const [employee, setEmployee] = useState<Employee | null | undefined>(undefined);

  async function refresh() {
    const emp = await fetchCurrentEmployee();
    setEmployee(emp);
  }

  useEffect(() => {
    refresh();
    const { data: sub } = supabase.auth.onAuthStateChange(() => refresh());
    return () => sub.subscription.unsubscribe();
  }, []);

  if (employee === undefined) {
    return (
      <div className="app-shell">
        <p className="soft">Lädt…</p>
      </div>
    );
  }

  if (!employee) {
    return <Login />;
  }

  return (
    <BrowserRouter>
      <ScrollToTop />
      <div className="app-shell">
        <header className="brand-header">
          <Brand />
          <div className="who">
            <ThemeToggle />
            <NotificationBell employee={employee} />
            <Link className="avatar-link" to="/profil" aria-label={`Profil von ${employee.name}`}>
              <Avatar name={employee.name} avatarUrl={employee.avatar_url} />
            </Link>
          </div>
        </header>
        <NavBar employee={employee} />
        <Routes>
          <Route path="/home" element={<Home employee={employee} />} />
          <Route path="/kalender" element={<Kalender employee={employee} />} />
          {employee.role !== "admin" && <Route path="/verfuegbarkeit" element={<Verfuegbarkeit employee={employee} />} />}
          <Route path="/profil" element={<Profil employee={employee} onEmployeeChanged={refresh} />} />
          {employee.bake_team_id && <Route path="/backen" element={<Backen employee={employee} />} />}
          <Route path="/stunden" element={<Stunden employee={employee} />} />
          {employee.role === "admin" && (
            <>
              <Route path="/mehr" element={<Mehr employee={employee} />} />
              <Route path="/admin/planung" element={<AdminPlanning employee={employee} />} />
              <Route path="/admin/mitarbeiter" element={<AdminEmployees currentEmployeeId={employee.id} />} />
              <Route path="/admin/stundenzettel" element={<AdminStundenzettel />} />
            </>
          )}
          <Route path="*" element={<Navigate to="/home" replace />} />
        </Routes>
      </div>
    </BrowserRouter>
  );
}
