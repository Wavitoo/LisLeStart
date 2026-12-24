/**
 * Connecteur start.gg avec un client simulé : limites d'import, phases non prises en charge,
 * événements absents ou multiples. Aucune requête réseau, données fictives.
 */
import { describe, expect, it } from "vitest";
import { ImportTooLargeError } from "../../src/connectors/connector.errors";
import { StartggConnector } from "../../src/connectors/startgg/startgg.connector";

const LIMITS = { maxParticipants: 4, maxMatches: 8 };

function connector(
  events: object[],
  phases: { event: object | null } = {
    event: {
      phases: [{ id: 1, name: null, bracketType: "CUSTOM" }],
      sets: { pageInfo: { total: 20 } },
    },
  },
  pages: (total: number) => unknown[] = () => [],
) {
  const client = {
    query: async (operation: string) =>
      operation === "TournamentBySlug"
        ? { tournament: { id: 1, name: null, slug: null, events } }
        : phases,
    paginate: async (
      _op: string,
      _vars: object,
      _key: string,
      _pick: unknown,
      onTotal?: (total: number) => void,
    ) => {
      onTotal?.(10);
      return pages(10);
    },
    quota: async () => null,
  };
  return new StartggConnector(client as never, LIMITS);
}

const event = (over: object = {}) => ({
  id: 2,
  name: "Principal",
  slug: "tournament/t/event/e",
  numEntrants: 10,
  ...over,
});

describe("aperçu d'import : avertissements", () => {
  it("phase non prise en charge, trop d'inscrits et de sets", async () => {
    const preview = await connector([event()]).resolve({ reference: "tournament/t" });
    expect(preview.warnings.map((w) => w.code)).toEqual([
      "phase_unsupported",
      "no_supported_phase",
      "too_large",
      "too_large",
    ]);
    expect(preview.selected).toMatchObject({
      unsupportedPhases: [{ name: "Phase", type: "CUSTOM" }],
    });
    expect(preview.tournament.name).toBe("(sans nom)");
  });

  it("plusieurs événements : choix demandé ; aucun : signalé ; phases introuvables", async () => {
    const many = await connector([event(), event({ id: 3, slug: "tournament/t/event/f" })]).resolve(
      {
        reference: "tournament/t",
      },
    );
    expect(many.warnings.map((w) => w.code)).toEqual(["choose_event"]);
    const none = await connector([]).resolve({ reference: "tournament/t" });
    expect(none.warnings.map((w) => w.code)).toEqual(["no_event"]);
    await expect(
      connector([event()], { event: null }).resolve({ reference: "tournament/t" }),
    ).rejects.toThrow(/introuvable/);
  });
});

describe("import complet : limites", () => {
  it("trop d'inscrits annoncés, trop de sets, phases introuvables", async () => {
    await expect(connector([event()]).fetchEvent("tournament/t/event/e")).rejects.toBeInstanceOf(
      ImportTooLargeError,
    );
    const fewer = event({ numEntrants: 2 });
    await expect(connector([fewer]).fetchEvent("tournament/t/event/e")).rejects.toBeInstanceOf(
      ImportTooLargeError,
    );
    await expect(
      connector([fewer], { event: null }).fetchEvent("tournament/t/event/e"),
    ).rejects.toThrow(/introuvable/);
  });

  it("inscrits trop nombreux découverts pendant la pagination", async () => {
    const small = connector([event({ numEntrants: null })], {
      event: { phases: [{ id: 1, name: "P", bracketType: "SINGLE_ELIMINATION" }], sets: null },
    });
    await expect(small.fetchEvent("tournament/t/event/e")).rejects.toBeInstanceOf(
      ImportTooLargeError,
    );
  });
});
