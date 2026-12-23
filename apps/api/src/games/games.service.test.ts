import { ConflictException, NotFoundException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { GameNameTakenError, GameNotFoundError, StatKeyTakenError } from "./games.repository";
import { GamesService } from "./games.service";

const GAME = { id: "g1", name: "Jeu fictif", statistics: [] };
const stat = { key: "kills", label: "Éliminations", kind: "NUMBER" } as never;

function service(fail: Error | null) {
  return new GamesService({
    findById: async (id: string) => (id === "g1" ? GAME : null),
    create: async () => {
      if (fail) throw fail;
      return GAME;
    },
    addStatistic: async () => {
      if (fail) throw fail;
      return stat;
    },
  } as never);
}

describe("GamesService : erreurs du dépôt traduites", () => {
  it("nom pris, jeu absent, clé prise, erreur inattendue", async () => {
    await expect(
      service(new GameNameTakenError()).create({ name: "X" } as never),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(service(new Error("panne")).create({ name: "X" } as never)).rejects.toThrow(
      "panne",
    );
    await expect(service(null).addStatistic("absent", stat)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service(new StatKeyTakenError()).addStatistic("g1", stat)).rejects.toThrow(
      /kills/,
    );
    await expect(service(new GameNotFoundError()).addStatistic("g1", stat)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service(new Error("panne")).addStatistic("g1", stat)).rejects.toThrow("panne");
    expect(await service(null).addStatistic("g1", stat)).toBe(stat);
  });
});
