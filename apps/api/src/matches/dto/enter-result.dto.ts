import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/** Documentation OpenAPI seulement : le corps est validé par zod (matches.schemas.ts). */
export class GameInputDto {
  @ApiProperty({
    type: [Number],
    minItems: 2,
    maxItems: 2,
    example: [13, 9],
    description:
      "Score de chaque emplacement, dans l'ordre du match : entiers ≥ 0, sans égalité " +
      "(le vainqueur de la manche est celui qui a le plus grand score).",
  })
  scores!: [number, number];

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: { oneOf: [{ type: "number" }, { type: "string" }] },
    example: { carte: "Mirage", kills: 27, mvp: "clxjoueur1" },
    description:
      "Clé d'une statistique du jeu → valeur. NUMBER : nombre ≥ 0 ; CHOICE : une valeur de la " +
      "liste ; PLAYER : identifiant d'un joueur de l'une des deux équipes. Vide par défaut.",
  })
  stats?: Record<string, string | number>;
}

export class EnterResultDto {
  @ApiProperty({
    type: [GameInputDto],
    minItems: 1,
    maxItems: 7,
    description:
      "Manches dans l'ordre où elles ont été jouées, jusqu'à la victoire : 1 en BO1, 2 ou 3 " +
      "en BO3, 3 à 5 en BO5. Aucune manche après la victoire.",
    example: [
      { scores: [13, 9], stats: { carte: "Mirage", mvp: "clxjoueur1" } },
      { scores: [7, 13], stats: { carte: "Dust2" } },
      { scores: [13, 11], stats: { carte: "Inferno" } },
    ],
  })
  games!: GameInputDto[];
}
