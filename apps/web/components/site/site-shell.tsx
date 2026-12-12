import type { ReactNode } from "react";
import { getCurrentUser } from "@/lib/api/server";
import { AppShell, type NavSection } from "./app-shell";

/*
 * Barre latérale publique (maquette web v2) : seules les pages livrées y figurent. Mes pronostics,
 * Classements, Badges et Dashboard viendront avec leurs pages.
 */
const BROWSE: NavSection = {
  title: "Parcourir",
  items: [
    { href: "/", label: "Accueil", icon: "home" },
    { href: "/tournois", label: "Tournois", icon: "trophy" },
  ],
};
const COMMUNITY: NavSection = {
  title: "Communauté",
  items: [{ href: "/groupes", label: "Groupes", icon: "users" }],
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
      sections={[BROWSE, COMMUNITY, ...(user?.role === "admin" ? [ADMIN] : [])]}
      user={user}
    >
      <div className="flex flex-col gap-7">{children}</div>
    </AppShell>
  );
}
