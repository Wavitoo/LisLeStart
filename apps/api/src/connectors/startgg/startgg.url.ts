/**
 * Analyse stricte d'une URL ou d'une référence start.gg. Fonction pure : l'URL n'est JAMAIS
 * appelée, on en extrait seulement le chemin public du tournoi et, s'il y est, de l'événement.
 */
import { InvalidReferenceError } from "../connector.errors";

export interface StartggReference {
  /** « tournament/<slug> » : variable `slug` de la requête TournamentBySlug. */
  tournamentSlug: string;
  /** « tournament/<slug>/event/<slug> », ou null si l'URL vise le tournoi entier. */
  eventSlug: string | null;
}

export const STARTGG_HOSTS = ["start.gg", "www.start.gg"] as const;
export const STARTGG_PUBLIC_ORIGIN = "https://www.start.gg";
const MAX_INPUT_LENGTH = 500;
/** Un segment de chemin public : lettres, chiffres, tiret et souligné (pas de %, pas de point). */
const SLUG = /^[a-z0-9][a-z0-9_-]{0,99}$/i;

const invalid = (message: string, field: "url" | "reference") =>
  new InvalidReferenceError(message, field);

function fromSegments(
  segments: string[],
  field: "url" | "reference",
  strict: boolean,
): StartggReference {
  const [kind, tournament, eventKeyword, event, ...rest] = segments;
  if (kind !== "tournament" || tournament === undefined) {
    throw invalid(
      "Lien start.gg non reconnu : il doit viser un tournoi, par exemple " +
        "https://www.start.gg/tournament/nom-du-tournoi/event/nom-de-l-evenement.",
      field,
    );
  }
  if (!SLUG.test(tournament)) {
    throw invalid("Nom de tournoi invalide dans le lien start.gg.", field);
  }
  const tournamentSlug = `tournament/${tournament.toLowerCase()}`;
  if (eventKeyword !== "event") {
    // Sous-page du tournoi (/details, /events…) : le tournoi entier ; une référence est stricte
    if (strict && eventKeyword !== undefined) {
      throw invalid(
        "Référence invalide : « tournament/<tournoi> » ou « tournament/<tournoi>/event/<événement> ».",
        field,
      );
    }
    return { tournamentSlug, eventSlug: null };
  }
  if (event === undefined || event === "") {
    throw invalid(
      "Le lien vise un événement sans le nommer : ajoute son nom après « /event/ ».",
      field,
    );
  }
  if (!SLUG.test(event)) {
    throw invalid("Nom d'événement invalide dans le lien start.gg.", field);
  }
  if (strict && rest.length > 0) {
    throw invalid(
      "Référence invalide : « tournament/<tournoi> » ou « tournament/<tournoi>/event/<événement> ».",
      field,
    );
  }
  return { tournamentSlug, eventSlug: `${tournamentSlug}/event/${event.toLowerCase()}` };
}

/**
 * URL publique start.gg → référence. Formes acceptées : http(s), avec ou sans « www », avec ou
 * sans barre finale, paramètres et fragment ignorés, sous-chemins (/brackets/…, /overview…).
 * @throws InvalidReferenceError (400) dans tous les autres cas.
 */
export function parseStartggUrl(input: unknown): StartggReference {
  if (typeof input !== "string" || input.trim() === "") {
    throw invalid("Colle le lien d'un tournoi start.gg.", "url");
  }
  const text = input.trim();
  if (text.length > MAX_INPUT_LENGTH) {
    throw invalid(`Lien trop long (${MAX_INPUT_LENGTH} caractères au plus).`, "url");
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw invalid("Ce n'est pas un lien valide : il doit commencer par https://.", "url");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw invalid("Seuls les liens http ou https sont acceptés.", "url");
  }
  if (url.username !== "" || url.password !== "") {
    throw invalid("Un lien start.gg ne contient jamais d'identifiants de connexion.", "url");
  }
  if (!(STARTGG_HOSTS as readonly string[]).includes(url.hostname) || url.port !== "") {
    throw invalid("Seuls les liens de start.gg (start.gg ou www.start.gg) sont acceptés.", "url");
  }
  const segments = url.pathname.split("/").filter((s) => s !== "");
  return fromSegments(segments, "url", false);
}

/** Référence renvoyée par la recherche ou l'aperçu (« tournament/x[/event/y] »). */
export function parseStartggReference(input: unknown): StartggReference {
  if (typeof input !== "string" || input.trim() === "") {
    throw invalid("Référence manquante.", "reference");
  }
  const text = input.trim();
  if (text.length > MAX_INPUT_LENGTH || text.includes("://")) {
    throw invalid(
      "Référence invalide : « tournament/<tournoi> » ou « tournament/<tournoi>/event/<événement> ».",
      "reference",
    );
  }
  return fromSegments(text.split("/"), "reference", true);
}

/** Lien public à partir d'un chemin stocké ; null si le chemin n'a pas la forme attendue. */
export function startggPublicUrl(slug: string | null): string | null {
  if (slug === null) return null;
  try {
    const { tournamentSlug, eventSlug } = parseStartggReference(slug);
    return `${STARTGG_PUBLIC_ORIGIN}/${eventSlug ?? tournamentSlug}`;
  } catch {
    return null;
  }
}
