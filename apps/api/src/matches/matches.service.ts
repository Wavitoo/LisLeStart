import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from "@nestjs/common";
import {
  BracketError,
  computeMatchOutcome,
  gamesToWin,
  MatchResultError,
  validateMatchGameStats,
} from "@lislestart/engine";
import type { AuthUser } from "@lislestart/shared";
import type { FieldError } from "../app.setup";
import { AuditService } from "../audit/audit.service";
import {
  BracketMismatchError,
  generateMatches,
  isEliminationFormat,
  matchKey,
  planUpdates,
  resolveStage,
  type EliminationFormat,
  type EngineState,
  type ResolvedStage,
} from "./bracket";
import {
  ConcurrentWriteError,
  MatchesRepository,
  type StageSnapshot,
  type StoredGame,
  type StoredMatch,
} from "./matches.repository";
import type { EnterResultInput } from "./matches.schemas";

/** Match tel que renvoyé par l'API : la ligne en base, enrichie de l'état calculé par le moteur. */
export interface MatchView extends Omit<StoredMatch, "games"> {
  bracket: "winners" | "losers" | "grand_final" | null;
  bracketRound: number;
  state: EngineState;
  winnerId: string | null;
  games: StoredGame[];
}

export interface StageMatchesView {
  stageId: string;
  format: EliminationFormat;
  championId: string | null;
  matches: MatchView[];
}

export interface EnterResultView {
  match: MatchView;
  /** Tous les matchs réécrits par ce résultat, celui saisi compris (pour le front). */
  updated: MatchView[];
}

const stageNotFound = () => new NotFoundException("Étape introuvable.");
const matchNotFound = () => new NotFoundException("Match introuvable.");

const conflict = (message: string) => new ConflictException(message);

const badRequest = (errors: FieldError[]) =>
  new BadRequestException({ statusCode: 400, message: "Résultat refusé.", errors });

const FORMAT_LABEL: Record<StageSnapshot["format"], string> = {
  single_elimination: "élimination simple",
  double_elimination: "élimination double",
  round_robin: "poules",
  swiss: "ronde suisse",
  free_for_all: "FFA",
};

function assertEditable(stage: StageSnapshot): EliminationFormat {
  if (stage.tournament.readOnly || stage.tournament.source !== "internal") {
    throw conflict(
      "Ce tournoi est importé, en lecture seule : ses résultats viennent de la source.",
    );
  }
  return assertFormat(stage);
}

function toView(match: StoredMatch, resolved: ResolvedStage): MatchView {
  const engine = resolved.matches.get(matchKey(match));
  return {
    ...match,
    bracket: engine?.bracket ?? null,
    bracketRound: engine?.bracketRound ?? match.round,
    state: engine?.state ?? "pending",
    winnerId: engine?.winnerId ?? null,
  };
}

/** Erreurs du moteur ou incohérences de base pendant le calcul de l'arbre. */
function engineCall<T>(compute: () => T): T {
  try {
    return compute();
  } catch (error) {
    if (error instanceof BracketError) throw conflict(error.message);
    if (error instanceof BracketMismatchError) {
      throw new InternalServerErrorException(
        "L'arbre enregistré est incohérent ; contacte un administrateur technique.",
        { cause: error },
      );
    }
    throw error;
  }
}

const resolveSnapshot = (stage: StageSnapshot, format: EliminationFormat) =>
  engineCall(() => resolveStage(format, stage.matches, stage.results, stage.settings));

/**
 * Génération des matchs d'une étape et saisie des résultats par l'administrateur.
 * Toute écriture passe par une transaction qui verrouille l'étape : saisie, avancement de
 * l'arbre, `ResultEvent` et journal d'audit sont enregistrés ensemble ou pas du tout.
 */
@Injectable()
export class MatchesService {
  constructor(
    private readonly matches: MatchesRepository,
    private readonly audit: AuditService,
  ) {}

  async listStage(stageId: string): Promise<StageMatchesView> {
    const stage = await this.matches.findStage(stageId);
    if (!stage) throw stageNotFound();
    return this.stageView(stage);
  }

