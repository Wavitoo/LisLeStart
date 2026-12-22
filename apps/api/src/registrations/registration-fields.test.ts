import { describe, expect, it } from "vitest";
import { toZodFieldErrors } from "../common/zod-validation.pipe";
import {
  buildAnswersSchema,
  cleanText,
  fieldDefinitionSchema,
  fieldsBodySchema,
  planFieldsReplacement,
  type FieldDefinition,
  type StoredField,
} from "./registration-fields";
import { REGISTRATION_LIMITS as L } from "./registration.limits";

const field = (overrides: Partial<FieldDefinition> & Pick<FieldDefinition, "key" | "type">) =>
  fieldDefinitionSchema.parse({ label: overrides.key, ...overrides });

const stored = (
  def: FieldDefinition,
  order: number,
  archivedAt: Date | null = null,
): StoredField => ({
  ...def,
  id: `f-${def.key}`,
  order,
  archivedAt,
});

const choices = [
  { key: "attaque", label: "Attaque" },
  { key: "defense", label: "Défense" },
  { key: "gardien", label: "Gardien" },
];

const errorsOf = (fields: FieldDefinition[], answers: unknown) => {
  const result = buildAnswersSchema(fields).safeParse(answers);
  return result.success ? [] : toZodFieldErrors(result.error);
};
const parse = (fields: FieldDefinition[], answers: unknown) =>
  buildAnswersSchema(fields).parse(answers);

describe("cleanText", () => {
  it("retire les caractères de contrôle et les forçages de sens d'écriture", () => {
    expect(cleanText("  a\u0000b\u0007c‮d⁦e\u009F  ", false)).toBe("abcde");
  });

  it("garde les sauts de ligne d'un texte long, les remplace par une espace sinon", () => {
    expect(cleanText("un\r\ndeux\tTrois", true)).toBe("un\ndeux Trois");
    expect(cleanText("un\ndeux", false)).toBe("un deux");
  });

  it("laisse le HTML tel quel : du texte brut, jamais interprété", () => {
    expect(cleanText("<script>alert(1)</script>", false)).toBe("<script>alert(1)</script>");
  });

  it("normalise en NFC (é composé et décomposé identiques)", () => {
    expect(cleanText("é", false)).toBe("é");
  });
});

describe("définition des champs", () => {
  const fieldErrors = (body: unknown) => {
    const result = fieldsBodySchema.safeParse(body);
    return result.success ? [] : toZodFieldErrors(result.error).map((e) => e.field);
  };

  it("accepte chaque type avec ses réglages", () => {
    const body = {
      fields: [
        { key: "pseudo_jeu", label: "Pseudo en jeu", type: "short_text", required: true, max: 30 },
        { key: "message", label: "Message", type: "long_text", helpText: "Facultatif." },
        { key: "niveau", label: "Niveau", type: "number", min: 0, max: 3000 },
        { key: "poste", label: "Poste", type: "single_choice", choices },
        { key: "creneaux", label: "Créneaux", type: "multiple_choice", choices, min: 1, max: 2 },
        { key: "licence", label: "Licencié ?", type: "boolean" },
        { key: "profil", label: "Profil", type: "url" },
      ],
    };
    expect(fieldErrors(body)).toEqual([]);
    const parsed = fieldsBodySchema.parse(body);
    expect(parsed.fields[1]).toMatchObject({ required: false, choices: null, min: null });
  });

  it(`refuse plus de ${L.maxFields} champs`, () => {
    const fields = Array.from({ length: L.maxFields + 1 }, (_, i) => ({
      key: `champ_${i}`,
      label: `Champ ${i}`,
      type: "boolean",
    }));
    expect(fieldErrors({ fields })).toEqual(["fields"]);
    expect(fieldErrors({ fields: fields.slice(0, L.maxFields) })).toEqual([]);
  });

  it("refuse clé mal formée, clé en double, champ inconnu et type inconnu", () => {
    expect(
      fieldErrors({
        fields: [
          { key: "Pseudo", label: "x", type: "short_text" },
          { key: "a", label: "x", type: "short_text", couleur: "rouge" },
          { key: "b", label: "x", type: "date" },
        ],
      }),
    ).toEqual(["fields.0.key", "fields.1.couleur", "fields.2.type"]);
    expect(
      fieldErrors({
        fields: [
          { key: "a", label: "x", type: "boolean" },
          { key: "a", label: "y", type: "short_text" },
        ],
      }),
    ).toEqual(["fields.1.key"]);
  });

  it("vérifie les choix et les bornes selon le type", () => {
    expect(
      fieldErrors({
        fields: [
          { key: "a", label: "a", type: "single_choice", choices: [choices[0]] },
          { key: "b", label: "b", type: "boolean", choices },
          { key: "c", label: "c", type: "boolean", min: 1 },
          { key: "d", label: "d", type: "short_text", max: L.maxShortText + 1 },
          { key: "e", label: "e", type: "number", min: 10, max: 5 },
          { key: "f", label: "f", type: "multiple_choice", choices, max: 4 },
        ],
      }),
    ).toEqual([
      "fields.0.choices",
      "fields.1.choices",
      "fields.2.min",
      "fields.3.max",
      "fields.4.max",
      "fields.5.max",
    ]);
  });
});

