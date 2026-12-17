import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import {
  ApiBody,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiExtraModels,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { AuthUser } from "@lislestart/shared";
import {
  CurrentUser,
  OptionalUser,
  PublicWithOptionalUser,
  Roles,
  SESSION_COOKIE,
} from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import {
  CallDto,
  CreateStationDto,
  MatchCallDto,
  MyScheduleDto,
  PatchMatchScheduleDto,
  PreviewDto,
  PreviewResultDto,
  PutMatchesDto,
  PutRoundsDto,
  RoundsDto,
  ScheduleChangeDto,
  ScheduleUpdatedEventDto,
  ShiftDto,
  StationDto,
  StationSuggestionDto,
  TournamentScheduleDto,
  UpdateStationDto,
} from "./dto/schedule.dto";
import { MatchCallService, type MatchCallView } from "./match-call.service";
import { ApiScheduleErrors } from "./openapi";
import {
  callSchema,
  createStationSchema,
  deleteRoundsQuerySchema,
  idSchema,
  patchMatchScheduleSchema,
  previewSchema,
  putMatchesSchema,
  putRoundsSchema,
  scheduleQuerySchema,
  shiftSchema,
  updateStationSchema,
  type CallInput,
  type CreateStationInput,
  type DeleteRoundsQuery,
  type PatchMatchScheduleInput,
  type PreviewInput,
  type PutMatchesInput,
  type PutRoundsInput,
  type ScheduleQuery,
  type ShiftInput,
  type UpdateStationInput,
} from "./schedule.schemas";
import {
  ScheduleService,
  type MyScheduleView,
  type PreviewView,
  type RoundsView,
  type ScheduleChangeView,
  type StationSuggestionView,
  type TournamentScheduleView,
} from "./schedule.service";
import { StationsService, type StationView } from "./stations.service";

const id = new ZodValidationPipe(idSchema);

const IMPORTED = "Tournoi importé (lecture seule) : 409 imported.";
const LOCK =
  "Verrou des pronostics : un horaire avancé avance le verrou, un horaire reculé AVANT le " +
  "verrou le repousse, un horaire reculé APRÈS le verrou ne rouvre jamais un pronostic " +
  "(Match.lockedAt, figé à l'heure du serveur).";
const NOTIFY =
  "Notifications : modification d'un horaire déjà fixé (≥ 1 minute) ou d'un poste déjà fixé ; " +
  "la première planification est silencieuse.";

/** Planification d'une phase (#46), réservée aux administrateurs. */
@ApiTags("planification")
@ApiCookieAuth(SESSION_COOKIE)
@ApiExtraModels(ScheduleUpdatedEventDto)
@Roles("admin")
@Controller("stages")
export class StageScheduleController {
  constructor(private readonly schedule: ScheduleService) {}

  @Get(":stageId/schedule/rounds")
  @ApiOperation({ summary: "Horaires par tour d'une phase" })
  @ApiOkResponse({ type: RoundsDto })
  @ApiScheduleErrors(400, 401, 403, 404, 429)
  rounds(@Param("stageId", id) stageId: string): Promise<RoundsView> {
    return this.schedule.rounds(stageId);
  }

  @Put(":stageId/schedule/rounds")
  @ApiOperation({
    summary: "Fixe l'horaire de tours (date, heure, durée estimée)",
    description:
      "Les tours listés sont créés ou remplacés (les autres ne changent pas). L'horaire est " +
      "recopié sur les matchs du tour, SAUF ceux dont l'horaire est fixé à la main (MANUAL) ou " +
      `qui ont commencé. ${LOCK} ${NOTIFY} Un seul résumé par personne. ${IMPORTED} Une ` +
      "transaction, atomique.",
  })
  @ApiBody({
    type: PutRoundsDto,
    examples: {
      tours: {
        value: {
          tours: [
            { round: 1, startsAt: "2027-01-23T14:00:00+01:00", durationMinutes: 45 },
            { round: 2, startsAt: "2027-01-23T15:00:00+01:00" },
          ],
        },
      },
    },
  })
  @ApiOkResponse({ type: ScheduleChangeDto })
  @ApiScheduleErrors(400, 401, 403, 404, 409, 429)
  putRounds(
    @Param("stageId", id) stageId: string,
    @Body(new ZodValidationPipe(putRoundsSchema)) body: PutRoundsInput,
    @CurrentUser() user: AuthUser,
  ): Promise<ScheduleChangeView> {
    return this.schedule.putRounds(stageId, body, user);
  }

  @Delete(":stageId/schedule/rounds")
  @ApiOperation({
    summary: "Retire l'horaire d'un tour (ou de tous)",
    description:
      "Les matchs qui suivaient cet horaire (ROUND) n'ont plus d'horaire ; les horaires MANUAL " +
      `ne changent pas. ${LOCK}`,
  })
  @ApiQuery({ name: "round", required: false, example: 2, description: "Absent : tous les tours." })
  @ApiOkResponse({ type: ScheduleChangeDto })
  @ApiScheduleErrors(400, 401, 403, 404, 409, 429)
  deleteRounds(
    @Param("stageId", id) stageId: string,
    @Query(new ZodValidationPipe(deleteRoundsQuerySchema)) query: DeleteRoundsQuery,
    @CurrentUser() user: AuthUser,
  ): Promise<ScheduleChangeView> {
    return this.schedule.deleteRounds(stageId, query.round, user);
  }

  @Put(":stageId/schedule/matches")
  @ApiOperation({
    summary: "Planifie plusieurs matchs de la phase (lot)",
    description:
      "Comme PATCH /matches/{id}/schedule pour chaque match, en une transaction. Un seul " +
      `résumé de notification par personne. ${LOCK}`,
  })
  @ApiBody({
    type: PutMatchesDto,
    examples: {
      lot: {
        value: {
          matches: [
            {
              matchId: "clxmatch1",
              scheduledAt: "2027-01-23T14:00:00+01:00",
              stationId: "clxposte1",
            },
            { matchId: "clxmatch2", estimatedDurationMinutes: 60 },
          ],
        },
      },
    },
  })
  @ApiOkResponse({ type: ScheduleChangeDto })
  @ApiScheduleErrors(400, 401, 403, 404, 409, 429)
  putMatches(
    @Param("stageId", id) stageId: string,
    @Body(new ZodValidationPipe(putMatchesSchema)) body: PutMatchesInput,
    @CurrentUser() user: AuthUser,
  ): Promise<ScheduleChangeView> {
    return this.schedule.putMatches(stageId, body, user);
  }

  @Post(":stageId/schedule/shift")
  @HttpCode(200)
  @ApiOperation({
    summary: "Décale les horaires de la phase",
    description:
      "Décale de `minutes` les horaires des tours (à partir de `fromRound`) et des matchs non " +
      `démarrés de ces tours. Aucun horaire ne peut passer dans le passé. ${LOCK} Un seul ` +
      "résumé de notification par personne.",
  })
  @ApiBody({ type: ShiftDto, examples: { retard: { value: { fromRound: 2, minutes: 20 } } } })
  @ApiOkResponse({ type: ScheduleChangeDto })
  @ApiScheduleErrors(400, 401, 403, 404, 409, 429)
  shift(
    @Param("stageId", id) stageId: string,
    @Body(new ZodValidationPipe(shiftSchema)) body: ShiftInput,
    @CurrentUser() user: AuthUser,
  ): Promise<ScheduleChangeView> {
    return this.schedule.shift(stageId, body, user);
  }

  @Post(":stageId/schedule/preview")
  @HttpCode(200)
  @ApiOperation({
    summary: "Aperçu des conflits (aucune écriture)",
    description:
      "Applique en mémoire des horaires de tour et/ou des changements de match, puis renvoie les " +
      "conflits qui les concernent et les horaires effectifs. Corps vide : conflits actuels de " +
      "la phase.",
  })
  @ApiBody({
    type: PreviewDto,
    examples: { tour: { value: { tours: [{ round: 1, startsAt: "2027-01-23T14:00:00+01:00" }] } } },
  })
  @ApiOkResponse({ type: PreviewResultDto })
  @ApiScheduleErrors(400, 401, 403, 404, 409, 429)
  preview(
    @Param("stageId", id) stageId: string,
    @Body(new ZodValidationPipe(previewSchema)) body: PreviewInput,
  ): Promise<PreviewView> {
    return this.schedule.preview(stageId, body ?? {});
  }

  @Get(":stageId/schedule/station-suggestion")
  @ApiOperation({
    summary: "Suggère une affectation des postes (aucune écriture)",
    description:
      "Répartit les matchs non démarrés par ordre d'horaire sur les postes actifs, sans " +
      "chevauchement (créneaux des autres phases compris). Liste les matchs non placés. " +
      "Appliquer ensuite avec PUT /stages/{stageId}/schedule/matches.",
  })
  @ApiOkResponse({ type: StationSuggestionDto })
  @ApiScheduleErrors(400, 401, 403, 404, 409, 429)
  suggestion(@Param("stageId", id) stageId: string): Promise<StationSuggestionView> {
    return this.schedule.stationSuggestion(stageId);
  }
}

/** Planification et appel d'un match (#46), réservés aux administrateurs. */
@ApiTags("planification")
@ApiCookieAuth(SESSION_COOKIE)
@Roles("admin")
@Controller("matches")
export class MatchScheduleController {
  constructor(
    private readonly schedule: ScheduleService,
    private readonly calls: MatchCallService,
  ) {}

  @Patch(":id/schedule")
  @ApiOperation({
    summary: "Horaire, durée estimée et poste d'un match",
    description:
      "Champ absent : inchangé ; null : retiré. Un horaire fixé ici (MANUAL) n'est jamais " +
      "écrasé par l'horaire du tour. Refusé (409) pour un match démarré, terminé ou gagné " +
      `d'office. ${LOCK} ${NOTIFY}`,
  })
  @ApiBody({
    type: PatchMatchScheduleDto,
    examples: {
      horaire: {
        value: { scheduledAt: "2027-01-23T15:30:00+01:00", estimatedDurationMinutes: 40 },
      },
      poste: { value: { stationId: "clxposte2" } },
      conflitAccepte: { value: { stationId: "clxposte1", confirmConflicts: true } },
    },
  })
  @ApiOkResponse({ type: ScheduleChangeDto })
  @ApiScheduleErrors(400, 401, 403, 404, 409, 429)
  patch(
    @Param("id", id) matchId: string,
    @Body(new ZodValidationPipe(patchMatchScheduleSchema)) body: PatchMatchScheduleInput,
    @CurrentUser() user: AuthUser,
  ): Promise<ScheduleChangeView> {
    return this.schedule.patchMatch(matchId, body, user);
  }

  @Post(":id/call")
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: "Appelle un match",
    description:
      "Statut CALLED, heure d'appel (horloge du serveur), nombre d'appels, poste si fourni. " +
      "Notifie tous les membres (titulaires et remplaçants) des deux équipes (MATCH_CALLED ; " +
      "rappel : reminder: true). Rappel permis 5 minutes après l'appel précédent (429 avant). " +
      "N'ouvre ni ne ferme rien : le début réel reste POST /matches/{id}/start. Refusé (409) " +
      `si un camp est inconnu, si le match a commencé ou est terminé. ${IMPORTED}`,
  })
  @ApiBody({
    type: CallDto,
    required: false,
    examples: { simple: { value: {} }, poste: { value: { stationId: "clxposte1" } } },
  })
  @ApiOkResponse({ type: MatchCallDto })
  @ApiScheduleErrors(400, 401, 403, 404, 409, 429)
  call(
    @Param("id", id) matchId: string,
    @Body(new ZodValidationPipe(callSchema)) body: CallInput,
    @CurrentUser() user: AuthUser,
  ): Promise<MatchCallView> {
    return this.calls.call(matchId, body, user);
  }

  @Delete(":id/call")
  @ApiOperation({
    summary: "Annule l'appel d'un match",
    description:
      "Retour au statut SCHEDULED ; notifie les membres des deux équipes " +
      "(MATCH_CALL_CANCELLED). Le délai minimal avant un nouvel appel reste compté depuis le " +
      "dernier appel.",
  })
  @ApiOkResponse({ type: MatchCallDto })
  @ApiScheduleErrors(400, 401, 403, 404, 409, 429)
  cancel(@Param("id", id) matchId: string, @CurrentUser() user: AuthUser): Promise<MatchCallView> {
    return this.calls.cancel(matchId, user);
  }
}

