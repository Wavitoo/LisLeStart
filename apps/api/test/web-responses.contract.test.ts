import type {
  AdminOverview,
  Badge,
  PickemFeedResponse,
  PredictionFeedResponse,
  PredictionInput,
  AdminPickemResponse,
  AdminTournamentDetail,
  AdminTournamentSummary,
  AuthUser,
  CreatedTournament,
  Dispute,
  FriendGroup,
  Game,
  ImportBatchView,
  LeaderboardResponse,
  MyBracketPrediction,
  MyPrediction,
  MyPredictionsResponse,
  PredictionSettings,
  StageStandings,
  StartggStatusResponse,
  TournamentBracketResponse,
  TournamentCrowdResponse,
  TournamentDetail,
  TournamentFriendPredictionsResponse,
  TournamentListResponse,
  TournamentParticipantsResponse,
  UserProfile,
} from "@lislestart/shared";
import { describe, expect, it } from "vitest";
// Types que le web lit dans les réponses (read<T>, json() as T)
import type {
  AuditEntry,
  ConnectorPreview,
  ConnectorSearchPage,
} from "../../web/lib/api/admin-api";
import type { ApiSchedule } from "../../web/lib/api/public-api";
import type { AdminController } from "../src/admin/admin.controller";
import type { AuditController } from "../src/audit/audit.controller";
import type { AuthController } from "../src/auth/auth.controller";
import type { BadgesController } from "../src/badges/badges.controller";
import type { PickemController } from "../src/pickem/pickem.controller";
import type { ConnectorsController } from "../src/connectors/connectors.controller";
import type { GamesController } from "../src/games/games.controller";
import type { GroupsController } from "../src/groups/groups.controller";
import type { ImportsController } from "../src/imports/imports.controller";
import type { AdminPickemController } from "../src/pickem/pickem.controller";
import type { BracketPredictionController } from "../src/predictions/bracket-predictions.controller";
import type {
  MatchPredictionController,
  MyPredictionsController,
} from "../src/predictions/match-predictions.controller";
import type {
  PredictionFeedController,
  PredictionsController,
} from "../src/predictions/predictions.controller";
import type { TournamentScheduleController } from "../src/schedule/schedule.controller";
import type { PublicTournamentsController } from "../src/tournaments/public-tournaments.controller";
import type { TournamentsController } from "../src/tournaments/tournaments.controller";

/** Ce que JSON.stringify fait d'une valeur : Date → chaîne, méthodes et undefined retirés. */
type Json<T> = T extends Date
  ? string
  : T extends readonly unknown[]
    ? { [K in keyof T]: Json<T[K]> } // garde les tuples : un score [2, 1] reste une paire
    : T extends object
      ? { [K in keyof T as T[K] extends (...args: never[]) => unknown ? never : K]: Json<T[K]> }
      : T;

/** Réponse JSON d'une méthode de contrôleur Nest. */
type Res<C, K extends keyof C> = C[K] extends (...args: never[]) => infer R
  ? Json<Awaited<R>>
  : never;

/** Échoue à la compilation (pnpm typecheck) si l'API renvoie autre chose que ce que le web lit. */
type Sends<Api extends Web, Web> = Api extends Web ? true : never;
const sends = <Api extends Web, Web>(): Sends<Api, Web> => true as Sends<Api, Web>;

/**
 * Sens API → web du contrat : pour chaque route que le web lit, le type de réponse du
 * contrôleur doit être assignable au type que le web suppose. Le sens web → API (corps envoyés)
 * est vérifié à l'exécution par web-clients.contract.test.ts.
 */
const checks = [
  // Back-office
  sends<Res<GamesController, "list">, Game[]>(),
  sends<Res<AdminController, "overview">, AdminOverview>(),
  sends<Res<AdminController, "tournaments">, AdminTournamentSummary[]>(),
  sends<Res<AdminController, "tournament">, AdminTournamentDetail>(),
  sends<Res<AdminController, "predictionSettings">, PredictionSettings[]>(),
  sends<Res<AdminController, "disputes">, Dispute[]>(),
  sends<Res<AdminController, "startgg">, StartggStatusResponse>(),
  sends<Res<AdminPickemController, "overview">, AdminPickemResponse>(),
  sends<Res<AuditController, "list">, AuditEntry[]>(),
  sends<Res<TournamentsController, "create">, CreatedTournament>(),
  sends<Res<TournamentsController, "duplicate">, { id: string }>(),
  sends<Res<ImportsController, "preview">, ImportBatchView>(),
  sends<Res<ConnectorsController, "search">, ConnectorSearchPage>(),
  sends<Res<ConnectorsController, "resolve">, ConnectorPreview>(),
  // Pages publiques
  sends<Res<PublicTournamentsController, "list">, TournamentListResponse>(),
  sends<Res<PublicTournamentsController, "detail">, TournamentDetail>(),
  sends<Res<PublicTournamentsController, "bracket">, TournamentBracketResponse>(),
  sends<Res<PublicTournamentsController, "participants">, TournamentParticipantsResponse>(),
  sends<Res<PublicTournamentsController, "standings">, { stages: StageStandings[] }>(),
  sends<Res<TournamentScheduleController, "read">, ApiSchedule>(),
  // Pronostics, groupes, profil, compte
  sends<Res<PredictionsController, "crowd">, TournamentCrowdResponse>(),
  sends<Res<PredictionsController, "friends">, TournamentFriendPredictionsResponse>(),
  sends<Res<MyPredictionsController, "mine">, MyPredictionsResponse>(),
  sends<Res<MatchPredictionController, "save">, MyPrediction>(),
  sends<Res<BracketPredictionController, "get">, MyBracketPrediction>(),
  sends<Res<BracketPredictionController, "save">, MyBracketPrediction>(),
  sends<Res<GroupsController, "mine">, FriendGroup[]>(),
  sends<Res<GroupsController, "create">, FriendGroup>(),
  sends<Res<GroupsController, "join">, FriendGroup>(),
  sends<Res<GroupsController, "leaderboard">, LeaderboardResponse>(),
  sends<Res<BadgesController, "profile">, UserProfile>(),
  sends<Res<AuthController, "register">, AuthUser>(),
  sends<Res<AuthController, "login">, AuthUser>(),
  sends<Res<AuthController, "me">, AuthUser>(),
  // App mobile (apps/mobile/src/api/client.ts)
  sends<Res<PublicTournamentsController, "list">, TournamentListResponse>(),
  sends<Res<PredictionFeedController, "matches">, PredictionFeedResponse>(),
  sends<Res<MatchPredictionController, "save">, PredictionInput>(),
  sends<Res<PickemController, "feed">, PickemFeedResponse>(),
  sends<Res<PickemController, "answer">, { optionId: string }>(),
  sends<Res<BadgesController, "earned">, Badge[]>(),
];

// Témoins : si `Res` dégénérait en never, tout passerait. Ces deux erreurs doivent rester.
// @ts-expect-error la vue d'ensemble n'est pas le détail d'un tournoi
sends<Res<AdminController, "overview">, AdminTournamentDetail>();
// @ts-expect-error une Date sérialisée devient une chaîne, pas un nombre
sends<Json<{ at: Date }>, { at: number }>();

describe("contrat : réponses de l'API → types lus par le web et le mobile", () => {
  it("vérifié par le compilateur (pnpm typecheck)", () => {
    expect(checks.every(Boolean)).toBe(true);
  });
});
