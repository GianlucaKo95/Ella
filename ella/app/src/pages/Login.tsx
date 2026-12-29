import { useEffect, useState } from "react";
import {
  fetchLoginNames,
  findLoginName,
  setInitialPassword,
  signInWithName,
  type LoginName
} from "../lib/supabase";

export function Login() {
  const [names, setNames] = useState<LoginName[]>([]);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchLoginNames().then(setNames);
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const match = findLoginName(names, name);
    if (!match) {
      setError("Unbekannter Name");
      return;
    }

    setLoading(true);
    if (!match.has_account) {
      if (password.length < 6) {
        setError("Passwort muss mindestens 6 Zeichen haben");
        setLoading(false);
        return;
      }
      const createError = await setInitialPassword(match.id, password);
      if (createError) {
        setError(createError);
        setLoading(false);
        return;
      }
    }

    const signInError = await signInWithName(match.id, password);
    if (signInError) setError(signInError);
    setLoading(false);
  }

  return (
    <div className="app-shell" style={{ maxWidth: 400, paddingTop: "8vh" }}>
      <img className="login-logo" src="/logo.png" alt="Frau Ella Kaufladen &amp; Café" />
      <h1 style={{ textAlign: "center", marginBottom: 20 }}>Dienst- und Backplan</h1>
      <div className="card">
        <div>
          <form onSubmit={handleSubmit}>
            <label className="field">
              <span className="label">Name</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                autoFocus
                autoComplete="username"
              />
            </label>
            <label className="field">
              <span className="label">Passwort</span>
              <input
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoComplete="current-password"
              />
            </label>
            <label className="check" style={{ margin: "-8px 0 12px" }}>
              <input type="checkbox" checked={showPassword} onChange={(e) => setShowPassword(e.target.checked)} />
              Passwort anzeigen
            </label>
            {error && (
              <p className="alert" role="alert">
                {error}
              </p>
            )}
            <button className="btn full" type="submit" disabled={loading}>
              {loading ? "Anmelden…" : "Anmelden"}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