describe("réponses", () => {
  const text = field({ key: "pseudo_jeu", type: "short_text", required: true, min: 3, max: 10 });
  const long = field({ key: "message", type: "long_text", max: 20 });
  const num = field({ key: "niveau", type: "number", min: 0, max: 100 });
  const one = field({ key: "poste", type: "single_choice", choices });
  const many = field({ key: "creneaux", type: "multiple_choice", choices, min: 1, max: 2 });
  const yes = field({ key: "licence", type: "boolean" });
  const url = field({ key: "profil", type: "url" });
  const all = [text, long, num, one, many, yes, url];

  it("accepte des réponses valides et les normalise", () => {
    expect(
      parse(all, {
        pseudo_jeu: "  Zorro  ",
        message: "ligne 1\nligne 2",
        niveau: 42,
        poste: "defense",
        creneaux: ["gardien", "attaque"],
        licence: false,
        profil: "https://exemple.test/joueur",
      }),
    ).toEqual({
      pseudo_jeu: "Zorro",
      message: "ligne 1\nligne 2",
      niveau: 42,
      poste: "defense",
      creneaux: ["attaque", "gardien"], // ordre du formulaire
      licence: false,
      profil: "https://exemple.test/joueur",
    });
  });

  it("omet les réponses vides aux champs facultatifs", () => {
    expect(parse(all, { pseudo_jeu: "Zorro", message: "   ", niveau: null, creneaux: [] })).toEqual(
      {
        pseudo_jeu: "Zorro",
      },
    );
  });

  it("exige les champs obligatoires", () => {
    expect(errorsOf(all, {})).toEqual([
      { field: "pseudo_jeu", message: "« pseudo_jeu » est obligatoire." },
    ]);
    expect(errorsOf(all, { pseudo_jeu: "   " }).map((e) => e.field)).toEqual(["pseudo_jeu"]);
  });

  it("refuse un champ inconnu (ou archivé) et un corps qui n'est pas un objet", () => {
    expect(errorsOf(all, { pseudo_jeu: "Zorro", age: 30 }).map((e) => e.field)).toEqual(["age"]);
    expect(errorsOf(all, ["Zorro"]).length).toBe(1);
  });

  it("vérifie chaque type et ses bornes, sans citer la valeur reçue", () => {
    const errors = errorsOf(all, {
      pseudo_jeu: "ab",
      message: "x".repeat(21),
      niveau: 100.5,
      poste: "milieu",
      creneaux: ["attaque", "defense", "gardien"],
      licence: "oui",
      profil: "http://exemple.test",
    });
    expect(errors.map((e) => e.field)).toEqual([
      "pseudo_jeu",
      "message",
      "niveau",
      "poste",
      "creneaux",
      "licence",
      "profil",
    ]);
    expect(errors.map((e) => e.message).join(" ")).not.toContain("http://exemple.test");
    expect(errorsOf(all, { pseudo_jeu: "x".repeat(11) })[0]?.message).toContain(
      "10 caractères maximum",
    );
    expect(errorsOf(all, { pseudo_jeu: "abc", niveau: 101 })[0]?.field).toBe("niveau");
    expect(errorsOf(all, { pseudo_jeu: "abc", niveau: -1 })[0]?.field).toBe("niveau");
    expect(errorsOf(all, { pseudo_jeu: "abc", niveau: "12" })[0]?.field).toBe("niveau");
  });

  it("accepte les bornes exactes", () => {
    expect(errorsOf(all, { pseudo_jeu: "abc", niveau: 0, creneaux: ["gardien"] })).toEqual([]);
    expect(
      errorsOf(all, { pseudo_jeu: "x".repeat(10), niveau: 100, creneaux: ["gardien", "defense"] }),
    ).toEqual([]);
  });

  it("refuse un choix en double et un lien avec identifiants ou mal formé", () => {
    expect(errorsOf(all, { pseudo_jeu: "abc", creneaux: ["attaque", "attaque"] })[0]?.field).toBe(
      "creneaux",
    );
    expect(
      errorsOf(all, {
        pseudo_jeu: "abc",
        profil: "https://utilisateur-fictif:pas-un-mot-de-passe@exemple.test",
      }).length,
    ).toBe(1);
    expect(errorsOf(all, { pseudo_jeu: "abc", profil: "pas un lien" }).length).toBe(1);
    expect(errorsOf(all, { pseudo_jeu: "abc", profil: "javascript:alert(1)" }).length).toBe(1);
  });

  it("stocke le HTML et les caractères de contrôle en texte brut nettoyé", () => {
    expect(parse(all, { pseudo_jeu: "Zorro", message: "<b>Sa\u0000lut</b>\u202E" })).toEqual({
      pseudo_jeu: "Zorro",
      message: "<b>Salut</b>",
    });
  });
});

