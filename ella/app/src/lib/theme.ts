import { useSyncExternalStore } from "react";

// Hell oder dunkel: eigene Wahl auf diesem Gerät, sonst dessen Einstellung.
// index.html setzt den Startwert mit derselben Regel.
export type Theme = "light" | "dark";
const KEY = "ella-theme";
const device = window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

const deviceTheme = (): Theme => (device.matches ? "dark" : "light");
const currentTheme = () => document.documentElement.dataset.theme as Theme;

function stored(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function apply(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content = theme === "dark" ? "#131716" : "#f3f5f4";
  listeners.forEach((l) => l());
}

device.addEventListener("change", () => {
  if (!stored()) apply(deviceTheme());
});

export function setTheme(theme: Theme) {
  try {
    // Passt die Wahl zum Gerät, folgt die App ihm wieder von selbst.
    if (theme === deviceTheme()) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, theme);
  } catch {
    // Ohne Speicher gilt die Wahl nur bis zum nächsten Laden.
  }
  apply(theme);
}

export const useTheme = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, currentTheme);
