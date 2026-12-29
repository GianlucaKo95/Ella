import { useRef, useState } from "react";
import { removeMyAvatar, supabase, uploadMyAvatar, type Employee } from "../lib/supabase";
import { usePushToggle } from "../lib/push";
import { Vacations } from "../components/Vacations";
import { PasswordForm } from "../components/PasswordForm";
import { PushToggleButton } from "../components/PushToggleButton";
import { usePwaInstall } from "../lib/pwaInstall";
import { Avatar } from "../components/Avatar";
import { IconLogout } from "../components/icons";

export function Profil({ employee, onEmployeeChanged }: { employee: Employee; onEmployeeChanged?: () => void }) {
  const push = usePushToggle(employee.id);
  const pwaInstall = usePwaInstall();
  const [showIosHint, setShowIosHint] = useState(false);

  const [name, setName] = useState(employee.name);
  const [savingName, setSavingName] = useState(false);
  const [nameSaved, setNameSaved] = useState(false);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  async function saveName() {
    if (!name.trim() || name.trim() === employee.name) return;
    setSavingName(true);
    setNameSaved(false);
    const { error } = await supabase.rpc("update_my_name", { new_name: name.trim() });
    setSavingName(false);
    if (!error) {
      setNameSaved(true);
      onEmployeeChanged?.();
    }
  }

  async function handleAvatarFile(file: File) {
    setAvatarUploading(true);
    setAvatarError(null);
    const error = await uploadMyAvatar(file);
    setAvatarUploading(false);
    if (error) {
      setAvatarError(error);
    } else {
      onEmployeeChanged?.();
    }
  }

  async function handleAvatarRemove() {
    setAvatarUploading(true);
    setAvatarError(null);
    const error = await removeMyAvatar();
    setAvatarUploading(false);
    if (error) {
      setAvatarError(error);
    } else {
      onEmployeeChanged?.();
    }
  }

  return (
    <div>
      <div className="page-head">
        <h1>Profil</h1>
        <p>{employee.role === "admin" ? "Admin" : "Mitarbeiter"}</p>
      </div>

      <div className="card">
        <div className="actions" style={{ marginBottom: 16 }}>
          <Avatar name={employee.name} avatarUrl={employee.avatar_url} size={64} />
          <input
            ref={avatarInputRef}
            type="file"
            accept="image/*"
            style={{ display: "none" }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) handleAvatarFile(file);
            }}
          />
          <button className="btn quiet" onClick={() => avatarInputRef.current?.click()} disabled={avatarUploading}>
            {avatarUploading ? "Lädt hoch…" : "Foto ändern"}
          </button>
          {employee.avatar_url && (
            <button className="btn text" onClick={handleAvatarRemove} disabled={avatarUploading}>
              Entfernen
            </button>
          )}
        </div>
        {avatarError && <p className="alert">{avatarError}</p>}
        <label className="label" htmlFor="profil-name">
          Name
        </label>
        <div className="actions" style={{ flexWrap: "nowrap" }}>
          <input
            id="profil-name"
            className="grow"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setNameSaved(false);
            }}
          />
          <button className="btn" onClick={saveName} disabled={savingName || !name.trim() || name.trim() === employee.name}>
            Speichern
          </button>
        </div>
        {nameSaved && <p className="hint">Gespeichert</p>}
      </div>

      <section className="section">
        <h2>Urlaub</h2>
        <p className="hint">An Urlaubstagen wirst du nicht eingeplant. Die Admins bekommen eine Nachricht.</p>
        <Vacations employeeId={employee.id} employeeName={employee.name} self />
      </section>

      <section className="section">
        <h2>Passwort</h2>
        <PasswordForm employeeId={employee.id} name={employee.name} />
      </section>

      <section className="section">
        <h2>Benachrichtigungen</h2>
        <p className="hint">
          Meldet sich auf diesem Gerät, auch bei geschlossener App: wenn ein Plan veröffentlicht wird, bei Schichttausch und
          Ankündigungen und wenn vor der Abrechnung noch Stunden fehlen.
        </p>
        <PushToggleButton state={push.state} busy={push.busy} error={push.error} onToggle={push.toggle} />
      </section>

      {pwaInstall.status !== "unsupported" && (
        <section className="section">
          <h2>App installieren</h2>
          {pwaInstall.status === "installed" && <p className="hint">Ella ist auf diesem Gerät bereits installiert.</p>}
          {pwaInstall.status === "prompt" && (
            <>
              <p className="hint">Legt Ella mit eigenem Symbol auf den Home-Bildschirm, ohne Browser-Rahmen.</p>
              <button className="btn quiet" onClick={pwaInstall.install}>
                App installieren
              </button>
            </>
          )}
          {pwaInstall.status === "ios" && (
            <>
              <p className="hint">Auf dem iPhone geht das nur über das Teilen-Menü von Safari.</p>
              <button className="btn quiet" onClick={() => setShowIosHint((v) => !v)}>
                {showIosHint ? "Anleitung ausblenden" : "Anleitung anzeigen"}
              </button>
              {showIosHint && (
                <ol style={{ margin: "12px 0 0", paddingLeft: 20 }}>
                  <li>Unten in Safari auf das Teilen-Symbol tippen (Quadrat mit Pfeil nach oben)</li>
                  <li>„Zum Home-Bildschirm“ auswählen</li>
                  <li>Mit „Hinzufügen“ bestätigen</li>
                </ol>
              )}
            </>
          )}
        </section>
      )}

      <section className="section">
        <button className="btn text flush" onClick={() => supabase.auth.signOut()}>
          <IconLogout />
          Abmelden
        </button>
      </section>
    </div>
  );
}
