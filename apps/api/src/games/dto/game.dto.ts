import { ApiProperty } from "@nestjs/swagger";
import { StatDefinitionDto } from "./stat-definition.dto";

export class GameDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: "Baby-foot" }) name!: string;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 25,
    description: "Durée estimée d'un match en minutes (#46) ; null : 30 minutes par défaut.",
  })
  defaultMatchDurationMinutes!: number | null;
  @ApiProperty({ type: [StatDefinitionDto], description: "Triées par clé." })
  statistics!: StatDefinitionDto[];
}
