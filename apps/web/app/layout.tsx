import type { Metadata } from "next";
import localFont from "next/font/local";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { parsePrefs, PREFS_COOKIE } from "@/lib/prefs";
import "./globals.css";

// Polices embarquées dans le dépôt (app/fonts) : le build ne dépend pas de Google Fonts
// et le navigateur ne fait aucune requête externe.
const display = localFont({
  src: "./fonts/barlow-condensed-700-latin.woff2",
  weight: "700",
  variable: "--font-barlow-condensed",
  display: "swap",
});
const sans = localFont({
  src: "./fonts/manrope-variable-latin.woff2",
  weight: "200 800",
  variable: "--font-manrope",
  display: "swap",
});
const mono = localFont({
  src: "./fonts/jetbrains-mono-variable-latin.woff2",
  weight: "100 800",
  variable: "--font-jetbrains-mono",
  display: "swap",
});

// Police pour les lecteurs dyslexiques : téléchargée seulement si elle est choisie (pas de préchargement).
const dys = localFont({
  src: [
    { path: "./fonts/opendyslexic-400.woff2", weight: "400" },
    { path: "./fonts/opendyslexic-700.woff2", weight: "700" },
  ],
  variable: "--font-opendyslexic",
  display: "swap",
  preload: false,
});

export const metadata: Metadata = {
  title: "Seedline",
  description: "Tournois et pronostics en direct",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const prefs = parsePrefs((await cookies()).get(PREFS_COOKIE)?.value);
  return (
    <html
      lang="fr"
      className={`${display.variable} ${sans.variable} ${mono.variable} ${dys.variable}`}
      data-theme={prefs.theme}
      data-font={prefs.font}
      data-text={prefs.text}
    >
      <body>
        <a className="skip-link" href="#contenu">
          Aller au contenu
        </a>
        {children}
      </body>
    </html>
  );
}