  async get(matchId: string): Promise<MatchView> {
    const stageId = await this.matches.stageIdOfMatch(matchId);
    const stage = stageId ? await this.matches.findStage(stageId) : null;
    const match = stage?.matches.find((m) => m.id === matchId);
    if (!stage || !match) throw matchNotFound();
    if (!isEliminationFormat(stage.format)) {
      return {
        ...match,
        bracket: null,
        bracketRound: match.round,
        state: "pending",
        winnerId: null,
      };
    }
    return toView(match, resolveSnapshot(stage, stage.format));
  }

  async generate(stageId: string): Promise<StageMatchesView> {
    try {
      return await this.matches.transaction(async (tx) => {
        if (!(await tx.lockStage(stageId))) throw stageNotFound();
        const stage = await tx.loadStage(stageId);
        if (!stage) throw stageNotFound();
        const format = assertEditable(stage);
        if (stage.matches.length > 0) {
          throw conflict("Les matchs de cette étape sont déjà générés.");
        }
        if (stage.order !== 1) {
          throw conflict(
            "Seuls les matchs de la première étape se génèrent depuis les inscrits ; les " +
              "suivantes attendent les qualifiés de l'étape précédente.",
          );
        }
        const teams = await tx.teams(stage.tournament.id);
        const rows = engineCall(() => generateMatches(format, teams, stage.settings));
        await tx.createMatches(stageId, rows);
        const created = await tx.loadStage(stageId);
        if (!created) throw stageNotFound();
        return this.stageView(created);
      });
    } catch (error) {
      if (error instanceof ConcurrentWriteError) {
        throw conflict("Les matchs de cette étape sont déjà générés.");
      }
      throw error;
    }
  }

  async enterResult(
    matchId: string,
    input: EnterResultInput,
    actor: AuthUser,
  ): Promise<EnterResultView> {
    // L'étape d'un match ne change jamais : on peut la lire avant de la verrouiller
    const stageId = await this.matches.stageIdOfMatch(matchId);
    if (!stageId) throw matchNotFound();

    try {
      return await this.matches.transaction(async (tx) => {
        // 1. Verrou puis lecture : plus personne ne modifie l'étape jusqu'à la fin
        if (!(await tx.lockStage(stageId))) throw matchNotFound();
        const stage = await tx.loadStage(stageId);
        const match = stage?.matches.find((m) => m.id === matchId);
        if (!stage || !match) throw matchNotFound();
        const format = assertEditable(stage);

        const before = resolveSnapshot(stage, format).matches.get(matchKey(match));
        if (match.status === "done" || match.status === "forfeit" || before?.state === "done") {
          throw conflict(
            before?.isBye
              ? "Ce match est un exempt : le participant présent avance sans jouer."
              : "Ce match a déjà un résultat. Le corriger relève du recalcul en cascade (issue #49).",
          );
        }
        if (match.status === "disputed") {
          throw conflict("Ce match est en litige : l'administrateur doit d'abord le trancher.");
        }
        if (!before || before.isBye || before.state === "bye" || before.state === "skipped") {
          throw conflict("Ce match ne se joue pas (exempt ou reset inutile).");
        }
        const [slotA, slotB] = before.slots;
        if (before.state !== "ready" || !slotA?.participantId || !slotB?.participantId) {
          throw conflict(
            "Ce match attend encore un participant : saisis d'abord les tours précédents.",
          );
        }
        const participants = [slotA.participantId, slotB.participantId] as const;

        // 2. Statistiques : chaque valeur doit exister pour ce jeu et ce match
        const definitions = await tx.statDefinitions(stage.tournament.gameId);
        const playerIds = await tx.playerIds([...participants]);
        const statErrors = input.games.flatMap((game, index) =>
          validateMatchGameStats(definitions, game.stats, playerIds).map((message) => ({
            field: `games.${index}.stats`,
            message,
          })),
        );
        if (statErrors.length > 0) throw badRequest(statErrors);

        // 3. Issue du BO
        const outcome = this.outcome(match.bestOf, input);
        const winnerSlot = outcome.winnerSlot!;
        const winnerId = participants[winnerSlot];
        const games: StoredGame[] = input.games.map((game, index) => ({
          number: index + 1,
          scores: [game.scores[0], game.scores[1]],
          winnerSlot: outcome.gameWinners[index]!,
          stats: game.stats,
        }));

        // 4. Manches
        await tx.createGames(match.id, games);

        // 5. Avancement de l'arbre : le moteur rejoue tous les résultats de l'étape
        const results = [...stage.results, { matchId: match.id, winnerId }];
        const after = engineCall(() =>
          resolveStage(format, stage.matches, results, stage.settings),
        );
        const updates = planUpdates(stage.matches, after, {
          matchId: match.id,
          gamesWon: outcome.gamesWon,
        });
        const now = new Date(); // horloge du serveur
        for (const update of updates) {
          const isEntered = update.match.id === match.id;
          const written = await tx.updateMatch(update.match.id, update.match.status, {
            status: update.status,
            slots: update.slots,
            ...(isEntered && !match.startedAt ? { startedAt: now } : {}),
          });
          if (!written) throw new ConcurrentWriteError();
        }

        // 6. Historique des résultats (ADR 0005)
        await tx.createResultEvent({
          matchId: match.id,
          actorId: actor.id,
          payload: { winnerId, gamesWon: outcome.gamesWon, games: toJson(games) },
        });

        // 7. Journal d'audit, dans la même transaction
        const enteredSlots = updates.find((u) => u.match.id === match.id)?.slots ?? match.slots;
        await this.audit.record(
          {
            actorId: actor.id,
            action: "score.entered",
            target: `match:${match.id}`,
            before: { status: match.status, slots: toJson(match.slots) },
            after: {
              status: "done",
              slots: toJson(enteredSlots),
              games: toJson(games),
              gamesWon: outcome.gamesWon,
              winnerId,
              advanced: updates
                .filter((u) => u.match.id !== match.id)
                .map((u) => ({
                  matchId: u.match.id,
                  round: u.match.round,
                  number: u.match.number,
                })),
            },
          },
          tx.db,
        );

        const saved = await tx.loadStage(stageId);
        if (!saved) throw matchNotFound();
        const resolved = resolveSnapshot(saved, format);
        const changed = new Set(updates.map((u) => u.match.id));
        const savedMatch = saved.matches.find((m) => m.id === match.id)!;
        return {
          match: toView(savedMatch, resolved),
          updated: saved.matches.filter((m) => changed.has(m.id)).map((m) => toView(m, resolved)),
        };
      });
    } catch (error) {
      if (error instanceof ConcurrentWriteError) {
        throw conflict("Ce match vient d'être modifié par ailleurs : recharge-le et réessaie.");
      }
      throw error;
    }
  }

