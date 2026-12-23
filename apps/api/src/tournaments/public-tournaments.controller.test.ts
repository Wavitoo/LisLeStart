import { BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { PublicTournamentsController } from "./public-tournaments.controller";

describe("GET /tournaments : filtre de statut", () => {
  it("par défaut tous ; statut connu transmis ; inconnu refusé (400)", async () => {
    const list = vi.fn(async () => ({ serverTime: "", tournaments: [] }));
    const controller = new PublicTournamentsController({ list } as never);
    await controller.list();
    await controller.list("live");
    expect(list.mock.calls).toEqual([["all"], ["live"]]);
    expect(() => controller.list("bogus")).toThrow(BadRequestException);
  });
});
