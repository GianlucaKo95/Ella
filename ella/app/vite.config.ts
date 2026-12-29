import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  // Absolut statt "./": Ella läuft auf eigenem Port an der Wurzel. Mit
  // relativen Pfaden suchte ein Neuladen auf /admin/… die Dateien unter
  // /admin/assets/ und die Seite blieb leer.
  base: "/",
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      // injectManifest statt generateSW: eigener Service-Worker-Quellcode
      // (src/sw.ts) nötig, damit ein `push`-Event-Handler für echte Web-Push-
      // Benachrichtigungen möglich ist — generateSW erlaubt keinen eigenen
      // Event-Listener-Code. injectRegister aus, da main.tsx die Registrierung
      // jetzt selbst über `virtual:pwa-register` übernimmt (nötig, damit eine
      // neu ausgelieferte Version automatisch nachgeladen wird, statt bis zum
      // manuellen Neustart der App im alten, zwischengespeicherten Stand
      // hängen zu bleiben).
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      injectRegister: false,
      manifest: {
        name: "Ella",
        short_name: "Ella",
        description: "Schicht- und Backplanung für Café Ella",
        theme_color: "#2f7358",
        background_color: "#f3f5f4",
        display: "standalone",
        icons: [
          { src: "app-icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "app-icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          // Android schneidet Icons rund zu: eigene Fassung mit mehr Rand.
          { src: "app-icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }
        ]
      }
    })
  ]
});