/** Planning public d'un tournoi, « mes matchs » et postes (#46). */
@ApiTags("planification")
@Controller("tournaments")
export class TournamentScheduleController {
  constructor(
    private readonly schedule: ScheduleService,
    private readonly stations: StationsService,
  ) {}

  @Get(":id/schedule")
  @PublicWithOptionalUser()
  @ApiOperation({
    summary: "Planning du tournoi",
    description:
      "Public pour un tournoi public (privé : administrateurs seulement, sinon 404). Matchs par " +
      "jour (fuseau du tournoi) et par tour : horaire en UTC et libellé local, durée, fin " +
      "estimée, poste, état « appelé ». Filtres : équipe, poste, jour. Temps réel : événement " +
      "Socket.IO `schedule:updated` (salle du tournoi), puis recharger.",
  })
  @ApiQuery({ name: "teamId", required: false })
  @ApiQuery({ name: "stationId", required: false })
  @ApiQuery({ name: "day", required: false, example: "2027-01-23" })
  @ApiOkResponse({ type: TournamentScheduleDto })
  @ApiScheduleErrors(400, 404, 429)
  read(
    @Param("id", id) tournamentId: string,
    @Query(new ZodValidationPipe(scheduleQuerySchema)) query: ScheduleQuery,
    @OptionalUser() user: AuthUser | undefined,
  ): Promise<TournamentScheduleView> {
    return this.schedule.tournamentSchedule(tournamentId, user, query);
  }

