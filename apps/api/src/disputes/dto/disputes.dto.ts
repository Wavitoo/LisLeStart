/**
 * Documentation OpenAPI des déclarations, litiges et preuves (#44). Les corps sont validés par
 * zod (disputes.schemas.ts) ; ces classes ne servent qu'au contrat publié sur /docs.
 */
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { GameInputDto } from "../../matches/dto/enter-result.dto";

const GAMES_EXAMPLE = [
  { scores: [13, 9], stats: { carte: "Mirage" } },
  { scores: [13, 11], stats: { carte: "Dust2" } },
];

export class DeclareResultDto {
  @ApiProperty({
    type: [GameInputDto],
    minItems: 1,
    maxItems: 7,
    example: GAMES_EXAMPLE,
    description:
      "Même forme et mêmes règles que la saisie de l'administrateur (POST /matches/{id}/result) : " +
      "manches dans l'ordre, scores dans l'ordre des emplacements du match, statistiques du jeu.",
  })
  games!: GameInputDto[];
}

export class ConfirmDeclarationDto {
  @ApiProperty({
    example: "clxdecl2",
    description:
      "Déclaration de l'autre camp confirmée telle quelle. Si elle a été remplacée ou retirée " +
      "entre-temps : 409 declaration_changed.",
  })
  declarationId!: string;
}

export class ContestDeclarationDto {
  @ApiPropertyOptional({
    maxLength: 2000,
    example: "La deuxième manche s'est terminée 11-13, voir la capture de l'écran de fin.",
    description:
      "Déclaration écrite du camp (texte brut, 2 000 caractères, caractères de contrôle retirés). " +
      "Ne mets pas de données personnelles inutiles.",
  })
  statement?: string;
}

export class DeclarationDto {
  @ApiProperty({ example: "clxdecl1" }) id!: string;
  @ApiProperty({ example: "clxteam1" }) teamId!: string;
  @ApiProperty({ enum: ["active", "confirmed", "withdrawn", "superseded", "archived"] })
  status!: string;
  @ApiProperty({ type: [GameInputDto], example: GAMES_EXAMPLE }) games!: GameInputDto[];
  @ApiProperty({ type: String, nullable: true, example: "clxteam1" }) winnerId!: string | null;
  @ApiProperty({ type: [Number], nullable: true, example: [2, 0] }) gamesWon!: number[] | null;
  @ApiProperty({ example: "2026-12-17T18:42:00.000Z" }) createdAt!: string;
  @ApiProperty({ type: String, nullable: true }) closedAt!: string | null;
  @ApiProperty({ description: "Déclaration du camp de l'utilisateur." }) mine!: boolean;
}

export class DifferenceDto {
  @ApiProperty({
    example: "games.1.scores",
    description: "winnerId, gamesWon, games.length, games.N.scores, games.N.stats.CLE",
  })
  field!: string;

  @ApiProperty({
    type: "object",
    additionalProperties: { oneOf: [{ type: "string" }, { type: "number" }], nullable: true },
    example: { clxteam1: "13-11", clxteam2: "11-13" },
    description: "Valeur déclarée par chaque camp (null : manche absente de sa déclaration).",
  })
  values!: Record<string, string | number | null>;
}

export class DisputeSummaryDto {
  @ApiProperty({ example: "clxdispute1" }) id!: string;
  @ApiProperty({ enum: ["open", "resolved", "superseded"] }) status!: string;
  @ApiProperty({ enum: ["conflict", "contest"] }) trigger!: string;
  @ApiProperty() openedAt!: string;
  @ApiProperty({ type: [DifferenceDto] }) differences!: DifferenceDto[];
}

