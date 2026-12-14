/**
 * Issue #58 : nettoyage des réponses start.gg. Échantillons 100 % synthétiques : les « vrais » pseudos
 * ci-dessous sont inventés et ne servent qu'à vérifier qu'ils disparaissent.
 */
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { useNoNetwork } from "./no-network";
import { REMOVED, sanitize, sanitizeHeaders, type Sanitizable } from "./sanitize";
import { scanFileContent } from "./secret-scan";

useNoNetwork();

const at = String.fromCharCode(64);
const token = randomBytes(16).toString("hex");

/** Réponse « brute » synthétique, avec tout ce qu'un vrai enregistrement pourrait contenir. */
function rawSample(): Sanitizable {
  const entrant = (id: number, name: string) => ({ id, name });
  return {
    variables: { slug: "tournament/grand-tournoi-imaginaire", eventId: 777_001 },
    body: {
      data: {
        tournament: {
          id: 555_123,
          name: "Grand Tournoi Imaginaire",
          slug: "tournament/grand-tournoi-imaginaire",
          city: "Ville Imaginaire",
          venueAddress: "12 rue Imaginaire",
          lat: 48.1,
          images: [{ url: "https://cdn.exemple.test/logo.png" }],
          owner: { id: 42_424_242, email: `orga${at}exemple.test` },
          events: [
            {
              id: 777_001,
              slug: "tournament/grand-tournoi-imaginaire/event/simple",
              entrants: {
                nodes: [
                  {
                    id: 900_001,
                    name: "Sponsor | Zephyrin",
                    participants: [
                      {
                        id: 910_001,
                        gamerTag: "Zephyrin",
                        prefix: "Sponsor",
                        email: `zephyrin${at}exemple.test`,
                        user: { id: 920_001, slug: "user/abcd1234" },
                        player: { id: 930_001, gamerTag: "Zephyrin" },
                      },
                    ],
                  },
                  {
                    id: 900_002,
                    name: "Les Inventés",
                    participants: [
                      { id: 910_002, gamerTag: "Ondine" },
                      { id: 910_003, gamerTag: "Basile" },
                    ],
                  },
                ],
              },
              sets: {
                nodes: [
                  {
                    id: 960_001,
                    winnerId: 900_001,
                    displayScore: "Sponsor | Zephyrin 2 - Les Inventés 1",
                    slots: [
                      {
                        id: "960001-0",
                        prereqId: "900001",
                        entrant: entrant(900_001, "Sponsor | Zephyrin"),
                      },
                      {
                        id: "960001-1",
                        prereqId: "900002",
                        entrant: entrant(900_002, "Les Inventés"),
                      },
                    ],
                  },
                ],
              },
              note: `jeton=${token}`,
              opaque: `x${randomBytes(30).toString("base64url")}9`,
            },
          ],
        },
      },
    },
  };
}

type Body = {
  data: { tournament: Record<string, unknown> & { events: Record<string, unknown>[] } };
};