describe("évolution des champs après les premières inscriptions", () => {
  const poste = field({
    key: "poste",
    type: "single_choice",
    choices: choices.slice(0, 2),
    required: true,
  });
  const pseudo = field({ key: "pseudo_jeu", type: "short_text", max: 30 });
  const existing = [stored(poste, 1), stored(pseudo, 2)];

  it("sans inscription : tout est permis, un champ retiré est supprimé", () => {
    const result = planFieldsReplacement(
      existing,
      [{ ...poste, type: "short_text", choices: null }],
      false,
    );
    expect(result).toMatchObject({ ok: true, plan: { remove: ["pseudo_jeu"], archive: [] } });
  });

  it("avec inscriptions : ajout facultatif, libellé, ordre, choix ajoutés et bornes élargies", () => {
    const next = [
      { ...pseudo, label: "Pseudo affiché", max: 40 },
      { ...poste, required: false, choices },
      field({ key: "commentaire", type: "long_text" }),
    ];
    const result = planFieldsReplacement(existing, next, true);
    expect(result).toMatchObject({ ok: true, plan: { archive: [], remove: [] } });
    if (result.ok)
      expect(result.plan.upsert.map((f) => [f.key, f.order])).toEqual([
        ["pseudo_jeu", 1],
        ["poste", 2],
        ["commentaire", 3],
      ]);
  });

  it("avec inscriptions : un champ retiré est archivé, pas supprimé", () => {
    expect(planFieldsReplacement(existing, [poste], true)).toMatchObject({
      ok: true,
      plan: { archive: ["pseudo_jeu"], remove: [] },
    });
  });

  it("avec inscriptions : refuse type changé, obligatoire ajouté, choix retiré, bornes resserrées", () => {
    const result = planFieldsReplacement(
      existing,
      [
        { ...poste, choices: [choices[0]!, choices[2]!] },
        { ...pseudo, type: "long_text" },
        field({ key: "licence", type: "boolean", required: true }),
      ],
      true,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.map((e) => e.field)).toEqual([
        "fields.0.choices",
        "fields.1.type",
        "fields.2.required",
      ]);
    }
    const tighter = planFieldsReplacement(existing, [poste, { ...pseudo, max: 20 }], true);
    expect(tighter.ok).toBe(false);
    const required = planFieldsReplacement(existing, [poste, { ...pseudo, required: true }], true);
    expect(required.ok).toBe(false);
  });

  it("un champ archivé revient seulement facultatif et du même type", () => {
    const withArchived = [stored(poste, 1), stored(pseudo, 2, new Date())];
    expect(planFieldsReplacement(withArchived, [poste, pseudo], true).ok).toBe(true);
    expect(
      planFieldsReplacement(withArchived, [poste, { ...pseudo, required: true }], true).ok,
    ).toBe(false);
    expect(planFieldsReplacement(withArchived, [poste, { ...pseudo, type: "url" }], true).ok).toBe(
      false,
    );
  });
});

describe("champs à choix : cas limites", () => {
  it("définition : clés de choix en double, bornes hors limites", () => {
    const base = { key: "role", label: "Rôle", type: "multiple_choice" };
    const dup = fieldDefinitionSchema.safeParse({
      ...base,
      choices: [
        { key: "a", label: "A" },
        { key: "a", label: "A bis" },
      ],
    });
    expect(dup.success).toBe(false);
    const outOfRange = fieldDefinitionSchema.safeParse({
      ...base,
      choices: choices,
      min: 99,
    });
    expect(outOfRange.success).toBe(false);
  });

  it("réponse à choix multiples : liste attendue, choix inconnus, minimum", () => {
    const multiple = field({ key: "postes", type: "multiple_choice", choices, min: 2, max: 3 });
    expect(errorsOf([multiple], { postes: "attaque" })).toHaveLength(1);
    expect(errorsOf([multiple], { postes: ["inconnu"] })).toHaveLength(1);
    expect(errorsOf([multiple], { postes: ["attaque"] })).toHaveLength(1);
    expect(errorsOf([multiple], { postes: ["attaque", "attaque"] })).toHaveLength(1);
    expect(parse([multiple], { postes: ["gardien", "attaque"] })).toEqual({
      postes: ["attaque", "gardien"],
    });
  });
});
