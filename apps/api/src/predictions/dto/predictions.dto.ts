import { ApiProperty } from "@nestjs/swagger";

/* Classes de documentation OpenAPI uniquement ; les types font foi dans @lislestart/shared. */

class CrowdShareDto {
  @ApiProperty() participantId!: string;
  @ApiProperty({ example: 996 }) count!: number;
  @ApiProperty({ example: 72, description: "Pourcentage entier ; la somme fait 100." })
  percent!: number;
}

class ScoreShareDto {
  @ApiProperty({ type: [Number], example: [2, 1], description: "Dans l'ordre des emplacements." })
  score!: [number, number];
  @ApiProperty({ example: 429 }) count!: number;
  @ApiProperty({ example: 31 }) percent!: number;
}

class MatchCrowdDto {
  @ApiProperty() matchId!: string;
  @ApiProperty({ example: 1384 }) predictionCount!: number;
  @ApiProperty({ type: [CrowdShareDto], description: "Un élément par participant, 0 % compris." })
  winners!: CrowdShareDto[];
  @ApiProperty({ type: [ScoreShareDto], description: "Du plus choisi au moins choisi." })
  scores!: ScoreShareDto[];
}

export class TournamentCrowdDto {
  @ApiProperty({ description: "Heure du serveur (ISO 8601)." }) serverTime!: string;
  @ApiProperty({ type: [MatchCrowdDto], description: "Matchs verrouillés seulement." })
  matches!: MatchCrowdDto[];
}

class FriendPredictionDto {
  @ApiProperty() userId!: string;
  @ApiProperty({ example: "Mila.K" }) displayName!: string;
  @ApiProperty({ description: "Ligne de l'utilisateur connecté." }) isMe!: boolean;
  @ApiProperty() winnerId!: string;
  @ApiProperty({ type: [Number], nullable: true, example: [2, 0] }) score!: [number, number] | null;
}

class MatchFriendPredictionsDto {
  @ApiProperty() matchId!: string;
  @ApiProperty({ type: [FriendPredictionDto], description: "Ma ligne en premier." })
  predictions!: FriendPredictionDto[];
}

export class TournamentFriendPredictionsDto {
  @ApiProperty({ type: [String], example: ["LAN du jeudi"] }) groupNames!: string[];
  @ApiProperty({ type: [MatchFriendPredictionsDto], description: "Matchs verrouillés seulement." })
  matches!: MatchFriendPredictionsDto[];
}
