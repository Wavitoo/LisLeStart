import type { ReactNode } from "react";
import { getCurrentUser } from "@/lib/api/server";
import { AppShell, type NavSection } from "./app-shell";

/* Barre latérale publique (maquette web v2). */
const BROWSE: NavSection = {
  title: "Parcourir",
  items: [
    { href: "/", label: "Accueil", icon: "home" },
    { href: "/tournois", label: "Tournois", icon: "trophy" },
    { href: "/classements", label: "Classements", icon: "chart" },
    { href: "/dashboard", label: "Dashboard", icon: "expand" },
  ],
};
/** Réglages d'affichage : accessibles même sans compte. */
const SETTINGS: NavSection = {
  title: "Préférences",
  items: [{ href: "/parametres", label: "Paramètres", icon: "eye" }],
};
/** Pages liées au compte : affichées seulement une fois connecté. */
const COMMUNITY: NavSection = {
  title: "Communauté",
  items: [
    { href: "/pronostics", label: "Mes pronostics", icon: "target" },
    { href: "/groupes", label: "Groupes", icon: "users" },
    { href: "/profil", label: "Badges et titres", icon: "medal" },
  ],
};
const ADMIN: NavSection = {
  title: "Organisation",
  items: [{ href: "/admin", label: "Administration", icon: "shield" }],
};

export async function SiteShell({ children }: { children: ReactNode }) {
  const user = await getCurrentUser();
  return (
    <AppShell
      brand="Seedline"
      homeHref="/"
      navLabel="Navigation principale"
      sections={
        !user
          ? [BROWSE, SETTINGS]
          : user.role === "admin"
            ? [BROWSE, COMMUNITY, ADMIN, SETTINGS]
            : [BROWSE, COMMUNITY, SETTINGS]
      }
      user={user}
    >
      <div className="flex flex-col gap-7">{children}</div>
    </AppShell>
  );
}
