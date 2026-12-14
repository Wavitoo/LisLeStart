import { ApiProperty } from "@nestjs/swagger";
import { AttributionDto } from "../../connectors/dto/connectors.dto";
import { MATCH_STATUSES } from "../matches.repository";

class MatchRefDto {
  @ApiProperty({ example: 1 }) round!: number;
  @ApiProperty({ example: 2 }) number!: number;
}

export class MatchSlotDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description: "Équipe (ou joueur en solo) ; null à déterminer ou exempt.",
  })
  participantId!: string | null;
  @ApiProperty({ type: Number, nullable: true, description: "Seed effectif dans l'étape." })
  seed!: number | null;
  @ApiProperty({ description: "Place vide : l'adversaire passe sans jouer." }) isBye!: boolean;
  @ApiProperty({ type: MatchRefDto, nullable: true, description: "Match d'origine." })
  from!: MatchRefDto | null;
  @ApiProperty({ enum: ["winner", "loser"], nullable: true }) fromResult!: string | null;
  @ApiProperty({ type: Number, nullable: true, description: "Manches gagnées." })
  score!: number | null;
}

export class MatchGameDto {
  @ApiProperty({ example: 1 }) number!: number;
  @ApiProperty({ type: [Number], example: [13, 9] }) scores!: [number, number];
  @ApiProperty({ enum: [0, 1], description: "Emplacement vainqueur de la manche." })
  winnerSlot!: 0 | 1;
  @ApiProperty({ type: "object", additionalProperties: true, example: { carte: "Mirage" } })
  stats!: Record<string, string | number>;
}

/** Match ; importé : `source`, `sourceUrl` et `attribution` en plus (mention d'origine). */
export class MatchDto extends AttributionDto {
  @ApiProperty() id!: string;
  @ApiProperty() stageId!: string;
  @ApiProperty({ description: "Unique sur l'étape (voir docs/tournament-formats.md)." })
  round!: number;
  @ApiProperty() number!: number;
  @ApiProperty({
    enum: ["winners", "losers", "grand_final"],
    nullable: true,
    description: "Élimination double seulement.",
  })
  bracket!: string | null;
  @ApiProperty({ description: "Tour dans son bracket, pour l'affichage." }) bracketRound!: number;
  @ApiProperty({ example: 3 }) bestOf!: number;
  @ApiProperty({ enum: MATCH_STATUSES }) status!: string;
  @ApiProperty({
    enum: ["bye", "pending", "ready", "done", "skipped"],
    description:
      "État calculé par le moteur : exempt, en attente d'un participant, jouable, joué, " +
      "ou reset de grande finale qui n'a pas lieu.",
  })
  state!: string;
  @ApiProperty({ type: String, nullable: true }) winnerId!: string | null;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) scheduledAt!: string | null;
  @ApiProperty({
    type: String,
    format: "date-time",
    nullable: true,
    description: "Début du match (horloge du serveur), renseigné au plus tard à la saisie.",
  })
  startedAt!: string | null;
  @ApiProperty({ type: [MatchSlotDto] }) slots!: MatchSlotDto[];
  @ApiProperty({ type: [MatchGameDto] }) games!: MatchGameDto[];
}

/** Étape ; importée : `source`, `sourceUrl` et `attribution` en plus (mention d'origine). */
export class StageMatchesDto extends AttributionDto {
  @ApiProperty() stageId!: string;
  @ApiProperty({
    enum: ["MATCH", "BRACKET", "BOTH"],
    example: "MATCH",
    description:
      "Mode de pronostic de la phase (#53) : match par match (défaut), arbre complet ou les deux.",
  })
  predictionMode!: string;
  @ApiProperty({
    enum: ["single_elimination", "double_elimination", "round_robin", "swiss"],
    description: "Poules et ronde suisse : étapes importées seulement (structure de la source).",
  })
  format!: string;
  @ApiProperty({ type: String, nullable: true }) championId!: string | null;
  @ApiProperty({ type: [MatchDto], description: "Triés par tour puis numéro." })
  matches!: MatchDto[];
}

export class EnterResultResponseDto {
  @ApiProperty({ type: MatchDto }) match!: MatchDto;
  @ApiProperty({
    type: [MatchDto],
    description: "Matchs réécrits : celui saisi et ceux où un participant a avancé.",
  })
  updated!: MatchDto[];
}
