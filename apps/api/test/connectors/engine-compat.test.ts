/**
 * Les matchs importés ont la MÊME forme que les matchs générés par le moteur (#35) : le web et
 * le mobile affichent les arbres avec le même code. Comparaison sur l'élimination double à 8 des
 * fixtures synthétiques de #58.
 */
import { buildDoubleBracket } from "@lislestart/engine";
import { describe, expect, it } from "vitest";
import { generateMatches } from "../../src/matches/bracket";
import type { StoredSlot } from "../../src/matches/matches.repository";
import { useNoNetwork } from "../startgg/no-network";
import { EVENT_REFERENCE, harness } from "./helpers";

useNoNetwork();

const teams = Array.from({ length: 8 }, (_, i) => ({
  id: `t${i + 1}`,
  name: `Équipe ${i + 1}`,
  seed: i + 1,
}));

describe("compatibilité avec les matchs générés par le moteur", () => {
  it("mêmes clés et mêmes types dans chaque emplacement (StoredSlot)", async () => {
    const generated = generateMatches("double_elimination", teams, { grandFinalReset: false });
    const [stage] = (await harness().connector.fetchEvent(EVENT_REFERENCE)).stages;
    const generatedSlot: StoredSlot = generated[0]!.slots[0]!;
    const importedSlot = { ...stage!.matches[0]!.slots[0]!, score: null };
    // L'import remplace participantRef par l'identifiant d'équipe : même jeu de clés au final
    const { participantRef, ...rest } = importedSlot;
    const stored = { participantId: participantRef, ...rest };
    expect(Object.keys(stored).sort()).toEqual(Object.keys(generatedSlot).sort());
    for (const key of Object.keys(generatedSlot) as (keyof StoredSlot)[]) {
      expect(typeof stored[key], key).toBe(typeof generatedSlot[key]);
    }
  });

  it("mêmes tours et numéros que l'arbre du moteur (sans reset, absent à la source)", async () => {
    const bracket = buildDoubleBracket(
      teams.map((t) => ({ id: t.id, name: t.name, seed: t.seed })),
      { grandFinalReset: false },
    );
    const [stage] = (await harness().connector.fetchEvent(EVENT_REFERENCE)).stages;
    const key = (m: { round: number; number: number }) => `${m.round}.${m.number}`;
    expect(stage!.matches.map(key).sort()).toEqual(bracket.matches.map(key).sort());
    // Même côté du bracket pour chaque tour
    for (const m of stage!.matches) {
      const engine = bracket.matches.find((e) => key(e) === key(m))!;
      expect(m.bracket, key(m)).toBe(engine.bracket);
    }
  });

  it("bracket des gagnants : mêmes liens que le moteur (match n ← 2n−1 et 2n)", async () => {
    const bracket = buildDoubleBracket(
      teams.map((t) => ({ id: t.id, name: t.name, seed: t.seed })),
      { grandFinalReset: false },
    );
    const [stage] = (await harness().connector.fetchEvent(EVENT_REFERENCE)).stages;
    for (const m of stage!.matches.filter((x) => x.bracket === "winners" && x.round > 1)) {
      const engine = bracket.matches.find((e) => e.round === m.round && e.number === m.number)!;
      expect(m.slots.map((s) => [s.from, s.fromResult])).toEqual(
        engine.slots.map((s) => [s.from, s.fromResult]),
      );
    }
  });

  it("chaque lien pointe vers un match qui existe dans l'étape importée", async () => {
    const [stage] = (await harness().connector.fetchEvent(EVENT_REFERENCE)).stages;
    const keys = new Set(stage!.matches.map((m) => `${m.round}.${m.number}`));
    for (const m of stage!.matches) {
      for (const s of m.slots) {
        if (s.from) expect(keys.has(`${s.from.round}.${s.from.number}`)).toBe(true);
      }
    }
  });
});
