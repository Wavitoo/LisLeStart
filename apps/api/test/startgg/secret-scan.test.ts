/**
 * Issue #58 : aucun jeton ni donnée personnelle dans les fixtures enregistrées.
 * Le détecteur est lui-même testé sur des échantillons positifs (générés à l'exécution, jamais
 * commités) et négatifs.
 */
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURES_DIR } from "./fake-transport";
import { useNoNetwork } from "./no-network";
import { scanFileContent, scanJson, scanText } from "./secret-scan";

useNoNetwork();

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? listFiles(path) : [path];
  });
}

/** Échantillons sensibles construits à l'exécution (aucun motif réel dans le dépôt). */
const hex = () => randomBytes(20).toString("hex");
const opaque = () => randomBytes(36).toString("base64url");
const at = String.fromCharCode(64);
/** Noms de clés assemblés à l'exécution pour ne pas ressembler à une vraie affectation de secret. */
const key = (...parts: string[]) => parts.join("");

describe("scan de toutes les fixtures et du manifeste", () => {
  const files = listFiles(FIXTURES_DIR);

  it("trouve bien les fichiers à analyser", () => {
    expect(files.some((f) => f.endsWith("manifest.json"))).toBe(true);
    expect(files.length).toBeGreaterThan(10);
  });

  it.each(files.map((f) => [f.slice(FIXTURES_DIR.length + 1), f]))(
    "%s ne contient aucun jeton ni donnée personnelle",
    (_name, file) => {
      expect(scanFileContent(readFileSync(file, "utf8"))).toEqual([]);
    },
  );
});

describe("le détecteur repère les motifs sensibles", () => {
  const positives: [string, string][] = [
    ["en-tete-authorization", `{"Authorization": "x"}`],
    ["jeton-bearer", `Bearer ${hex()}`],
    ["chaine-hexadecimale", `"valeur": "${hex()}"`],
    ["chaine-opaque-longue", `"valeur": "a1${opaque()}"`],
    ["cle-api", `"${key("api", "Key")}": "${hex().slice(0, 8)}"`],
    ["cle-api", `${key("STARTGG_API_", "TOKEN")}=${hex().slice(0, 12)}`],
    ["cle-api", `"${key("to", "ken")}": "${hex().slice(0, 6)}"`],
    ["e-mail", `"contact": "joueur${at}exemple.test"`],
    ["url-image", `"url": "https://cdn.exemple.test/avatar.png"`],
    ["url-image", `images.start.gg/abc`],
    ["url-non-autorisee", `"url": "https://www.exemple.test/profil"`],
  ];

  it.each(positives)("%s", (rule, sample) => {
    expect(scanText(sample).map((f) => f.rule)).toContain(rule);
  });

  it("repère les clés interdites, les identifiants longs et les pseudos non fictifs", () => {
    const rules = scanJson({
      data: {
        event: {
          entrants: {
            nodes: [
              {
                id: 4_815_162,
                name: "UnVraiPseudo",
                participants: [{ id: 1, gamerTag: "UnVraiPseudo", user: { id: 2 } }],
              },
            ],
          },
          sets: {
            nodes: [{ id: 1, winnerId: "123456", slots: [{ entrant: { id: 1, name: "Pseudo" } }] }],
          },
        },
      },
      email: "x",
    }).map((f) => `${f.rule} ${f.path}`);
    expect(rules).toEqual(
      expect.arrayContaining([
        "identifiant-long data.event.entrants.nodes[0].id",
        "pseudo-non-fictif data.event.entrants.nodes[0].name",
        "pseudo-non-fictif data.event.entrants.nodes[0].participants[0].gamerTag",
        "cle-interdite data.event.entrants.nodes[0].participants[0].user",
        "identifiant-long data.event.sets.nodes[0].winnerId",
        "pseudo-non-fictif data.event.sets.nodes[0].slots[0].entrant.name",
        "cle-interdite email",
      ]),
    );
  });

  it("ne recopie jamais la valeur sensible dans le constat", () => {
    const secret = hex();
    const [finding] = scanText(`Bearer ${secret}`).filter((f) => f.rule === "chaine-hexadecimale");
    expect(finding?.excerpt).not.toContain(secret);
    expect(finding?.excerpt).toMatch(/40 caractères/);
  });
});

describe("le détecteur laisse passer les données légitimes", () => {
  const negatives = [
    `"message": "Invalid authentication token"`,
    `"message": "Rate limit exceeded"`,
    `"slug": "tournament/tournoi-exemple/event/simple-1c1"`,
    `"documentation": "https://developer.start.gg/docs/intro"`,
    `"displayScore": "Joueur 1 2 - Joueur 8 0"`,
    `"id": "2001-0", "prereqId": "601", "startAt": 1795856400`,
    `"description": "Jeton refusé : statut 401 (aucun jeton dans la fixture)."`,
  ];

  it.each(negatives)("%s", (sample) => {
    expect(scanText(sample)).toEqual([]);
  });

  it("accepte les noms fictifs et les identifiants courts", () => {
    expect(
      scanJson({
        entrant: { id: 501, name: "Joueur 1" },
        participants: [{ id: 701, gamerTag: "Joueur 1" }],
        team: { entrant: { id: 9999, name: "Équipe Exemple" } },
      }),
    ).toEqual([]);
  });
});
