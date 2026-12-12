import type { ReactNode } from "react";
import { getCurrentUser } from "@/lib/api/server";
import { AppShell, type NavSection } from "./app-shell";

/*
 * Barre latérale publique (maquette web v2) : seules les pages livrées y figurent. Mes pronostics,
 * Groupes, Classements et Dashboard viendront avec leurs pages.
 */
const BROWSE: NavSection = {
  title: "Parcourir",
  items: [
    { href: "/", label: "Accueil", icon: "home" },
    { href: "/tournois", label: "Tournois", icon: "trophy" },
  ],
};
/** Pages liées au compte : affichées seulement une fois connecté. */
const COMMUNITY: NavSection = {
  title: "Communauté",
  items: [{ href: "/profil", label: "Badges et titres", icon: "medal" }],
};
const ADMIN: NavSection = {
  title: "Organisation",
  items: [{ href: "/admin", label: "Administration", icon: "shield" }],
};

/** Gabarit des pages publiques : barre latérale et contenu principal. */
export async function SiteShell({ children }: { children: ReactNode }) {
  const user = await getCurrentUser();
  return (
    <AppShell
      brand="Seedline"
      homeHref="/"
      navLabel="Navigation principale"
      sections={
        !user ? [BROWSE] : user.role === "admin" ? [BROWSE, COMMUNITY, ADMIN] : [BROWSE, COMMUNITY]
      }
      user={user}
    >
      <div className="flex flex-col gap-7">{children}</div>
    </AppShell>
  );
}
