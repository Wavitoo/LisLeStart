import type { BadgeProgress } from "@lislestart/shared";

/** Pictogramme de la maquette pour chaque famille de badge (public/icons). */
export function badgeIcon(id: string): string {
  if (id.startsWith("top-predictor")) return "crown";
  if (id.startsWith("streak")) return "flame";
  if (id.startsWith("pickem")) return "target";
  if (id.startsWith("marathon")) return "calendar";
  if (id.startsWith("exact")) return "eye";
  if (id.startsWith("perfect-bracket")) return "bracket";
  if (id.startsWith("group")) return "users";
  return "medal";
}

/** « 21/11 », à l'heure de Paris comme le reste du site. */
export function shortDate(iso: string): string {
  return new Intl.DateTimeFormat("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "Europe/Paris",
  }).format(new Date(iso));
}

/** Libellé du titre : « Meilleur pronostiqueur · Coupe d'automne ». */
export function titleLabel(badge: BadgeProgress): string {
  return badge.tournamentName ? `${badge.name} · ${badge.tournamentName}` : badge.name;
}
