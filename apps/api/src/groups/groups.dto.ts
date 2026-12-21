import { ApiProperty } from "@nestjs/swagger";

/* Classes de documentation OpenAPI uniquement ; les types font foi dans @lislestart/shared. */

export class CreateGroupDto {
  @ApiProperty({ example: "LAN du jeudi", minLength: 1, maxLength: 40 }) name!: string;
}

export class JoinGroupDto {
  @ApiProperty({
    example: "K7PM-Q2XD",
    description: "Code d'invitation ou lien qui le contient ; casse, tiret et espaces ignorés.",
  })
  code!: string;
}

export class FriendGroupDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: "LAN du jeudi" }) name!: string;
  @ApiProperty({ example: 8 }) memberCount!: number;
  @ApiProperty({ example: "K7PM-Q2XD", description: "À partager pour inviter des amis." })
  inviteCode!: string;
}

class LeaderboardEntryDto {
  @ApiProperty({ example: 1, description: "Ex æquo au même rang." }) rank!: number;
  @ApiProperty() userId!: string;
  @ApiProperty({ example: "Mila.K" }) displayName!: string;
  @ApiProperty({ example: 1185 }) points!: number;
}

export class LeaderboardDto {
  @ApiProperty({ enum: ["global", "season", "tournament", "group"] }) scope!: string;
  @ApiProperty({ example: "LAN du jeudi" }) title!: string;
  @ApiProperty({ type: [LeaderboardEntryDto], description: "Les 10 premiers." })
  entries!: LeaderboardEntryDto[];
  @ApiProperty({ type: LeaderboardEntryDto, nullable: true, description: "Ma ligne." })
  me!: LeaderboardEntryDto | null;
  @ApiProperty({ example: 8 }) participantCount!: number;
  @ApiProperty({ example: 10, nullable: true, description: "Offset de la page suivante." })
  nextOffset!: number | null;
}
