import { ConflictException, InternalServerErrorException } from "@nestjs/common";
import { BracketPredictionError, ResultEventError, TeamEventError } from "@lislestart/engine";
import { describe, expect, it } from "vitest";
import { BracketMismatchError } from "./bracket";
import { engineCall } from "./stage-recompute.service";

const failing = (error: Error) => () =>
  engineCall(() => {
    throw error;
  });

describe("engineCall : erreurs du moteur traduites", () => {
  it("règle du moteur → 409, arbre incohérent → 500, le reste remonte tel quel", () => {
    const refusals = [
      Object.create(ResultEventError.prototype) as Error,
      Object.create(TeamEventError.prototype) as Error,
      Object.create(BracketPredictionError.prototype) as Error,
    ];
    for (const error of refusals) expect(failing(error)).toThrow(ConflictException);
    expect(failing(new BracketMismatchError("x"))).toThrow(InternalServerErrorException);
    expect(failing(new TypeError("autre"))).toThrow(TypeError);
    expect(engineCall(() => 3)).toBe(3);
  });
});
