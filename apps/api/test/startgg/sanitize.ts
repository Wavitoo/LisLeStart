/**
 * Nettoyage d'une réponse start.gg avant d'en faire une fixture (issue #58).
 *
 * - Supprime les clés sensibles (e-mails, utilisateurs, avatars, adresses, en-têtes d'authentification…).
 * - Remplace pseudos, noms d'équipe, noms et slugs de tournoi par des valeurs fictives : « Joueur N »,
 *   « Équipe N », « Tournoi Exemple N », numérotées dans l'ordre de première apparition.
 * - Renumérote les identifiants en entiers courts avec une seule table, pour que les références
 *   (`winnerId`, `prereqId`, variables) restent cohérentes.
 * - Remplace par « [retiré] » toute chaîne qui ressemble encore à un jeton, un e-mail ou une URL.
 *
 * Déterministe (aucun aléa, aucune date) et idempotent : nettoyer deux fois donne le même résultat.
 */
import { FICTIVE_NAME, scanText } from "./secret-scan";

export const REMOVED = "[retiré]";

export interface Sanitizable {
  variables: Record<string, unknown>;
  body: unknown;
}

export interface SanitizeOptions {
  /** Valeurs exactes à effacer partout (le jeton utilisé pour l'enregistrement). */
  secrets?: readonly string[];
}

/** Clés supprimées avec leur valeur. Comparaison sans casse. */
export const DROPPED_KEYS: ReadonlySet<string> = new Set(
  [
    "authorization",
    "authorizations",
    "email",
    "phoneNumber",
    "birthday",
    "genderPronoun",
    "location",
    "images",
    "user",
    "player",
    "discriminator",
    "prefix",
    "token",
    "apiToken",
    "accessToken",
    "apiKey",
    "secret",
    "password",
    "cookie",
    "set-cookie",
    "venueAddress",
    "venueName",
    "postalCode",
    "addrState",
    "mapsPlaceId",
    "lat",
    "lng",
    "contactInfo",
    "primaryContact",
    "primaryContactType",
    "links",
    "owner",
    "admins",
    "hashtag",
    "shortSlug",
  ].map((k) => k.toLowerCase()),
);

/** En-têtes conservés ; tous les autres (dont Authorization et les cookies) sont supprimés. */
export const KEPT_HEADERS: ReadonlySet<string> = new Set([
  "content-type",
  "retry-after",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
]);

export function sanitizeHeaders(
  headers: Readonly<Record<string, string>>,
  options: SanitizeOptions = {},
): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (KEPT_HEADERS.has(lower)) kept[lower] = cleanString(value, options.secrets ?? []);
  }
  return kept;
}

function cleanString(value: string, secrets: readonly string[]): string {
  let out = value;
  for (const secret of secrets) if (secret) out = out.split(secret).join(REMOVED);
  return scanText(out).length > 0 ? REMOVED : out;
}

/** Table de pseudonymes : les valeurs déjà fictives réservent leur numéro et sont gardées. */
class Pseudonyms {
  private readonly table = new Map<string, string>();
  private readonly reserved = new Set<number>();
  private readonly pending: string[] = [];
  private next = 1;

  constructor(
    private readonly make: (n: number) => string,
    private readonly fictive: RegExp,
  ) {}

  see(original: string): void {
    if (this.table.has(original) || this.pending.includes(original)) return;
    const kept = this.fictive.exec(original);
    if (kept) {
      this.table.set(original, original);
      if (kept[1]) this.reserved.add(Number(kept[1]));
    } else {
      this.pending.push(original);
    }
  }

  /** Attribue les numéros libres dans l'ordre de première apparition. */
  freeze(): void {
    for (const original of this.pending) {
      while (this.reserved.has(this.next)) this.next++;
      this.table.set(original, this.make(this.next));
      this.reserved.add(this.next);
    }
    this.pending.length = 0;
  }

  has(original: string): boolean {
    return this.table.has(original) || this.pending.includes(original);
  }

  get(original: string): string {
    return this.table.get(original) ?? original;
  }

  /** Paires (original, pseudonyme) à remplacer dans le texte libre, les plus longues d'abord. */
  replacements(): [string, string][] {
    return [...this.table.entries()]
      .filter(([o, p]) => o !== p)
      .sort(([a], [b]) => b.length - a.length);
  }
}

type Json = unknown;

const TOURNAMENT_PATH = /(^|\.)tournament$|(^|\.)tournaments\.nodes\[\d+\]$/;
const ENTRANT_PATH = /(^|\.)entrant$|(^|\.)entrants\.nodes\[\d+\]$/;
const SLUG = /^tournament\/([^/]+)(\/.*)?$/;
/** Préfixe de sponsor dans un nom d'inscrit : « Sponsor | Pseudo ». */
const withoutPrefix = (name: string): string => name.split(" | ").pop() ?? name;

class Sanitizer {
  private readonly ids = new Map<number, number>();
  /** Noms complets avec préfixe de sponsor → nom sans préfixe (pour le texte libre). */
  private readonly aliases = new Map<string, string>();
  /** Inscrits cités sans leurs participants (slots, classements) : joueur ou équipe ? */
  private readonly undecided: string[] = [];
  private readonly people = new Pseudonyms((n) => `Joueur ${n}`, /^(?:Joueur|Participant) (\d+)$/);
  private readonly teams = new Pseudonyms((n) => `Équipe ${n}`, /^Équipe (\d+)$/);
  private readonly tournaments = new Pseudonyms(
    (n) => `Tournoi Exemple ${n}`,
    /^Tournoi Exemple (\d+)$/,
  );
  private readonly slugs = new Pseudonyms((n) => `tournoi-exemple-${n}`, /^tournoi-exemple-(\d+)$/);