export class DeclarationStateDto {
  @ApiProperty({ example: "clxmatch1" }) matchId!: string;
  @ApiProperty({
    enum: ["none", "awaiting_confirmation", "confirmed", "disputed"],
    description:
      "none : rien en cours ; awaiting_confirmation : au moins une déclaration attend l'autre " +
      "camp ; confirmed : résultat confirmé par tous les camps et enregistré ; disputed : litige.",
  })
  state!: string;
  @ApiProperty({ type: String, nullable: true, example: "clxteam1" }) myTeamId!: string | null;
  @ApiProperty({ type: [DeclarationDto] }) declarations!: DeclarationDto[];
  @ApiProperty({ type: DisputeSummaryDto, nullable: true }) dispute!: DisputeSummaryDto | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: "Événement CONFIRMED écrit par cet appel (accord des deux camps).",
  })
  resultEventId!: string | null;
  @ApiProperty({ description: "Rien n'a changé (même déclaration, confirmation déjà faite)." })
  alreadyApplied!: boolean;
}

export class PublicDeclarationStatusDto {
  @ApiProperty({ example: "clxmatch1" }) matchId!: string;
  @ApiProperty({ enum: ["none", "awaiting_confirmation", "disputed"] }) state!: string;
}

export class StatementDto {
  @ApiProperty({
    maxLength: 2000,
    example: "Notre joueur s'est déconnecté à la 3e minute, la manche devait être rejouée.",
    description:
      "Texte brut, 2 000 caractères, une seule déclaration par camp et par litige. Ne mets pas de " +
      "données personnelles inutiles (pas de capture de conversation privée, par exemple).",
  })
  text!: string;
}

export class EvidenceLinkInputDto {
  @ApiProperty({
    maxLength: 2048,
    example: "https://video.exemple.test/clip/123",
    description:
      "Lien https (vidéo, rediffusion). Jamais suivi ni récupéré par le serveur : stocké et " +
      "affiché comme texte. Au plus 3 liens par camp.",
  })
  url!: string;
}

export class EvidenceUploadDto {
  @ApiProperty({
    type: "string",
    format: "binary",
    description:
      "Une image PNG, JPEG ou WebP, 5 Mo maximum (EVIDENCE_MAX_BYTES), 8 192 pixels de côté. " +
      "Le type est lu dans les octets du fichier : l'extension et le Content-Type annoncés sont " +
      "ignorés. Le nom du fichier n'est ni utilisé ni conservé. Les métadonnées (EXIF : position " +
      "GPS, appareil ; XMP ; commentaires) sont retirées avant le stockage. 5 fichiers par camp.",
  })
  file!: unknown;
}

export class StatementViewDto {
  @ApiProperty() id!: string;
  @ApiProperty() teamId!: string;
  @ApiProperty() text!: string;
  @ApiProperty() createdAt!: string;
}

export class EvidenceDto {
  @ApiProperty({ example: "clxevidence1" }) id!: string;
  @ApiProperty() teamId!: string;
  @ApiProperty({ enum: ["file", "link"] }) kind!: string;
  @ApiProperty({ type: String, nullable: true, enum: ["image/png", "image/jpeg", "image/webp"] })
  mime!: string | null;
  @ApiProperty({ type: Number, nullable: true, example: 48213 }) size!: number | null;
  @ApiProperty({ type: String, nullable: true, description: "SHA-256 du fichier stocké." })
  sha256!: string | null;
  @ApiProperty({ type: Number, nullable: true }) width!: number | null;
  @ApiProperty({ type: Number, nullable: true }) height!: number | null;
  @ApiProperty({ type: String, nullable: true, description: "Lien https (kind « link »)." })
  url!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: "Suppression prévue (clôture du litige + durée de conservation).",
  })
  expiresAt!: string | null;
}

