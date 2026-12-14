/**
 * Minimisation à la source (conditions d'utilisation : le minimum de données) : chaque document
 * GraphQL ne sélectionne que des champs de la liste blanche, et aucun champ personnel.
 */
import { describe, expect, it } from "vitest";
import {
  selectedFields,
  STARTGG_ALLOWED_FIELDS,
  STARTGG_QUERIES,
} from "../../src/connectors/startgg/startgg.queries";
import { useNoNetwork } from "../startgg/no-network";
import { harness } from "./helpers";

useNoNetwork();

/**
 * Champs personnels ou de contact qu'aucune requête ne doit demander. (`minPlayers` et
 * `maxPlayers` sont des tailles d'équipe, pas des joueurs : seuls `player(s)` sont visés.)
 */
const FORBIDDEN =
  /email|firstname|lastname|name(first|last)|realname|gamertag|prefix|image|avatar|photo|banner|picture|social|authorization|twitter|discord|twitch|youtube|address|venue|city|country|postal|state_?province|location|user|^players?$|playerid|participant|contact|phone|birth|gender|pronoun|bio|url|links?$/i;

describe("liste blanche des champs demandés à start.gg", () => {
  it.each(Object.entries(STARTGG_QUERIES))("%s : uniquement des champs autorisés", (_, doc) => {
    const fields = selectedFields(doc);
    expect(fields.length).toBeGreaterThan(0);
    expect(fields.filter((f) => !STARTGG_ALLOWED_FIELDS.has(f))).toEqual([]);
    expect(fields.filter((f) => FORBIDDEN.test(f))).toEqual([]);
  });

  it("la liste blanche elle-même ne contient aucun champ personnel", () => {
    expect([...STARTGG_ALLOWED_FIELDS].filter((f) => FORBIDDEN.test(f))).toEqual([]);
  });

  it("le vérificateur repère un champ interdit ajouté à un document", () => {
    const doc = STARTGG_QUERIES.EventEntrants.replace(
      "initialSeedNum",
      "initialSeedNum participants { gamerTag user { id } }",
    );
    const extra = selectedFields(doc).filter((f) => !STARTGG_ALLOWED_FIELDS.has(f));
    expect(extra).toEqual(["participants", "gamerTag", "user"]);
  });

  it("refuse alias, fragments et directives (non vérifiables)", () => {
    expect(() => selectedFields("query X { event { mail: email } }")).toThrow();
    expect(() => selectedFields("query X { event { ...F } }")).toThrow();
    expect(() => selectedFields("query X { event { id @include(if: true) } }")).toThrow();
  });

  it("le connecteur n'envoie que ces documents, tels quels", async () => {
    const h = harness();
    await h.connector.fetchEvent("tournament/tournoi-exemple/event/simple-1c1");
    const sent = new Set(h.transport.requests.map((r) => r.query));
    for (const query of sent) {
      expect(Object.values(STARTGG_QUERIES)).toContain(query);
    }
    expect(h.transport.requests.map((r) => r.operationName)).not.toContain("SetById");
  });
});
