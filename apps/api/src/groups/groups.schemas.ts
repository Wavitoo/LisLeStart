import { randomInt } from "node:crypto";
import { z } from "zod";

/** Sans 0/O, 1/I/L : un code dicté ou recopié ne prête pas à confusion. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;

/** Code d'invitation « K7PM-Q2XD » : 31⁸ ≈ 8·10¹¹ possibilités, tiré par un générateur sûr. */
export function newInviteCode(): string {
  const chars = Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]);
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

/**
 * Code saisi ou lien collé → code stocké, null s'il est mal formé. On garde ce qui suit le dernier
 * « / » ou « = » (lien `…/groupes?code=K7PM-Q2XD`), sans casse ni tiret ni espace.
 */
export function normalizeInviteCode(input: string): string | null {
  const raw = input.trim().split(/[/=]/).pop() ?? "";
  const chars = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (chars.length !== CODE_LENGTH || [...chars].some((c) => !ALPHABET.includes(c))) return null;
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

const unknownField = { error: "Champ inconnu." };

export const createGroupSchema = z.strictObject(
  {
    name: z
      .string({ error: "Donne un nom au groupe." })
      .trim()
      .min(1, { error: "Donne un nom au groupe." })
      .max(40, { error: "Le nom du groupe fait 40 caractères maximum." }),
  },
  unknownField,
);
export type CreateGroupInput = z.infer<typeof createGroupSchema>;

export const joinGroupSchema = z.strictObject(
  {
    code: z.string({ error: "Colle le lien reçu ou tape le code." }).transform((value, ctx) => {
      const code = normalizeInviteCode(value);
      if (!code) {
        ctx.addIssue({
          code: "custom",
          message:
            "Code invalide : il a 8 lettres ou chiffres, par exemple K7PM-Q2XD (le tiret est facultatif).",
        });
        return z.NEVER;
      }
      return code;
    }),
  },
  unknownField,
);
export type JoinGroupInput = z.infer<typeof joinGroupSchema>;
