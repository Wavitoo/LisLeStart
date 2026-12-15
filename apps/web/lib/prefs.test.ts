import { describe, expect, it } from "vitest";
import { DEFAULT_PREFS, parsePrefs, prefsFromForm, serializePrefs } from "./prefs";

describe("préférences d'affichage", () => {
  it("aller-retour par le cookie", () => {
    const prefs = { theme: "light", font: "dys", text: "lg" } as const;
    expect(parsePrefs(serializePrefs(prefs))).toEqual(prefs);
  });

  it("cookie absent ou trafiqué : valeurs par défaut, champ par champ", () => {
    expect(parsePrefs(undefined)).toEqual(DEFAULT_PREFS);
    expect(parsePrefs("theme=<script>&font=dys")).toEqual({ ...DEFAULT_PREFS, font: "dys" });
  });

  it("formulaire : seules les valeurs prévues passent", () => {
    const form = new FormData();
    form.set("theme", "light");
    form.set("text", "xxl");
    expect(prefsFromForm(form)).toEqual({ theme: "light", font: "default", text: "md" });
  });
});
