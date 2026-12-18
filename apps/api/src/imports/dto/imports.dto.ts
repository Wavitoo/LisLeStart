/**
 * Contrat OpenAPI de l'import de fichiers (#47). Les corps sont validés par zod
 * (imports.schemas.ts) ; ces classes ne servent qu'au contrat publié sur /docs.
 */
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IMPORT_ISSUE_CODES, IMPORT_KINDS } from "@lislestart/shared";

export class ImportUploadDto {
  @ApiProperty({
    type: "string",
    format: "binary",
    description:
      "Le fichier CSV (UTF-8, séparateur « , » ou « ; ») ou JSON (format lislestart.import, " +
      "version 1), 1 Mo maximum (IMPORT_MAX_BYTES). Le type est lu dans les OCTETS : tableur " +
      "(xlsx, xls, ods), archive, PDF, image, HTML et contenu binaire → 415, quels que soient " +
      "l'extension et le Content-Type. Le nom du fichier n'est ni utilisé ni conservé ; le " +
      "fichier brut n'est jamais stocké.",
  })
  file!: unknown;
}

export class ImportDecisionDto {
  @ApiPropertyOptional({
    default: false,
    description:
      "Obligatoire (true) quand l'aperçu indique requiresConfirmation : des résultats ou des " +
      "pronostics d'arbre déjà enregistrés seront invalidés (signalés, historique conservé).",
  })
  confirmInvalidation?: boolean;
}

export class ImportIssueDto {
  @ApiProperty({ enum: ["error", "warning"] }) severity!: string;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 4,
    description: "Ligne PHYSIQUE du CSV (champs sur plusieurs lignes comptés) ; null en JSON.",
  })
  line!: number | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: "participants[12].seed",
    description: "Chemin JSON ; null en CSV.",
  })
  path!: string | null;
  @ApiProperty({ type: String, nullable: true, example: "seed" }) column!: string | null;
  @ApiProperty({ enum: IMPORT_ISSUE_CODES, example: "duplicate_seed" }) code!: string;
  @ApiProperty({ example: "Tête de série 2 déjà attribuée." }) message!: string;
  @ApiPropertyOptional({
    maxLength: 40,
    description: "Valeur fautive tronquée à 40 caractères (jamais journalisée).",
  })
  value?: string;
}

export class ImportRowDto {
  @ApiProperty({ type: Number, nullable: true }) line!: number | null;
  @ApiProperty({ type: String, nullable: true }) path!: string | null;
  @ApiProperty() valid!: boolean;
  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "Ligne normalisée (NFC, espaces retirés, types convertis).",
    example: { name: "Exemple Alpha", seed: 1, externalRef: "EX-001", checkedIn: true },
  })
  data!: Record<string, unknown>;
  @ApiProperty({ type: [ImportIssueDto] }) errors!: ImportIssueDto[];
  @ApiProperty({ type: [ImportIssueDto] }) warnings!: ImportIssueDto[];
}

export class ImportBatchDto {
  @ApiProperty({ example: "clximport1" }) id!: string;
  @ApiProperty({ type: String, nullable: true }) tournamentId!: string | null;
  @ApiProperty({ enum: IMPORT_KINDS }) kind!: string;
  @ApiProperty({ enum: ["csv", "json"] }) format!: string;
  @ApiProperty({ type: String, nullable: true }) stageId!: string | null;
  @ApiProperty() allowCorrections!: boolean;
  @ApiProperty({ enum: ["preview", "committed", "cancelled", "expired", "reverted"] })
  status!: string;
  @ApiProperty() createdAt!: string;
  @ApiProperty({ description: "Fin de validité de l'aperçu (30 minutes par défaut)." })
  expiresAt!: string;
  @ApiProperty({ type: String, nullable: true }) committedAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) cancelledAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) revertedAt!: string | null;
  @ApiProperty({ description: "Empreinte SHA-256 du fichier reçu (le fichier n'est pas gardé)." })
  fileSha256!: string;
  @ApiProperty() fileSize!: number;
  @ApiProperty() rowCount!: number;
  @ApiProperty() errorCount!: number;
  @ApiProperty() warningCount!: number;
  @ApiProperty({ type: [ImportIssueDto], description: "Les 100 premiers problèmes." })
  issues!: ImportIssueDto[];
  @ApiProperty() issuesTruncated!: boolean;
  @ApiProperty({
    type: [ImportRowDto],
    nullable: true,
    description: "Lignes de l'aperçu ; null une fois le lot terminé (lignes effacées).",
  })
  rows!: ImportRowDto[] | null;
  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description:
      "Effets : équipes créées, seeds, matchs saisis, corrigés ou forfaits, résultats invalidés, " +
      "pronostics concernés, phases suivantes périmées.",
  })
  summary!: Record<string, unknown>;
  @ApiProperty() requiresConfirmation!: boolean;
  @ApiProperty() canCommit!: boolean;
}

