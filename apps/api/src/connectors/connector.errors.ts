/**
 * Erreurs d'un connecteur, indépendantes de HTTP, puis leur traduction en réponses de l'API.
 * Les messages sont en français et ne contiennent JAMAIS de valeur sensible (jeton, en-tête,
 * corps de réponse de la source) : ils sont écrits ici, jamais recopiés depuis la source.
 */
import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from "@nestjs/common";

export abstract class ConnectorError extends Error {
  abstract readonly kind:
    | "invalid_reference"
    | "not_configured"
    | "not_found"
    | "upstream"
    | "too_large"
    | "already_imported";
}

/** URL ou référence invalide (400). */
export class InvalidReferenceError extends ConnectorError {
  readonly kind = "invalid_reference";
  constructor(
    message: string,
    readonly field: "url" | "reference" | "name" | "page" = "reference",
  ) {
    super(message);
  }
}

/** Jeton absent (503) : le reste de la plateforme fonctionne normalement. */
export class NotConfiguredError extends ConnectorError {
  readonly kind = "not_configured";
  constructor(label: string) {
    super(
      `Le connecteur ${label} n'est pas configuré sur ce serveur (jeton absent). ` +
        "Les autres fonctions de la plateforme restent disponibles.",
    );
  }
}

/** Tournoi ou événement introuvable à la source (404). */
export class SourceNotFoundError extends ConnectorError {
  readonly kind = "not_found";
}

/**
 * Cause d'une erreur de la source, pour la synchronisation (#57) : elle décide de la réaction
 * (nouvel essai, arrêt, pause). Le message reste écrit ici, jamais recopié de la source.
 */
export type UpstreamCode =
  | "rate_limited"
  | "server"
  | "timeout"
  | "network"
  | "complexity"
  | "unauthorized"
  | "graphql"
  | "malformed"
  | "too_large"
  | "upstream";

/** Jeton refusé, erreur du service, réponse mal formée, limite épuisée (502). */
export class UpstreamError extends ConnectorError {
  readonly kind = "upstream";
  constructor(
    message: string,
    readonly code: UpstreamCode = "upstream",
  ) {
    super(message);
  }
}

/** Événement au-delà des plafonds d'import (413). */
export class ImportTooLargeError extends ConnectorError {
  readonly kind = "too_large";
}

/** Événement déjà importé (409), avec le tournoi existant. */
export class AlreadyImportedError extends ConnectorError {
  readonly kind = "already_imported";
  constructor(readonly tournamentId: string) {
    super("Cet événement est déjà importé. La re-synchronisation arrivera avec l'issue #57.");
  }
}

/** Erreur de connecteur → exception HTTP ; toute autre erreur est relancée telle quelle. */
export function toHttpError(error: unknown): unknown {
  if (!(error instanceof ConnectorError)) return error;
  switch (error.kind) {
    case "invalid_reference":
      return new BadRequestException({
        statusCode: 400,
        message: error.message,
        errors: [{ field: (error as InvalidReferenceError).field, message: error.message }],
      });
    case "not_configured":
      return new ServiceUnavailableException(error.message);
    case "not_found":
      return new NotFoundException(error.message);
    case "upstream":
      return new HttpException(
        { statusCode: HttpStatus.BAD_GATEWAY, message: error.message },
        HttpStatus.BAD_GATEWAY,
      );
    case "too_large":
      return new PayloadTooLargeException(error.message);
    case "already_imported":
      return new ConflictException({
        statusCode: 409,
        message: error.message,
        tournamentId: (error as AlreadyImportedError).tournamentId,
      });
  }
}
