import type { Metadata } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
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

export const metadata: Metadata = {
  title: "Seedline",
  description: "Tournois et pronostics en direct",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fr" className={`${display.variable} ${sans.variable} ${mono.variable}`}>
      <body>
        <a className="skip-link" href="#contenu">
          Aller au contenu
        </a>
        {children}
      </body>
    </html>
  );
}
