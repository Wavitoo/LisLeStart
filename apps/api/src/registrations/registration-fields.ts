import { z } from "zod";
import type { FieldError } from "../app.setup";
import { REGISTRATION_LIMITS as L } from "./registration.limits";

/**
 * Champs personnalisés du formulaire d'inscription (#30) : définition par l'administrateur,
 * évolution après les premières inscriptions et validation des réponses. Fonctions pures.
 */

export const FIELD_TYPES = [
  "short_text",
  "long_text",
  "number",
  "single_choice",
  "multiple_choice",
  "boolean",
  "url",
] as const;

export type FieldType = (typeof FIELD_TYPES)[number];

export interface FieldChoice {
  key: string;
  label: string;
}

/** Définition d'un champ, telle que l'administrateur l'envoie (l'ordre est celui de la liste). */
export interface FieldDefinition {
  key: string;
  label: string;
  helpText: string | null;
  type: FieldType;
  required: boolean;
  /** Choix unique ou multiples seulement ; null sinon. */
  choices: FieldChoice[] | null;
  /** Longueur (textes, lien), valeur (nombre) ou nombre de cases (choix multiples). */
  min: number | null;
  max: number | null;
}

export interface StoredField extends FieldDefinition {
  id: string;
  order: number;
  archivedAt: Date | null;
}

export type AnswerValue = string | number | boolean | string[];
export type Answers = Record<string, AnswerValue>;

// --- Texte brut -----------------------------------------------------------------------------

// Caractères de contrôle C0 et C1, sauf tabulation et saut de ligne (traités à part)
// eslint-disable-next-line no-control-regex -- on cherche justement ces caractères pour les retirer
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;
/** Forçages de sens d'écriture : permettent de maquiller un texte affiché. */
const BIDI = /[‪-‮⁦-⁩]/g;

/**
 * Texte brut nettoyé : forme NFC, sans caractère de contrôle ni forçage de sens d'écriture,
 * espaces de bord retirés. Le HTML n'est ni interprété ni échappé : il reste du texte, que les
 * interfaces affichent comme du texte.
 */
export function cleanText(value: string, multiline: boolean): string {
  let text = value.normalize("NFC").replace(/\r\n?/g, "\n").replace(CONTROL, "").replace(BIDI, "");
  text = multiline ? text.replace(/\t/g, " ") : text.replace(/[\t\n]+/g, " ");
  return text.trim();
}

/** Longueur en caractères visibles (points de code), pas en unités UTF-16. */
const length = (text: string) => [...text].length;

// --- Définition des champs ------------------------------------------------------------------

const unknownField = { error: "Champ inconnu." };

/** Bornes par défaut (et maximales) d'un type ; null quand le type n'a pas de bornes. */
function defaultBounds(type: FieldType, choiceCount: number): [number, number] | null {
  switch (type) {
    case "short_text":
      return [0, L.maxShortText];
    case "long_text":
      return [0, L.maxLongText];
    case "url":
      return [0, L.maxUrl];
    case "number":
      return [L.minNumber, L.maxNumber];
    case "multiple_choice":
      return [0, choiceCount];
    default:
      return null;
  }
}

const isChoice = (type: FieldType) => type === "single_choice" || type === "multiple_choice";

const label = (what: string, max: number) =>
  z
    .string({ error: `${what} doit être un texte.` })
    .transform((value) => cleanText(value, false))
    .pipe(
      z
        .string()
        .min(1, { error: `${what} ne peut pas être vide.` })
        .refine((value) => length(value) <= max, {
          error: `${what} fait ${max} caractères maximum.`,
        }),
    );

const bound = z
  .number({ error: "Une borne doit être un nombre." })
  .int({ error: "Une borne doit être un nombre entier." })
  .nullable()
  .default(null);

const choiceSchema = z.strictObject(
  {
    key: z.string({ error: "La clé d'un choix doit être un texte." }).regex(L.keyPattern, {
      error: "Clé de choix : minuscules, chiffres et « _ » (ex. « milieu »).",
    }),
    label: label("Le libellé d'un choix", L.maxChoiceLabel),
  },
  unknownField,
);

