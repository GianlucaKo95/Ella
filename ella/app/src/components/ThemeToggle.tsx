import { setTheme, useTheme } from "../lib/theme";
import { IconMoon, IconSun } from "./icons";

export function ThemeToggle() {
  const dark = useTheme() === "dark";
  const label = dark ? "Helle Ansicht einschalten" : "Dunkle Ansicht einschalten";
  return (
    <button type="button" className="icon-btn" onClick={() => setTheme(dark ? "light" : "dark")} aria-label={label} title={label}>
      {dark ? <IconSun /> : <IconMoon />}
    </button>
  );
}
