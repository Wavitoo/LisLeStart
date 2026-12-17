import { applyDecorators } from "@nestjs/common";
import { ApiResponse } from "@nestjs/swagger";
import { DisputeErrorDto } from "./dto/disputes.dto";

/** Réponses d'erreur communes, une par code, avec un exemple de corps. */
const ERRORS: Record<number, { description: string; example: object }> = {
  400: {
    description: "Corps invalide : une erreur par champ (errors[]).",
    example: {
      statusCode: 400,
      message: "Certains champs sont invalides.",
      errors: [{ field: "games.0.scores", message: "Manche 1 : égalité 13-13 impossible…" }],
    },
  },
  401: {
    description: "Pas de session valide.",
    example: { statusCode: 401, message: "Connecte-toi pour continuer." },
  },
  403: {
    description:
      "Pas le capitaine d'une équipe du match (not_captain, not_a_side), ou rôle insuffisant.",
    example: {
      statusCode: 403,
      code: "not_captain",
      message: "Seul le capitaine de ton équipe déclare le résultat ou s'exprime dans le litige.",
    },
  },
  404: {
    description:
      "Introuvable. Un utilisateur étranger au match reçoit aussi 404 : l'existence d'une " +
      "déclaration ou d'un litige n'est jamais révélée.",
    example: { statusCode: 404, message: "Litige introuvable." },
  },
  409: {
    description:
      "État incompatible (code) : imported, format_unsupported, not_started, already_decided, " +
      "walkover, participants_unknown, dispute_open, dispute_closed, declaration_changed, " +
      "nothing_to_contest, statement_exists, too_many_files, too_many_links, concurrent_write…",
    example: {
      statusCode: 409,
      code: "dispute_open",
      message: "Un litige est ouvert sur ce match : l'administrateur le tranche.",
    },
  },
  413: {
    description: "Fichier trop volumineux (file_too_large) ou image trop grande (image_too_large).",
    example: {
      statusCode: 413,
      code: "file_too_large",
      message: "Fichier trop volumineux (maximum 5 Mo).",
    },
  },
  415: {
    description:
      "Type refusé : seules les images PNG, JPEG et WebP sont acceptées, d'après leurs octets.",
    example: {
      statusCode: 415,
      code: "unsupported_type",
      message: "Type de fichier refusé : seules les images PNG, JPEG et WebP sont acceptées.",
    },
  },
  429: {
    description: "Trop de requêtes : limitation de débit de la route.",
    example: { statusCode: 429, message: "ThrottlerException: Too Many Requests" },
  },
};

export const ApiErrors = (...codes: (keyof typeof ERRORS)[]) =>
  applyDecorators(
    ...codes.map((status) => ApiResponse({ status, type: DisputeErrorDto, ...ERRORS[status]! })),
  );