export const fieldDefinitionSchema = z
  .strictObject(
    {
      key: z.string({ error: "Donne une clé au champ." }).regex(L.keyPattern, {
        error:
          "Clé : minuscules, chiffres et « _ », 40 caractères, commence par une lettre (ex. « pseudo_jeu »).",
      }),
      label: label("Le libellé", L.maxLabel),
      helpText: z
        .string({ error: "L'aide doit être un texte." })
        .transform((value) => cleanText(value, true))
        .refine((value) => length(value) <= L.maxHelpText, {
          error: `L'aide fait ${L.maxHelpText} caractères maximum.`,
        })
        .nullable()
        .default(null)
        .transform((value) => (value ? value : null)),
      type: z.enum(FIELD_TYPES, { error: `Type de champ possible : ${FIELD_TYPES.join(", ")}.` }),
      required: z.boolean({ error: "« required » vaut true ou false." }).default(false),
      choices: z
        .array(choiceSchema, { error: "Les choix doivent être une liste." })
        .nullable()
        .default(null),
      min: bound,
      max: bound,
    },
    unknownField,
  )
  .superRefine((field, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [path], message });

    if (isChoice(field.type)) {
      const choices = field.choices ?? [];
      if (choices.length < L.minChoices || choices.length > L.maxChoices) {
        issue("choices", `Propose entre ${L.minChoices} et ${L.maxChoices} choix.`);
      }
      if (new Set(choices.map((c) => c.key)).size !== choices.length) {
        issue("choices", "Chaque clé de choix ne figure qu'une fois.");
      }
    } else if (field.choices !== null) {
      issue("choices", "Seuls les champs à choix ont des choix : retire « choices ».");
    }

    const limits = defaultBounds(field.type, field.choices?.length ?? 0);
    if (!limits) {
      if (field.min !== null || field.max !== null) {
        issue("min", "Ce type de champ n'a pas de bornes : retire « min » et « max ».");
      }
      return;
    }
    const [lo, hi] = limits;
    if (field.min !== null && (field.min < lo || field.min > hi)) {
      issue("min", `Le minimum est compris entre ${lo} et ${hi}.`);
    }
    if (field.max !== null && (field.max < lo || field.max > hi)) {
      issue("max", `Le maximum est compris entre ${lo} et ${hi}.`);
    }
    if (field.min !== null && field.max !== null && field.min > field.max) {
      issue("max", `Le maximum (${field.max}) doit être au moins égal au minimum (${field.min}).`);
    }
  })
  .transform((field): FieldDefinition => field);

export const fieldsBodySchema = z.strictObject(
  {
    fields: z
      .array(fieldDefinitionSchema, { error: "« fields » doit être une liste de champs." })
      .max(L.maxFields, { error: `${L.maxFields} champs maximum par tournoi.` })
      .superRefine((fields, ctx) => {
        const seen = new Set<string>();
        fields.forEach((field, index) => {
          if (seen.has(field.key)) {
            ctx.addIssue({
              code: "custom",
              path: [index, "key"],
              message: `La clé « ${field.key} » est déjà utilisée par un autre champ.`,
            });
          }
          seen.add(field.key);
        });
      }),
  },
  unknownField,
);

export type FieldsBody = z.output<typeof fieldsBodySchema>;

// --- Évolution après les premières inscriptions --------------------------------------------

/** Bornes effectives : celles fixées, sinon celles du type. */
function effectiveBounds(field: FieldDefinition): [number, number] | null {
  const limits = defaultBounds(field.type, field.choices?.length ?? 0);
  if (!limits) return null;
  return [field.min ?? limits[0], field.max ?? limits[1]];
}

export interface FieldsPlan {
  /** Champs actifs, dans l'ordre voulu (créés ou mis à jour, désarchivés). */
  upsert: Array<FieldDefinition & { order: number }>;
  /** Clés à archiver : des réponses existent peut-être, elles restent. */
  archive: string[];
  /** Clés à supprimer : aucune inscription, rien à garder. */
  remove: string[];
}

export type FieldsPlanResult = { ok: true; plan: FieldsPlan } | { ok: false; errors: FieldError[] };

/**
 * Remplacement de la liste des champs. Sans inscription (hors annulées), tout est permis et les
 * champs retirés sont supprimés. Avec des inscriptions, une réponse déjà donnée doit rester
 * valide : on peut ajouter un champ facultatif, changer libellé, aide et ordre, ajouter des
 * choix, élargir les bornes, rendre un champ facultatif ; un champ retiré est archivé.
 */
export function planFieldsReplacement(
  existing: StoredField[],
  next: FieldDefinition[],
  hasRegistrations: boolean,
): FieldsPlanResult {
  const upsert = next.map((field, index) => ({ ...field, order: index + 1 }));
  const nextKeys = new Set(next.map((field) => field.key));
  const missing = existing.filter((field) => !nextKeys.has(field.key));

  if (!hasRegistrations) {
    return { ok: true, plan: { upsert, archive: [], remove: missing.map((f) => f.key) } };
  }

  const errors: FieldError[] = [];
  const byKey = new Map(existing.map((field) => [field.key, field]));
  next.forEach((field, index) => {
    const error = (path: string, message: string) =>
      errors.push({ field: `fields.${index}.${path}`, message });
    const old = byKey.get(field.key);

    // Nouveau champ, ou champ archivé remis en service : des inscrits n'y ont pas répondu
    if (!old || old.archivedAt) {
      if (old && old.type !== field.type) {
        error(
          "type",
          `Le champ « ${field.key} » a existé avec un autre type : choisis une autre clé.`,
        );
      }
      if (field.required) {
        error(
          "required",
          "Des personnes sont déjà inscrites sans avoir répondu : un nouveau champ est forcément " +
            "facultatif (« required »: false).",
        );
      }
      return;
    }

    if (old.type !== field.type) {
      error(
        "type",
        "Le type d'un champ ne change plus après les premières inscriptions : crée un autre champ.",
      );
      return;
    }
    if (field.required && !old.required) {
      error(
        "required",
        "Des inscrits n'ont peut-être pas répondu : ce champ ne peut pas devenir obligatoire.",
      );
    }
    const nextChoices = new Set((field.choices ?? []).map((c) => c.key));
    const removed = (old.choices ?? []).filter((c) => !nextChoices.has(c.key)).map((c) => c.key);
    if (removed.length > 0) {
      error(
        "choices",
        `Des réponses utilisent peut-être ces choix : ${removed.join(", ")}. On peut ajouter des ` +
          "choix ou changer leur libellé, pas en retirer.",
      );
    }
    const before = effectiveBounds(old);
    const after = effectiveBounds(field);
    if (before && after && (after[0] > before[0] || after[1] < before[1])) {
      error(
        "min",
        `Les bornes ne peuvent que s'élargir après les premières inscriptions (actuellement ${before[0]} à ${before[1]}).`,
      );
    }
  });

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    plan: {
      upsert,
      archive: missing.filter((f) => !f.archivedAt).map((f) => f.key),
      remove: [],
    },
  };
}

