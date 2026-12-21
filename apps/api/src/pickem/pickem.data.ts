import {
  buildPickemSpec,
  pickemAnswerPoints,
  resolvePickem,
  type PickemContext,
  type PickemMatchData,
  type PickemOption,
  type PickemSpec,
} from "@lislestart/engine";
import { Prisma } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { toStoredSlots } from "../matches/matches.repository";
import { PrismaNotificationOutbox } from "../notifications/notifications.repository";

/** Contenu de `PickemQuestion.config`. */
export interface PickemConfig {
  title: string;
  spec: PickemSpec;
  options: PickemOption[];
  /** Brouillon : invisible des participants jusqu'à la publication. */
  draft: boolean;
  /** Question annulée à la main : la résolution automatique n'y touche plus. */
  cancelledByAdmin: boolean;
  cancelReason: string | null;
}

/** Contenu de `PickemQuestion.answer`, une fois la question résolue. */
export interface PickemAnswerKey {
  correctOptionIds: string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Relit la configuration stockée ; null si elle est illisible (ligne ignorée plutôt que 500). */
export function readConfig(value: unknown): PickemConfig | null {
  if (!isRecord(value) || !isRecord(value.spec) || !Array.isArray(value.options)) return null;
  return value as unknown as PickemConfig;
}

export function readAnswerKey(value: unknown): string[] | null {
  if (!isRecord(value) || !Array.isArray(value.correctOptionIds)) return null;
  return value.correctOptionIds.filter((id): id is string => typeof id === "string");
}

/** Option choisie dans `PickemAnswer.value`. */
export function readChoice(value: unknown): string | null {
  return isRecord(value) && typeof value.optionId === "string" ? value.optionId : null;
}

/** Les matchs, équipes et joueurs d'un tournoi, sous la forme que lit le moteur. */
export async function loadPickemContext(
  db: Prisma.TransactionClient,
  tournamentId: string,
  statKey: string | null = null,
): Promise<PickemContext & { gameId: string }> {
  const tournament = await db.tournament.findUniqueOrThrow({
    where: { id: tournamentId },
    select: {
      gameId: true,
      game: { select: { statistics: true } },
      stages: {
        orderBy: { order: "asc" },
        select: {
          id: true,
          order: true,
          format: true,
          matches: {
            select: {
              round: true,
              number: true,
              bestOf: true,
              status: true,
              slots: true,
              games: { orderBy: { number: "asc" }, select: { result: true, stats: true } },
            },
          },
        },
      },
      teams: {
        where: { sourceRemovedAt: null },
        select: {
          id: true,
          name: true,
          members: { select: { user: { select: { id: true, displayName: true } } } },
        },
      },
    },
  });

  const matches: PickemMatchData[] = tournament.stages.flatMap((stage) =>
    stage.matches.map((m): PickemMatchData => {
      const slots = toStoredSlots(m.slots);
      const finished = m.status === "DONE" || m.status === "FORFEIT";
      const top = Math.max(-1, ...slots.map((s) => s.score ?? -1));
      const leaders = slots.filter((s) => s.score !== null && s.score === top);
      const winnerId =
        finished && leaders.length === 1 ? (leaders[0]?.participantId ?? null) : null;
      return {
        stageId: stage.id,
        round: m.round,
        number: m.number,
        bestOf: m.bestOf,
        finished,
        isBye: slots.some((s) => s.isBye),
        slots: slots.map((s) => ({ participantId: s.participantId, seed: s.seed, score: s.score })),
        winnerId,
        games: m.games.map((g) => {
          const result = isRecord(g.result) ? g.result : {};
          const winnerSlot = result.winnerSlot;
          return {
            winnerId:
              winnerSlot === 0 || winnerSlot === 1
                ? (slots[winnerSlot]?.participantId ?? null)
                : null,
            stats: isRecord(g.stats) ? (g.stats as Record<string, string | number>) : {},
          };
        }),
      };
    }),
  );

  const players = new Map<string, string>();
  for (const team of tournament.teams) {
    for (const member of team.members) players.set(member.user.id, member.user.displayName);
  }
  const definition = tournament.game.statistics.find((s) => s.key === statKey);

  return {
    gameId: tournament.gameId,
    stages: tournament.stages.map((s) => ({
      id: s.id,
      order: s.order,
      format: s.format.toLowerCase(),
    })),
    matches,
    teams: tournament.teams.map((t) => ({ id: t.id, name: t.name })),
    players: [...players].map(([id, name]) => ({ id, name })),
    stat: definition
      ? { key: definition.key, kind: definition.kind, choices: definition.choices }
      : null,
  };
}

/** Valide une question pour le constructeur : options et tranches, ou PickemError. */
export const buildQuestion = buildPickemSpec;

/** Notifie des participants dans la transaction (outbox) ; la livraison suit après le COMMIT. */
export async function notifyPickem(
  db: Prisma.TransactionClient,
  rows: { userId: string; payload: Prisma.InputJsonValue }[],
  type: "PICKEM_CANCELLED" | "PICKEM_RESOLVED",
  questionId: string,
  now: Date,
): Promise<void> {
  // Même clé par question : un recalcul qui rend la même décision ne renotifie personne
  await new PrismaNotificationOutbox(db).insert(
    rows.map((r) => ({
      userId: r.userId,
      type,
      payload: r.payload,
      dedupeKey: `pickem:${questionId}:${type}`,
      createdAt: now,
    })),
  );
}

/**
 * Recalcul en cascade des Pick'em d'un tournoi (ADR 0005) : à chaque résultat, correction ou
 * litige, dans la transaction du recalcul. Résout les questions dont la portée est jouée,
 * annule celles dont une donnée manque, et remet en attente celles qu'une correction a rouvertes.
 * Idempotent : rien n'est écrit si l'état est déjà à jour.
 */
export async function resolveTournamentPickem(
  db: Prisma.TransactionClient,
  audit: AuditService,
  tournamentId: string,
  now: Date,
): Promise<void> {
  const questions = await db.pickemQuestion.findMany({
    where: { tournamentId },
    include: { answers: { select: { id: true, userId: true, value: true, points: true } } },
  });
  if (questions.length === 0) return;
  const ctx = await loadPickemContext(db, tournamentId);

  for (const question of questions) {
    const config = readConfig(question.config);
    if (!config || config.draft || config.cancelledByAdmin) continue;
    const outcome = resolvePickem(config.spec, ctx);

    if (outcome.status === "pending") {
      // Une correction a rouvert la portée : la question redevient ouverte, points effacés
      if (question.status === "RESOLVED" || question.status === "CANCELLED") {
        await db.pickemQuestion.update({
          where: { id: question.id },
          data: {
            status: question.closesAt <= now ? "LOCKED" : "OPEN",
            answer: Prisma.DbNull,
            config: { ...config, cancelReason: null } as unknown as Prisma.InputJsonValue,
          },
        });
        await db.pickemAnswer.updateMany({
          where: { questionId: question.id },
          data: { points: null },
        });
      }
      continue;
    }

    if (outcome.status === "cancelled") {
      if (question.status === "CANCELLED" && config.cancelReason === outcome.reason) continue;
      await db.pickemQuestion.update({
        where: { id: question.id },
        data: {
          status: "CANCELLED",
          answer: Prisma.DbNull,
          config: { ...config, cancelReason: outcome.reason } as unknown as Prisma.InputJsonValue,
        },
      });
      await db.pickemAnswer.updateMany({
        where: { questionId: question.id },
        data: { points: null },
      });
      await notifyPickem(
        db,
        question.answers.map((a) => ({
          userId: a.userId,
          payload: {
            questionId: question.id,
            tournamentId,
            title: config.title,
            reason: outcome.reason,
          },
        })),
        "PICKEM_CANCELLED",
        question.id,
        now,
      );
      await audit.record(
        {
          actorId: null,
          action: "pickem.cancelled",
          target: `pickem:${question.id}`,
          before: { status: question.status },
          after: { status: "CANCELLED", reason: outcome.reason, answers: question.answers.length },
        },
        db,
      );
      continue;
    }

    const known = readAnswerKey(question.answer);
    const same =
      question.status === "RESOLVED" &&
      known !== null &&
      known.length === outcome.correctOptionIds.length &&
      outcome.correctOptionIds.every((id) => known.includes(id));
    if (same) continue;

    // Les réponses se ferment au plus tard quand la portée est jouée
    await db.pickemQuestion.update({
      where: { id: question.id },
      data: {
        status: "RESOLVED",
        answer: { correctOptionIds: outcome.correctOptionIds } satisfies PickemAnswerKey,
        closesAt: question.closesAt > now ? now : question.closesAt,
        config: { ...config, cancelReason: null } as unknown as Prisma.InputJsonValue,
      },
    });
    const byPoints = new Map<number, string[]>();
    const winners: { userId: string; payload: Prisma.InputJsonValue }[] = [];
    for (const answer of question.answers) {
      const points = pickemAnswerPoints(
        readChoice(answer.value),
        outcome.correctOptionIds,
        question.points,
      );
      byPoints.set(points, [...(byPoints.get(points) ?? []), answer.id]);
      if (points > 0) {
        winners.push({
          userId: answer.userId,
          payload: { questionId: question.id, tournamentId, title: config.title, points },
        });
      }
    }
    await notifyPickem(db, winners, "PICKEM_RESOLVED", question.id, now);
    for (const [points, ids] of byPoints) {
      await db.pickemAnswer.updateMany({ where: { id: { in: ids } }, data: { points } });
    }
    await audit.record(
      {
        actorId: null,
        action: "pickem.resolved",
        target: `pickem:${question.id}`,
        before: { status: question.status },
        after: {
          status: "RESOLVED",
          correctOptionIds: outcome.correctOptionIds,
          answers: question.answers.length,
        },
      },
      db,
    );
  }
}
