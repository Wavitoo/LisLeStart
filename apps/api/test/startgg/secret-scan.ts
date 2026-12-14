/**
 * Détecteur de jetons et de données personnelles dans les fixtures start.gg (issue #58).
 *
 * Deux niveaux : des motifs sur le texte brut (jetons, e-mails, URL) et des règles sur la structure
 * JSON (clés interdites, identifiants trop longs pour être fictifs, pseudos non fictifs).
 * Les constats ne recopient jamais la valeur trouvée en entier : ils sont sûrs à afficher.
 */

export interface Finding {
  rule: string;
  /** Chemin JSON (`data.event.sets.nodes[0].id`) pour les règles structurelles. */
  path?: string;
  /** Extrait masqué : quelques caractères seulement. */
  excerpt: string;
}

/** Seule URL autorisée dans les fixtures : la documentation publique de start.gg. */
export const ALLOWED_URL_PREFIXES = ["https://developer.start.gg/"];

/** Un identifiant fictif est un entier court : au-delà, c'est probablement un vrai. */
export const MAX_FICTIVE_ID = 9999;

/** Pseudos et noms d'équipe considérés comme fictifs. */
export const FICTIVE_NAME = /^(Joueur|Équipe|Participant) \d+$|^Équipe Exemple( \d+)?$/;

const FORBIDDEN_KEYS = new Set(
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
  ].map((k) => k.toLowerCase()),
);

interface TextRule {
  rule: string;
  pattern: RegExp;
  /** Filtre supplémentaire sur la correspondance (réduit les faux positifs). */
  accept?: (match: string) => boolean;
}

const TEXT_RULES: TextRule[] = [
  { rule: "en-tete-authorization", pattern: /authorization/gi },
  { rule: "jeton-bearer", pattern: /\bbearer\b/gi },
  { rule: "chaine-hexadecimale", pattern: /\b[0-9a-f]{32,}\b/gi },
  {
    rule: "chaine-opaque-longue",
    pattern: /[A-Za-z0-9_+=-]{40,}/g,
    accept: (m) => /[0-9]/.test(m) && /[A-Za-z]/.test(m),
  },
  {
    rule: "cle-api",
    pattern:
      /["']?(?:api[_-]?key|api[_-]?token|access[_-]?token|auth[_-]?token|client[_-]?secret|secret|token|password)["']?\s*[:=]\s*["']?[^\s"',}]{4,}/gi,
  },
  { rule: "e-mail", pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { rule: "url-image", pattern: /https?:\/\/[^\s"']+\.(?:png|jpe?g|gif|webp|svg|avif)\b/gi },
  { rule: "url-image", pattern: /images\.start\.gg/gi },
  {
    rule: "url-non-autorisee",
    pattern: /https?:\/\/[^\s"']+/gi,
    accept: (m) => !ALLOWED_URL_PREFIXES.some((p) => m.startsWith(p)),
  },
];

/** Masque une valeur : 3 premiers caractères puis la longueur. */
export function mask(value: string): string {
  return `${value.slice(0, 3)}… (${value.length} caractères)`;
}

export function scanText(text: string): Finding[] {
  const findings: Finding[] = [];
  for (const { rule, pattern, accept } of TEXT_RULES) {
    for (const match of text.matchAll(pattern)) {
      if (accept && !accept(match[0])) continue;
      findings.push({ rule, excerpt: mask(match[0]) });
    }
  }
  return findings;
}

function isIdKey(key: string): boolean {
  return key === "id" || /Id$/.test(key);
}

export function scanJson(value: unknown, path = ""): Finding[] {
  const findings: Finding[] = [];
  if (Array.isArray(value)) {
    value.forEach((item, i) => findings.push(...scanJson(item, `${path}[${i}]`)));
    return findings;
  }
  if (value === null || typeof value !== "object") return findings;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const here = path ? `${path}.${key}` : key;
    if (FORBIDDEN_KEYS.has(key.toLowerCase())) {
      findings.push({ rule: "cle-interdite", path: here, excerpt: key });
    }
    if (isIdKey(key)) {
      const n = typeof child === "string" && /^\d+$/.test(child) ? Number(child) : child;
      if (typeof n === "number" && Math.abs(n) > MAX_FICTIVE_ID) {
        findings.push({ rule: "identifiant-long", path: here, excerpt: mask(String(child)) });
      }
    }
    if (key === "gamerTag" && child !== null && !FICTIVE_NAME.test(String(child))) {
      findings.push({ rule: "pseudo-non-fictif", path: here, excerpt: mask(String(child)) });
    }
    if (
      key === "name" &&
      typeof child === "string" &&
      /(^|\.)entrant$|entrants\.nodes\[\d+\]$/.test(path) &&
      !FICTIVE_NAME.test(child)
    ) {
      findings.push({ rule: "pseudo-non-fictif", path: here, excerpt: mask(child) });
    }
    findings.push(...scanJson(child, here));
  }
  return findings;
}

/** Analyse complète d'un fichier : texte brut, puis structure si c'est du JSON. */
export function scanFileContent(text: string): Finding[] {
  const findings = scanText(text);
  try {
    findings.push(...scanJson(JSON.parse(text) as unknown));
  } catch {
    // Pas du JSON : seuls les motifs textuels s'appliquent.
  }
  return findings;
}
