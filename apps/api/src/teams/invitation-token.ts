import { createHash, randomBytes } from "node:crypto";

/**
 * Jetons d'invitation (#31). Ce sont des secrets : le jeton n'est renvoyé qu'une fois, à la
 * création ; seul son hachage SHA-256 est stocké. Jamais dans un journal, l'audit, un message
 * d'erreur ni une autre réponse.
 */

/** 256 bits aléatoires (générateur cryptographique), en base64url : 43 caractères. */
export function newInvitationToken(): string {
  return randomBytes(32).toString("base64url");
}

const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

/** Forme d'un jeton émis ici ; une autre forme est traitée comme un jeton inconnu (404). */
export const isWellFormedToken = (token: string): boolean => TOKEN_FORMAT.test(token);

/**
 * SHA-256 en hexadécimal. Un sel est inutile : le jeton a 256 bits d'entropie (pas de
 * dictionnaire possible) et doit être retrouvé par égalité, via l'index unique.
 */
export function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