// --- Réponses -------------------------------------------------------------------------------

const quote = (field: FieldDefinition) => `« ${field.label} »`;

/** Valide une valeur reçue ; undefined = pas de réponse. Les messages ne citent jamais la valeur. */
function answerSchema(field: FieldDefinition) {
  const bounds = effectiveBounds(field);
  const [lo, hi] = bounds ?? [0, 0];
  const name = quote(field);

  return z.unknown().transform((value, ctx): AnswerValue | undefined => {
    const fail = (message: string) => {
      ctx.addIssue({ code: "custom", message: `${name} : ${message}` });
      return z.NEVER;
    };
    if (value === null || value === undefined) return undefined;

    switch (field.type) {
      case "short_text":
      case "long_text":
      case "url": {
        if (typeof value !== "string") return fail("texte attendu.");
        const text = cleanText(value, field.type === "long_text");
        if (text === "") return undefined;
        if (length(text) < lo) return fail(`${lo} caractères minimum.`);
        if (length(text) > hi) return fail(`${hi} caractères maximum.`);
        if (field.type !== "url") return text;
        let url: URL;
        try {
          url = new URL(text);
        } catch {
          return fail("lien invalide, par exemple « https://exemple.test/profil ».");
        }
        if (url.protocol !== "https:") return fail("seuls les liens https:// sont acceptés.");
        if (url.username || url.password) {
          return fail("le lien ne doit pas contenir d'identifiant ni de mot de passe.");
        }
        return url.href;
      }
      case "number":
        if (typeof value !== "number" || !Number.isInteger(value)) {
          return fail("nombre entier attendu.");
        }
        if (value < lo || value > hi) return fail(`valeur entre ${lo} et ${hi}.`);
        return value;
      case "boolean":
        if (typeof value !== "boolean") return fail("réponds par true (oui) ou false (non).");
        return value;
      case "single_choice": {
        const keys = (field.choices ?? []).map((c) => c.key);
        if (typeof value !== "string" || !keys.includes(value)) {
          return fail(`choisis une des valeurs : ${keys.join(", ")}.`);
        }
        return value;
      }
      case "multiple_choice": {
        const keys = (field.choices ?? []).map((c) => c.key);
        if (!Array.isArray(value)) return fail("liste de choix attendue.");
        if (value.some((v) => typeof v !== "string" || !keys.includes(v))) {
          return fail(`choix possibles : ${keys.join(", ")}.`);
        }
        const picked = value as string[];
        if (new Set(picked).size !== picked.length)
          return fail("chaque choix ne compte qu'une fois.");
        if (picked.length === 0) return undefined;
        if (picked.length < lo) return fail(`coche au moins ${lo} choix.`);
        if (picked.length > hi) return fail(`coche au plus ${hi} choix.`);
        // Ordre des choix du formulaire : deux réponses identiques sont stockées pareil
        return keys.filter((key) => picked.includes(key));
      }
    }
  });
}

/**
 * Schéma zod des réponses, construit à partir des champs actifs : champs inconnus refusés,
 * types et bornes vérifiés, obligatoires présents, textes nettoyés. Une réponse vide est omise.
 */
export function buildAnswersSchema(fields: FieldDefinition[]) {
  // optional() : une clé absente n'est pas une erreur de type ; l'obligation est vérifiée après
  const shape = Object.fromEntries(
    fields.map((field) => [field.key, answerSchema(field).optional()]),
  );
  return z
    .record(z.string(), z.unknown(), { error: "« answers » doit être un objet { clé: valeur }." })
    .pipe(z.strictObject(shape, unknownField))
    .superRefine((answers, ctx) => {
      for (const field of fields) {
        if (field.required && answers[field.key] === undefined) {
          ctx.addIssue({
            code: "custom",
            path: [field.key],
            message: `${quote(field)} est obligatoire.`,
          });
        }
      }
    })
    .transform((answers): Answers => {
      const kept: Answers = {};
      for (const [key, value] of Object.entries(answers)) {
        if (value !== undefined) kept[key] = value as AnswerValue;
      }
      return kept;
    });
}