  private outcome(bestOf: number, input: EnterResultInput) {
    let outcome;
    try {
      outcome = computeMatchOutcome(bestOf, input.games);
    } catch (error) {
      if (error instanceof MatchResultError) {
        const field = error.gameIndex === null ? "games" : `games.${error.gameIndex}`;
        throw badRequest([{ field, message: error.message }]);
      }
      throw error;
    }
    if (!outcome.complete) {
      const [a, b] = outcome.gamesWon;
      throw badRequest([
        {
          field: "games",
          message:
            `Match incomplet : ${a}-${b} en BO${bestOf}, il faut ${gamesToWin(bestOf)} ` +
            "manche(s) gagnée(s) pour terminer le match.",
        },
      ]);
    }
    return outcome;
  }

  private stageView(stage: StageSnapshot): StageMatchesView {
    const format = assertFormat(stage);
    if (stage.matches.length === 0) {
      return { stageId: stage.id, format, championId: null, matches: [] };
    }
    const resolved = resolveSnapshot(stage, format);
    return {
      stageId: stage.id,
      format,
      championId: resolved.championId,
      matches: stage.matches.map((m) => toView(m, resolved)),
    };
  }
}

function assertFormat(stage: StageSnapshot): EliminationFormat {
  if (!isEliminationFormat(stage.format)) {
    throw conflict(
      `Format « ${FORMAT_LABEL[stage.format]} » pas encore pris en charge : seules l'élimination ` +
        "simple et l'élimination double le sont.",
    );
  }
  return stage.format;
}

/** Objets du domaine → JSON pour Prisma (déjà sérialisables : pas de Date ni de classe). */
const toJson = <T>(value: T) => JSON.parse(JSON.stringify(value)) as never;
