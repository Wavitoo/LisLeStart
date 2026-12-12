import { TOURNAMENT_TIME_ZONE } from "@/lib/tournament/format";

/*
 * Champs datetime-local du back-office, toujours en heure de Paris : les actions serveur
 * tournent dans le fuseau du serveur (souvent UTC), on ne peut pas se fier à new Date(valeur).
 */

const PARTS = new Intl.DateTimeFormat("en-CA", {
  timeZone: TOURNAMENT_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** ISO 8601 → « 2026-12-13T18:00 » (heure de Paris), valeur d'un champ datetime-local. */
export function toParisInput(iso: string): string {
  const part = Object.fromEntries(PARTS.formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  return `${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}`;
}

/** « 2026-12-13T18:00 » (heure de Paris) → ISO 8601 UTC ; null si la valeur est mal formée. */
export function fromParisInput(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const asUtc = Date.parse(`${value}:00Z`);
  if (Number.isNaN(asUtc)) return null;
  // Décalage de Paris à cet instant (1 h l'hiver, 2 h l'été)
  const offset = Date.parse(`${toParisInput(new Date(asUtc).toISOString())}:00Z`) - asUtc;
  return new Date(asUtc - offset).toISOString();
}

const DATE_TIME = new Intl.DateTimeFormat("fr-FR", {
  timeZone: TOURNAMENT_TIME_ZONE,
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** « 13/12 18:00 », heure de Paris. */
export function formatDateTime(iso: string): string {
  return DATE_TIME.format(new Date(iso));
}
