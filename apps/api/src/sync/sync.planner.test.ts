import { describe, expect, it } from "vitest";
import { classifyError } from "./sync.planner";

describe("classement des erreurs de la source", () => {
  it.each([
    ["unauthorized", "token_rejected", "stop_token"],
    ["graphql", "schema_changed", "pause_alert"],
    ["malformed", "schema_changed", "pause_alert"],
    ["complexity", "schema_changed", "pause_alert"],
    ["not_found", "source_not_found", "pause_probe"],
    ["too_large", "too_large", "pause_alert"],
    ["internal", "internal", "retry"],
  ] as const)("%s → %s (%s)", (input, code, reaction) => {
    expect(classifyError(input)).toEqual({ code, reaction });
  });
});
