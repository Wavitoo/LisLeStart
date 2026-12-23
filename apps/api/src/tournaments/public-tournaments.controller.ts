import { BadRequestException, Controller, Get, Param, Query } from "@nestjs/common";
import { ApiNotFoundResponse, ApiOkResponse, ApiQuery, ApiTags } from "@nestjs/swagger";
import type {
  StageStandings,
  TournamentBracketResponse,
  TournamentDetail,
  TournamentListResponse,
  TournamentParticipantsResponse,
} from "@lislestart/shared";
import { Public } from "../auth/access";
import {
  PublicTournamentsService,
  type TournamentStatusFilter,
} from "./public-tournaments.service";

const STATUSES: TournamentStatusFilter[] = ["live", "upcoming", "finished", "all"];

/** Lecture publique des tournois : sans session, seuls les tournois publics sont visibles. */
@ApiTags("tournois")
@Public()
@Controller("tournaments")
export class PublicTournamentsController {
  constructor(private readonly tournaments: PublicTournamentsService) {}

  @Get()
  @ApiQuery({ name: "status", required: false, enum: STATUSES, description: "Par défaut : tous." })
  @ApiOkResponse({ description: "Tournois publics, avec l'heure du serveur." })
  list(@Query("status") status?: string): Promise<TournamentListResponse> {
    if (status !== undefined && !STATUSES.includes(status as TournamentStatusFilter)) {
      throw new BadRequestException("Statut inconnu : live, upcoming, finished ou all.");
    }
    return this.tournaments.list((status as TournamentStatusFilter | undefined) ?? "all");
  }

  @Get(":id")
  @ApiOkResponse({ description: "Page publique du tournoi." })
  @ApiNotFoundResponse({ description: "Tournoi inconnu ou sur invitation." })
  detail(@Param("id") id: string): Promise<TournamentDetail> {
    return this.tournaments.detail(id);
  }

  @Get(":id/bracket")
  @ApiOkResponse({ description: "Phases, tours et matchs, en direct." })
  @ApiNotFoundResponse({ description: "Tournoi inconnu ou sur invitation." })
  bracket(@Param("id") id: string): Promise<TournamentBracketResponse> {
    return this.tournaments.bracket(id);
  }

  @Get(":id/participants")
  @ApiOkResponse({ description: "Participants admis, tête de série d'abord, et leur check-in." })
  @ApiNotFoundResponse({ description: "Tournoi inconnu ou sur invitation." })
  participants(@Param("id") id: string): Promise<TournamentParticipantsResponse> {
    return this.tournaments.participants(id);
  }

  @Get(":id/standings")
  @ApiOkResponse({
    description:
      "Classement de chaque phase commencée (poules, suisse, FFA : provisoire ; élimination : " +
      "une fois finie), disqualifiés classés derniers.",
  })
  @ApiNotFoundResponse({ description: "Tournoi inconnu ou sur invitation." })
  standings(@Param("id") id: string): Promise<{ stages: StageStandings[] }> {
    return this.tournaments.standings(id);
  }
}