describe("nettoyage", () => {
  const clean = sanitize(rawSample(), { secrets: [token] });
  const body = clean.body as Body;
  const event = body.data.tournament.events[0]!;
  const text = JSON.stringify(clean);

  it("supprime e-mails, utilisateurs, joueurs, avatars, adresses et préfixes", () => {
    for (const key of [
      "email",
      "user",
      "player",
      "images",
      "venueAddress",
      "lat",
      "owner",
      "prefix",
    ]) {
      expect(text, key).not.toContain(`"${key}"`);
    }
    expect(text).not.toContain(at);
    expect(text).not.toContain("cdn.exemple.test");
  });

  it("remplace pseudos, équipes, tournoi, slug et ville par des valeurs fictives", () => {
    for (const real of ["Zephyrin", "Ondine", "Basile", "Les Inventés", "Imaginaire", "Sponsor"]) {
      expect(text, real).not.toContain(real);
    }
    expect(body.data.tournament).toMatchObject({
      name: "Tournoi Exemple 1",
      slug: "tournament/tournoi-exemple-1",
      city: "Ville Exemple",
    });
    expect(event["slug"]).toBe("tournament/tournoi-exemple-1/event/simple");
    expect(event).toMatchObject({
      entrants: {
        nodes: [
          { name: "Joueur 1", participants: [{ gamerTag: "Joueur 1" }] },
          { name: "Équipe 1", participants: [{ gamerTag: "Joueur 2" }, { gamerTag: "Joueur 3" }] },
        ],
      },
    });
    expect(event).toMatchObject({
      sets: { nodes: [{ displayScore: "Joueur 1 2 - Équipe 1 1" }] },
    });
  });

  it("renumérote les identifiants en entiers courts en gardant les références", () => {
    expect(clean.variables).toEqual({ slug: "tournament/tournoi-exemple-1", eventId: 1 });
    expect(event["id"]).toBe(1);
    const sets = event["sets"] as { nodes: Record<string, unknown>[] };
    const set = sets.nodes[0]!;
    const entrants = (event["entrants"] as { nodes: { id: number }[] }).nodes;
    expect(set["winnerId"]).toBe(entrants[0]!.id);
    const slots = set["slots"] as { id: string; prereqId: string; entrant: { id: number } }[];
    expect(slots[0]!.entrant.id).toBe(entrants[0]!.id);
    expect(slots[0]!.prereqId).toBe(String(entrants[0]!.id));
    expect(slots[0]!.id).toBe(`${String(set["id"])}-0`);
    expect(
      Math.max(...[...text.matchAll(/"\w*[iI]d":\s*"?(\d+)/g)].map((m) => Number(m[1]))),
    ).toBeLessThan(100);
  });

  it("efface le jeton et les chaînes opaques", () => {
    expect(text).not.toContain(token);
    expect(event["note"]).toBe(`jeton=${REMOVED}`);
    expect(event["opaque"]).toBe(REMOVED);
  });

  it("le résultat passe le détecteur sans aucun constat", () => {
    expect(scanFileContent(JSON.stringify(clean.body, null, 2))).toEqual([]);
    expect(scanFileContent(JSON.stringify(clean.variables))).toEqual([]);
  });

  it("est déterministe", () => {
    expect(sanitize(rawSample(), { secrets: [token] })).toEqual(clean);
  });

  it("est idempotent", () => {
    expect(sanitize(clean, { secrets: [token] })).toEqual(clean);
  });

  it("ne modifie pas l'entrée", () => {
    const input = rawSample();
    const copy = JSON.parse(JSON.stringify(input)) as Sanitizable;
    sanitize(input);
    expect(input).toEqual(copy);
  });

  it("garde les noms déjà fictifs et ne réutilise pas leur numéro", () => {
    const out = sanitize({
      variables: {},
      body: {
        nodes: [
          { participants: [{ gamerTag: "Inventé" }] },
          { participants: [{ gamerTag: "Joueur 1" }] },
        ],
      },
    });
    expect(out.body).toEqual({
      nodes: [
        { participants: [{ gamerTag: "Joueur 2" }] },
        { participants: [{ gamerTag: "Joueur 1" }] },
      ],
    });
  });
});

describe("nettoyage des en-têtes", () => {
  it("ne garde que les en-têtes utiles et jamais Authorization ni les cookies", () => {
    const headers = sanitizeHeaders(
      {
        Authorization: `Bearer ${token}`,
        "Set-Cookie": "session=abc",
        "Content-Type": "application/json",
        "Retry-After": "60",
        "X-Request-Id": "abc",
      },
      { secrets: [token] },
    );
    expect(headers).toEqual({ "content-type": "application/json", "retry-after": "60" });
  });

  it("efface un jeton glissé dans un en-tête conservé", () => {
    expect(sanitizeHeaders({ "retry-after": token }, { secrets: [token] })).toEqual({
      "retry-after": REMOVED,
    });
  });
});