  constructor(private readonly secrets: readonly string[]) {}

  run(input: Sanitizable): Sanitizable {
    this.collect(input.variables, "");
    this.collect(input.body, "");
    // Un inscrit cité sans participants est une équipe s'il a été vu comme tel ailleurs.
    for (const name of this.undecided) if (!this.teams.has(name)) this.people.see(name);
    for (const table of [this.people, this.teams, this.tournaments, this.slugs]) table.freeze();
    return {
      variables: this.transform(input.variables, "", "") as Record<string, unknown>,
      body: this.transform(input.body, "", ""),
    };
  }

  /** Premier passage : relève les noms à remplacer, dans l'ordre de première apparition. */
  private collect(value: Json, path: string): void {
    if (Array.isArray(value)) {
      value.forEach((v, i) => this.collect(v, `${path}[${i}]`));
      return;
    }
    if (value === null || typeof value !== "object") return;
    const object = value as Record<string, unknown>;
    for (const [key, child] of Object.entries(object)) {
      if (DROPPED_KEYS.has(key.toLowerCase())) continue;
      if (typeof child === "string") {
        if (key === "gamerTag") this.people.see(child);
        if (key === "name" && ENTRANT_PATH.test(path)) {
          const base = withoutPrefix(child);
          if (Array.isArray(object["participants"])) this.entrantTable(object).see(base);
          else this.undecided.push(base);
          if (withoutPrefix(child) !== child) this.aliases.set(child, withoutPrefix(child));
        }
        if (key === "name" && TOURNAMENT_PATH.test(path)) this.tournaments.see(child);
        const slug = SLUG.exec(child);
        if (key === "slug" && slug?.[1]) this.slugs.see(slug[1]);
      }
      this.collect(child, path ? `${path}.${key}` : key);
    }
  }

  private entrantTable(entrant: Record<string, unknown>): Pseudonyms {
    const participants = entrant["participants"];
    return Array.isArray(participants) && participants.length > 1 ? this.teams : this.people;
  }

  private entrantName(name: string): string {
    const base = withoutPrefix(name);
    return this.teams.has(base) ? this.teams.get(base) : this.people.get(base);
  }

  /** Second passage : construit la copie nettoyée. */
  private transform(value: Json, path: string, key: string): Json {
    if (Array.isArray(value)) return value.map((v, i) => this.transform(v, `${path}[${i}]`, key));
    if (value !== null && typeof value === "object") {
      const object = value as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [k, child] of Object.entries(object)) {
        if (DROPPED_KEYS.has(k.toLowerCase())) continue;
        const here = path ? `${path}.${k}` : k;
        if (typeof child === "string") out[k] = this.string(path, k, child);
        else out[k] = this.transform(child, here, k);
      }
      return out;
    }
    if (typeof value === "number" && isIdKey(key) && Number.isInteger(value)) return this.id(value);
    return value;
  }

  private string(path: string, key: string, value: string): string {
    if (key === "gamerTag") return this.people.get(value);
    if (key === "name" && ENTRANT_PATH.test(path)) return this.entrantName(value);
    if (key === "name" && TOURNAMENT_PATH.test(path)) return this.tournaments.get(value);
    if (key === "city") return "Ville Exemple";
    if (key === "slug") {
      const slug = SLUG.exec(value);
      if (slug?.[1]) return `tournament/${this.slugs.get(slug[1])}${this.cleanSlugTail(slug[2])}`;
    }
    if (isIdKey(key)) {
      if (/^\d+$/.test(value)) return String(this.id(Number(value)));
      return cleanString(
        value.replace(/\d{4,}/g, (digits) => String(this.id(Number(digits)))),
        this.secrets,
      );
    }
    if (key === "displayScore" || key === "message")
      return cleanString(this.freeText(value), this.secrets);
    return cleanString(value, this.secrets);
  }

  private cleanSlugTail(tail: string | undefined): string {
    return tail ? cleanString(tail, this.secrets) : "";
  }

  private freeText(value: string): string {
    let out = value;
    const aliases = [...this.aliases.entries()].sort(([a], [b]) => b.length - a.length);
    for (const [full, base] of aliases) {
      out = out.split(full).join(this.entrantName(base));
    }
    for (const table of [this.people, this.teams, this.tournaments, this.slugs]) {
      for (const [original, pseudonym] of table.replacements()) {
        out = out.split(original).join(pseudonym);
      }
    }
    return out;
  }

  private id(original: number): number {
    let mapped = this.ids.get(original);
    if (mapped === undefined) {
      mapped = this.ids.size + 1;
      this.ids.set(original, mapped);
    }
    return mapped;
  }
}

function isIdKey(key: string): boolean {
  return key === "id" || /Id$/.test(key);
}

export function sanitize(input: Sanitizable, options: SanitizeOptions = {}): Sanitizable {
  return new Sanitizer(options.secrets ?? []).run(input);
}

/** Vrai si le nom est déjà fictif (utile aux tests et au script d'enregistrement). */
export function isFictiveName(name: string): boolean {
  return FICTIVE_NAME.test(name);
}