export class DisputeDto {
  @ApiProperty({ example: "clxdispute1" }) id!: string;
  @ApiProperty() matchId!: string;
  @ApiProperty() stageId!: string;
  @ApiProperty() tournamentId!: string;
  @ApiProperty({ enum: ["open", "resolved", "superseded"] }) status!: string;
  @ApiProperty({ enum: ["conflict", "contest"] }) trigger!: string;
  @ApiProperty() openedAt!: string;
  @ApiProperty({ type: [DifferenceDto] }) differences!: DifferenceDto[];
  @ApiProperty({ type: [String] }) teamIds!: string[];
  @ApiProperty({ type: String, nullable: true }) myTeamId!: string | null;
  @ApiProperty({ type: [DeclarationDto] }) declarations!: DeclarationDto[];
  @ApiProperty({ type: [StatementViewDto] }) statements!: StatementViewDto[];
  @ApiProperty({ type: [EvidenceDto] }) evidence!: EvidenceDto[];
  @ApiProperty({
    type: String,
    nullable: true,
    enum: ["ACCEPT_DECLARATION", "SET_RESULT", "FORFEIT", "REPLAY"],
  })
  decision!: string | null;
  @ApiProperty({ type: String, nullable: true }) decidedTeamId!: string | null;
  @ApiProperty({ type: String, nullable: true }) resolvedAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) resolutionNote!: string | null;
  @ApiProperty({ type: String, nullable: true }) resultEventId!: string | null;
  @ApiPropertyOptional({ description: "Décision : la même décision était déjà enregistrée." })
  alreadyApplied?: boolean;
}

export class ResolveDisputeDto {
  @ApiProperty({
    enum: ["ACCEPT_DECLARATION", "SET_RESULT", "FORFEIT", "REPLAY"],
    description:
      "ACCEPT_DECLARATION : retient la déclaration de teamId ; SET_RESULT : résultat saisi " +
      "(games, mêmes règles que POST /matches/{id}/result) ; FORFEIT : forfait de " +
      "forfeitingTeamId ou double forfait (both: true), chemin de POST /matches/{id}/forfeit ; " +
      "REPLAY : déclarations archivées, le match se rejoue et se redéclare.",
  })
  decision!: string;

  @ApiProperty({
    maxLength: 2000,
    example: "Capture de l'écran de fin vérifiée : 13-11 pour l'équipe 1.",
    description: "Obligatoire. Texte brut, visible des camps, jamais copié au journal d'audit.",
  })
  note!: string;

  @ApiPropertyOptional({
    description: "ACCEPT_DECLARATION : camp dont la déclaration est retenue.",
  })
  teamId?: string;

  @ApiPropertyOptional({ type: [GameInputDto], description: "SET_RESULT : le résultat final." })
  games?: GameInputDto[];

  @ApiPropertyOptional({ description: "FORFEIT : équipe forfait." })
  forfeitingTeamId?: string;

  @ApiPropertyOptional({ enum: [true], description: "FORFEIT : double forfait." })
  both?: true;
}

export class DisputeQueueItemDto {
  @ApiProperty() id!: string;
  @ApiProperty() matchId!: string;
  @ApiProperty() stageId!: string;
  @ApiProperty({ enum: ["open", "resolved", "superseded"] }) status!: string;
  @ApiProperty({ enum: ["conflict", "contest"] }) trigger!: string;
  @ApiProperty() openedAt!: string;
  @ApiProperty({ description: "Ouvert depuis (ou resté ouvert), en secondes." })
  ageSeconds!: number;
  @ApiProperty() differenceCount!: number;
  @ApiProperty({ type: String, nullable: true }) decision!: string | null;
  @ApiProperty({ type: String, nullable: true }) resolvedAt!: string | null;
}

export class PendingConfirmationDto {
  @ApiProperty() matchId!: string;
  @ApiProperty() stageId!: string;
  @ApiProperty({ type: [String] }) declaredTeamIds!: string[];
  @ApiProperty({ type: [String], description: "Camps qui n'ont encore ni déclaré ni confirmé." })
  waitingTeamIds!: string[];
  @ApiProperty({ description: "Première déclaration en attente." }) since!: string;
  @ApiProperty({ example: 420 }) waitingSeconds!: number;
}

export class DisputeErrorDto {
  @ApiProperty({ example: 409 }) statusCode!: number;
  @ApiPropertyOptional({ example: "dispute_open" }) code?: string;
  @ApiProperty({ example: "Un litige est ouvert sur ce match : l'administrateur le tranche." })
  message!: string;
}