export class ImportErrorDto {
  @ApiProperty() statusCode!: number;
  @ApiPropertyOptional() code?: string;
  @ApiProperty() message!: string;
  @ApiPropertyOptional({ type: [ImportIssueDto] }) issues?: ImportIssueDto[];
}

const issue = (over: Record<string, unknown>) => ({
  severity: "error",
  line: null,
  path: null,
  column: null,
  ...over,
});

/** Aperçu avec une erreur et un avertissement (données fictives). */
export const PREVIEW_EXAMPLE = {
  id: "clximport1",
  tournamentId: "clxtournoi1",
  kind: "participants",
  format: "csv",
  stageId: null,
  allowCorrections: false,
  status: "preview",
  createdAt: "2026-12-18T10:00:00.000Z",
  expiresAt: "2026-12-18T10:30:00.000Z",
  committedAt: null,
  cancelledAt: null,
  revertedAt: null,
  fileSha256: "9f2c…",
  fileSize: 112,
  rowCount: 3,
  errorCount: 1,
  warningCount: 1,
  issues: [
    issue({
      line: 4,
      column: "name",
      code: "duplicate_name",
      message:
        "Ce nom est déjà utilisé par la ligne 2 du fichier (sans tenir compte des majuscules ni des accents).",
      value: "exemple alpha",
    }),
    issue({
      severity: "warning",
      line: 3,
      column: "name",
      code: "formula_like",
      message:
        "La valeur commence par =, +, - ou @ : elle est gardée comme du texte, jamais calculée.",
      value: "=Exemple",
    }),
  ],
  issuesTruncated: false,
  rows: [
    {
      line: 2,
      path: null,
      valid: true,
      data: { name: "Exemple Alpha", seed: 1, externalRef: null, checkedIn: null },
      errors: [],
      warnings: [],
    },
  ],
  summary: {
    validRows: 2,
    errorRows: 1,
    warnings: 1,
    participants: { create: 2, checkedIn: 0, seeded: 1, capacity: 8, occupiedAfter: 2 },
  },
  requiresConfirmation: false,
  canCommit: false,
};

export const IMPORT_ERRORS: Record<number, { description: string; example: object }> = {
  400: {
    description:
      "Fichier ou paramètres invalides : encodage (invalid_encoding), structure CSV (unclosed_quote, " +
      "invalid_quote, missing_header, duplicate_column, missing_column, unknown_column, " +
      "personal_data_column, too_many_rows, too_many_columns) ou JSON (invalid_json, forbidden_key, " +
      "too_deep, too_many_keys, unsafe_number, unsupported_version, kind_mismatch, unknown_field). " +
      "Les erreurs d'une LIGNE ne donnent pas 400 : elles sont dans l'aperçu.",
    example: {
      statusCode: 400,
      code: "unclosed_quote",
      message:
        "Guillemet jamais fermé : la valeur qui commence à cette ligne n'a pas de guillemet de fin.",
      issues: [issue({ line: 3, code: "unclosed_quote", message: "Guillemet jamais fermé…" })],
    },
  },
  401: {
    description: "Pas de session valide.",
    example: { statusCode: 401, message: "Connecte-toi pour continuer." },
  },
  403: {
    description: "Réservé aux administrateurs.",
    example: { statusCode: 403, message: "Réservé aux administrateurs." },
  },
  404: {
    description: "Tournoi, phase ou import introuvable.",
    example: { statusCode: 404, message: "Import introuvable." },
  },
  409: {
    description:
      "État incompatible (code) : imported (tournoi start.gg, lecture seule), already_generated, " +
      "import_in_progress, import_has_errors, preview_stale (l'état a changé depuis l'aperçu), " +
      "preview_expired, already_committed, invalidation_required, not_committed, revert_unsafe, " +
      "concurrent_write…",
    example: {
      statusCode: 409,
      code: "preview_stale",
      message:
        "Aperçu périmé : le tournoi a changé depuis l'aperçu. Renvoie le fichier pour un nouvel aperçu.",
    },
  },
  413: {
    description: "Fichier trop volumineux (file_too_large), coupé pendant la lecture.",
    example: {
      statusCode: 413,
      code: "file_too_large",
      message: "Fichier trop volumineux (maximum 1 Mo).",
    },
  },
  415: {
    description:
      "Type refusé (unsupported_type) d'après les octets : tableur, archive, PDF, image, HTML, " +
      "binaire ; ou envoi ni multipart ni text/csv.",
    example: {
      statusCode: 415,
      code: "unsupported_type",
      message:
        "Type de fichier refusé (archive zip ou tableur (xlsx, ods)) : envoie un fichier CSV ou JSON en texte UTF-8.",
    },
  },
  429: {
    description: "Trop de requêtes : 10 envois ou validations par minute.",
    example: { statusCode: 429, message: "ThrottlerException: Too Many Requests" },
  },
};