  @Get(":id/schedule/me")
  @ApiCookieAuth(SESSION_COOKIE)
  @ApiOperation({
    summary: "Mes prochains matchs dans le tournoi",
    description: "Matchs non terminés des équipes dont je suis membre, par horaire.",
  })
  @ApiOkResponse({ type: MyScheduleDto })
  @ApiScheduleErrors(400, 401, 404, 429)
  mine(
    @Param("id", id) tournamentId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<MyScheduleView> {
    return this.schedule.mySchedule(tournamentId, user);
  }

  @Get(":id/stations")
  @Roles("admin")
  @ApiCookieAuth(SESSION_COOKIE)
  @ApiOperation({ summary: "Postes du tournoi (actifs et désactivés)" })
  @ApiOkResponse({ type: [StationDto] })
  @ApiScheduleErrors(400, 401, 403, 404, 429)
  listStations(@Param("id", id) tournamentId: string): Promise<StationView[]> {
    return this.stations.list(tournamentId);
  }

  @Post(":id/stations")
  @Roles("admin")
  @ApiCookieAuth(SESSION_COOKIE)
  @ApiOperation({
    summary: "Déclare un poste, une table ou un terrain",
    description:
      "Tournoi en présentiel ou hybride seulement (409 online), jamais importé (409 imported). " +
      "Nom unique par tournoi sans tenir compte de la casse ni des accents (409 " +
      "station_name_taken). 100 postes au plus (409 too_many_stations).",
  })
  @ApiBody({
    type: CreateStationDto,
    examples: { table: { value: { name: "Table 3", kind: "TABLE" } } },
  })
  @ApiCreatedResponse({ type: StationDto })
  @ApiScheduleErrors(400, 401, 403, 404, 409, 429)
  createStation(
    @Param("id", id) tournamentId: string,
    @Body(new ZodValidationPipe(createStationSchema)) body: CreateStationInput,
    @CurrentUser() user: AuthUser,
  ): Promise<StationView> {
    return this.stations.create(tournamentId, body, user);
  }

  @Patch(":id/stations/:stationId")
  @Roles("admin")
  @ApiCookieAuth(SESSION_COOKIE)
  @ApiOperation({
    summary: "Modifie un poste (nom, type, note, actif, ordre)",
    description: "Désactiver un poste le retire des suggestions ; ses matchs le gardent.",
  })
  @ApiBody({ type: UpdateStationDto, examples: { desactiver: { value: { active: false } } } })
  @ApiOkResponse({ type: StationDto })
  @ApiScheduleErrors(400, 401, 403, 404, 409, 429)
  updateStation(
    @Param("id", id) tournamentId: string,
    @Param("stationId", id) stationId: string,
    @Body(new ZodValidationPipe(updateStationSchema)) body: UpdateStationInput,
    @CurrentUser() user: AuthUser,
  ): Promise<StationView> {
    return this.stations.update(tournamentId, stationId, body, user);
  }

  @Delete(":id/stations/:stationId")
  @HttpCode(204)
  @Roles("admin")
  @ApiCookieAuth(SESSION_COOKIE)
  @ApiOperation({
    summary: "Supprime un poste",
    description:
      "Refusé (409 station_in_use) tant qu'un match non terminé y est rattaché : le désactiver.",
  })
  @ApiNoContentResponse({ description: "Poste supprimé." })
  @ApiScheduleErrors(400, 401, 403, 404, 409, 429)
  async deleteStation(
    @Param("id", id) tournamentId: string,
    @Param("stationId", id) stationId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<void> {
    await this.stations.remove(tournamentId, stationId, user);
  }
}
