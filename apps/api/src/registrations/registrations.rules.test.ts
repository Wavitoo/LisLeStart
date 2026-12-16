import { describe, expect, it } from "vitest";
import { checkWindow, freePlaces, registrationState } from "./registrations.rules";

const NOW = new Date("2027-01-10T12:00:00.000Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);

describe("fenêtre d'inscription (horloge du serveur)", () => {
  it("mode fermé : toujours fermé", () => {
    expect(checkWindow({ mode: "closed", opensAt: null, closesAt: null }, NOW)).toBe("closed");
  });

  it("sans bornes : ouverte", () => {
    expect(checkWindow({ mode: "open", opensAt: null, closesAt: null }, NOW)).toBe("ok");
    expect(checkWindow({ mode: "validation", opensAt: null, closesAt: null }, NOW)).toBe("ok");
  });

  it("ouverture incluse, à la milliseconde près", () => {
    expect(checkWindow({ mode: "open", opensAt: NOW, closesAt: null }, NOW)).toBe("ok");
    expect(checkWindow({ mode: "open", opensAt: at(1), closesAt: null }, NOW)).toBe("not_yet_open");
  });

  it("fermeture exclue, à la milliseconde près", () => {
    expect(checkWindow({ mode: "open", opensAt: null, closesAt: at(1) }, NOW)).toBe("ok");
    expect(checkWindow({ mode: "open", opensAt: null, closesAt: NOW }, NOW)).toBe("ended");
  });
});

describe("état affiché", () => {
  const base = {
    mode: "open" as const,
    opensAt: null,
    closesAt: null,
    imported: false,
    generated: false,
    capacity: 2,
    accepted: 0,
  };

  it("ouvert, complet, figé, importé", () => {
    expect(registrationState(base, NOW)).toBe("open");
    expect(registrationState({ ...base, accepted: 2 }, NOW)).toBe("full");
    expect(registrationState({ ...base, generated: true }, NOW)).toBe("frozen");
    expect(registrationState({ ...base, imported: true }, NOW)).toBe("closed");
    expect(registrationState({ ...base, closesAt: NOW }, NOW)).toBe("ended");
  });

  it("places libres jamais négatives", () => {
    expect(freePlaces(2, 3)).toBe(0);
    expect(freePlaces(0, 0)).toBe(0);
    expect(freePlaces(5, 2)).toBe(3);
  });
});
