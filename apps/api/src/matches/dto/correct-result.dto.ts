import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { GameInputDto } from "./enter-result.dto";
import { MatchDto } from "./match.dto";

/** Documentation OpenAPI seulement : le corps est validé par zod (matches.schemas.ts). */
export class CorrectResultDto {
  @ApiProperty({
    type: [GameInputDto],
    minItems: 1,
    maxItems: 7,
    description:
      "Toutes les manches du match corrigé, mêmes règles que la saisie : statistiques du jeu " +
      "validées, issue du BO complète, aucune manche après la victoire.",
    example: [
      { scores: [9, 13], stats: { carte: "Mirage" } },
      { scores: [11, 13], stats: { carte: "Dust2" } },
    ],
  })
  games!: GameInputDto[];

  @ApiProperty({
    minLength: 1,
    maxLength: 500,
    example: "Score inversé à la saisie, vérifié sur la feuille de match.",
    description: "Motif de la correction, conservé dans l'historique et le journal d'audit.",
  })
  reason!: string;

  @ApiPropertyOptional({
    default: false,
    description:
      "À passer à true, après un 409 « invalidation_required », pour confirmer la remise à zéro " +
      "des résultats en aval qui ne tiennent plus.",
  })
  confirmInvalidation?: boolean;
}

export class InvalidationImpactDto {
  @ApiProperty({ example: "clxdemie1" }) matchId!: string;
  @ApiProperty({ example: 2 }) round!: number;
  @ApiProperty({ example: 1 }) number!: number;
  @ApiProperty({ enum: ["winners", "losers", "grand_final"], nullable: true })
  bracket!: string | null;
  @ApiProperty({ example: 1 }) bracketRound!: number;
  @ApiProperty({ description: "ResultEvent qui n'est plus appliqué (il reste dans l'historique)." })
  eventId!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: "Vainqueur de ce résultat ; null pour un double forfait (#45).",
  })
  winnerId!: string | null;
  @ApiProperty({
    enum: [
      "participants_changed",
      "winner_not_in_match",
      "slot_empty",
      "reset_not_needed",
      "decided_by_walkover",
    ],
    description:
      "participants_changed : le match n'oppose plus les mêmes participants ; " +
      "winner_not_in_match : le vainqueur ne joue plus ce match ; slot_empty : un participant " +
      "manque ; reset_not_needed : reset de grande finale qui n'a plus lieu ; " +
      "decided_by_walkover (#45) : le match est désormais gagné d'office.",
  })
  code!: string;
  @ApiProperty({ example: "Résultat ignoré : M2.1 n'oppose plus les mêmes participants." })
  message!: string;
}

export class InvalidationConflictDto {
  @ApiProperty({ example: 409 }) statusCode!: number;
  @ApiProperty({ example: "invalidation_required" }) code!: string;
  @ApiProperty({
    example:
      "Cette correction invalide 1 résultat en aval. Renvoie la requête avec " +
      "confirmInvalidation: true pour le remettre à zéro.",
  })
  message!: string;
  @ApiProperty({
    type: [InvalidationImpactDto],
    example: [
      {
        matchId: "clxdemie1",
        round: 2,
        number: 1,
        bracket: null,
        bracketRound: 2,
        eventId: "clxevent42",
        winnerId: "clxequipe1",
        code: "participants_changed",
        message: "Résultat ignoré : M2.1 n'oppose plus les mêmes participants.",
      },
    ],
  })
  impacts!: InvalidationImpactDto[];
  @ApiProperty({
    type: [String],
    description: "Matchs dont l'état changerait (le match corrigé compris).",
    example: ["clxquart1", "clxdemie1", "clxfinale"],
  })
  changed!: string[];
}

export class CorrectResultResponseDto {
  @ApiProperty({ type: MatchDto }) match!: MatchDto;
  @ApiProperty({
    type: [MatchDto],
    description: "Matchs réécrits par le recalcul, le match corrigé compris.",
  })
  changed!: MatchDto[];
  @ApiProperty({ type: [InvalidationImpactDto], description: "Résultats remis à zéro." })
  invalidated!: InvalidationImpactDto[];
}

export class RecomputeResponseDto {
  @ApiProperty() stageId!: string;
  @ApiProperty({ type: [MatchDto], description: "Matchs réécrits ; vide si l'état était à jour." })
  changed!: MatchDto[];
  @ApiProperty({ type: [InvalidationImpactDto] })
  invalidated!: InvalidationImpactDto[];
}

class EventActorDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: "Admin" }) displayName!: string;
}

export class ResultEventDto {
  @ApiProperty() id!: string;
  @ApiProperty() matchId!: string;
  @ApiProperty({
    enum: ["ENTERED", "DECLARED", "CONFIRMED", "CORRECTED", "IMPORTED", "SYNCED", "VOIDED"],
    description: "DECLARED n'est jamais appliqué tel quel (double confirmation, issue #44).",
  })
  type!: string;
  @ApiProperty({ enum: ["INTERNAL", "FILE_IMPORT", "STARTGG"] }) source!: string;
  @ApiProperty({ type: EventActorDto, nullable: true, description: "Null pour une synchro." })
  actor!: EventActorDto | null;
  @ApiProperty({ type: String, format: "date-time" }) createdAt!: string;
  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "Résultat complet : participants, vainqueur, manches gagnées, manches, motif.",
    example: {
      participants: ["clxequipe8", "clxequipe1"],
      winnerId: "clxequipe8",
      gamesWon: [1, 0],
      games: [{ number: 1, scores: [13, 9], winnerSlot: 0, stats: { carte: "Mirage" } }],
      reason: "Score inversé à la saisie.",
    },
  })
  payload!: Record<string, unknown>;
}
