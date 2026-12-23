import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { answerDistribution, buildPickemSpec, PickemError } from "@lislestart/engine";
import type {
  AdminPickemQuestion,
  AdminPickemResponse,
  AdminWriteResponse,
  AuthUser,
  PickemFeedResponse,
  PickemQuestionView,
  PickemStatus,
  PickemTemplate,
  Source,
  StatDefinition,
} from "@lislestart/shared";
import { Prisma, type PickemQuestion } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { Clock } from "../common/clock";
import { PrismaService } from "../prisma/prisma.service";
import {
  loadPickemContext,
  readAnswerKey,
  readChoice,
  readConfig,
  type PickemConfig,
} from "./pickem.data";
import { notifyPickem } from "./pickem.data";
import type { CancelPickemInput, CreatePickemInput } from "./pickem.schemas";

const FEED_LIMIT = 100;

const notFound = () => new NotFoundException("Question introuvable.");

/** Statut vu par l'utilisateur : une question ouverte dont la clôture est passée est verrouillée. */
function effectiveStatus(
  question: Pick<PickemQuestion, "status" | "closesAt">,
  now: Date,
): PickemStatus {
  const status = question.status.toLowerCase() as PickemStatus;
  return status === "open" && question.closesAt <= now ? "locked" : status;
}

@Injectable()
export class PickemService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() private readonly clock?: Clock,
  ) {}

  private now(): Date {
    return this.clock?.now() ?? new Date();
  }

  /** Questions publiées des tournois publics ; mes réponses seulement si je suis connecté. */
  async feed(user: AuthUser | undefined): Promise<PickemFeedResponse> {
    const now = this.now();
    const rows = await this.prisma.pickemQuestion.findMany({
      where: { tournament: { isPublic: true } },
      include: {
        tournament: { select: { name: true } },
        answers: { select: { userId: true, value: true } },
      },
      orderBy: [{ closesAt: "asc" }, { id: "asc" }],
      take: FEED_LIMIT,
    });
    const questions: PickemQuestionView[] = rows.flatMap((row) => {
      const config = readConfig(row.config);
      if (!config || config.draft) return [];
      const status = effectiveStatus(row, now);
      const choices = row.answers.map((a) => readChoice(a.value)).filter((c): c is string => !!c);
      const correct = readAnswerKey(row.answer);
      return [
        {
          id: row.id,
          tournamentId: row.tournamentId,
          tournamentName: row.tournament.name,
          template: row.template.toLowerCase() as PickemTemplate,
          title: config.title,
          status,
          closesAt: row.closesAt.toISOString(),
          points: row.points,
          options: config.options,
          myAnswer: user ? readChoice(row.answers.find((a) => a.userId === user.id)?.value) : null,
          // Plusieurs bonnes réponses possibles (ex æquo) : la première sert d'affichage
          correctOptionId: status === "resolved" ? (correct?.[0] ?? null) : null,
          cancelReason: status === "cancelled" ? config.cancelReason : null,
          // Visible seulement après la clôture, pour ne pas influencer les réponses
          distribution:
            status === "open"
              ? null
              : answerDistribution(
                  config.options.map((o) => o.id),
                  choices,
                ),
          answerCount: choices.length,
        },
      ];
    });
    return { serverTime: now.toISOString(), questions };
  }

  /** Enregistre ou remplace ma réponse ; refusé après la clôture, sur l'horloge du serveur. */
  async answer(
    user: AuthUser,
    questionId: string,
    optionId: string,
  ): Promise<{ optionId: string }> {
    const question = await this.prisma.pickemQuestion.findUnique({
      where: { id: questionId },
      include: { tournament: { select: { isPublic: true } } },
    });
    const config = question ? readConfig(question.config) : null;
    if (!question || !config || config.draft || !question.tournament.isPublic) throw notFound();
    if (effectiveStatus(question, this.now()) !== "open") {
      throw new ConflictException("Pick'em fermé : les réponses sont closes.");
    }
    if (!config.options.some((o) => o.id === optionId)) {
      throw new BadRequestException("Cette réponse ne fait pas partie des choix de la question.");
    }
    await this.prisma.pickemAnswer.upsert({
      where: { questionId_userId: { questionId, userId: user.id } },
      create: { questionId, userId: user.id, value: { optionId } },
      update: { value: { optionId } },
    });
    return { optionId };
  }

  /** Vue d'administration : questions, statistiques relevées et pronostiqueurs. */
  async overview(tournamentId: string): Promise<AdminPickemResponse> {
    const tournament = await this.prisma.tournament.findUnique({
      where: { id: tournamentId },
      select: {
        source: true,
        game: { select: { statistics: true } },
        stages: { orderBy: { order: "asc" }, select: { id: true, order: true } },
        questions: {
          include: { answers: { select: { value: true } } },
          orderBy: { closesAt: "asc" },
        },
      },
    });
    if (!tournament) throw new NotFoundException("Tournoi introuvable.");
    const now = this.now();
    const predictors = await this.prisma.prediction.groupBy({
      by: ["userId"],
      where: { match: { stage: { tournamentId } } },
    });
    // Un tournoi importé n'a pas de statistiques par manche : aucune question n'en dépend
    const statistics: StatDefinition[] =
      tournament.source === "STARTGG"
        ? []
        : tournament.game.statistics.map((s) => ({
            id: s.id,
            key: s.key,
            label: s.label,
            kind: s.kind,
            choices: s.choices,
          }));
    return {
      source: tournament.source.toLowerCase() as Source,
      predictorCount: predictors.length,
      statistics,
      stages: tournament.stages.map((s) => ({ id: s.id, name: `Phase ${s.order}` })),
      questions: tournament.questions.flatMap((q): AdminPickemQuestion[] => {
        const config = readConfig(q.config);
        if (!config) return [];
        const correct = readAnswerKey(q.answer);
        const choices = q.answers.map((a) => readChoice(a.value));
        const status = config.draft ? "draft" : effectiveStatus(q, now);
        return [
          {
            id: q.id,
            title: config.title,
            template: q.template.toLowerCase() as PickemTemplate,
            status,
            points: q.points,
            closesAt: q.closesAt.toISOString(),
            answerCount: choices.length,
            correctPercent:
              q.status === "RESOLVED" && correct && choices.length > 0
                ? Math.round(
                    (choices.filter((c) => c !== null && correct.includes(c)).length * 100) /
                      choices.length,
                  )
                : null,
            cancelReason: q.status === "CANCELLED" ? config.cancelReason : null,
          },
        ];
      }),
    };
  }

  /** Crée une question, refusée si le tournoi n'a pas les données pour la résoudre. */
  async create(
    tournamentId: string,
    input: CreatePickemInput,
    actor: AuthUser,
  ): Promise<AdminWriteResponse> {
    const tournament = await this.prisma.tournament.findUnique({
      where: { id: tournamentId },
      select: { id: true, source: true, startsAt: true },
    });
    if (!tournament) throw new NotFoundException("Tournoi introuvable.");
    const ctx = await loadPickemContext(this.prisma, tournamentId, input.subject);
    if (tournament.source === "STARTGG") ctx.stat = null;
    if (input.stageId && !ctx.stages.some((s) => s.id === input.stageId)) {
      throw new BadRequestException({
        statusCode: 400,
        message: "Cette phase n'appartient pas au tournoi.",
        errors: [{ field: "stageId", message: "Choisis une phase de ce tournoi." }],
      });
    }
    let built;
    try {
      built = buildPickemSpec(
        { template: input.template, subject: input.subject, stageId: input.stageId },
        ctx,
      );
    } catch (error) {
      if (error instanceof PickemError) {
        throw new BadRequestException({
          statusCode: 400,
          message: error.message,
          errors: [{ field: "subject", message: error.message }],
        });
      }
      throw error;
    }
    // Clôture par défaut : au début de la portée (premier match planifié, sinon le tournoi)
    const scope = ctx.stages
      .filter((s) => !input.stageId || s.id === input.stageId)
      .map((s) => s.id);
    const firstMatch = await this.prisma.match.findFirst({
      where: { stageId: { in: scope }, scheduledAt: { not: null } },
      orderBy: { scheduledAt: "asc" },
      select: { scheduledAt: true },
    });
    const closesAt = input.closesAt
      ? new Date(input.closesAt)
      : (firstMatch?.scheduledAt ?? tournament.startsAt);
    const config: PickemConfig = {
      title: input.title,
      spec: built.spec,
      options: built.options,
      draft: !input.publish,
      cancelledByAdmin: false,
      cancelReason: null,
    };
    await this.prisma.$transaction(async (tx) => {
      const created = await tx.pickemQuestion.create({
        data: {
          tournamentId,
          template: input.template.toUpperCase() as never,
          config: config as unknown as Prisma.InputJsonValue,
          points: input.points,
          closesAt,
        },
      });
      await this.audit.record(
        {
          actorId: actor.id,
          action: "pickem.created",
          target: `pickem:${created.id}`,
          before: undefined,
          after: {
            tournamentId,
            template: input.template,
            subject: input.subject,
            stageId: input.stageId,
            points: input.points,
            closesAt: closesAt.toISOString(),
            published: input.publish,
          },
        },
        tx,
      );
    });
    return {
      message: input.publish
        ? "Question publiée, inscrite au journal d'audit."
        : "Question enregistrée en brouillon.",
    };
  }

  async publish(questionId: string, actor: AuthUser): Promise<AdminWriteResponse> {
    const question = await this.prisma.pickemQuestion.findUnique({ where: { id: questionId } });
    const config = question ? readConfig(question.config) : null;
    if (!question || !config) throw notFound();
    if (!config.draft) throw new ConflictException("Cette question est déjà publiée.");
    await this.prisma.$transaction(async (tx) => {
      await tx.pickemQuestion.update({
        where: { id: questionId },
        data: { config: { ...config, draft: false } as unknown as Prisma.InputJsonValue },
      });
      await this.audit.record(
        {
          actorId: actor.id,
          action: "pickem.created",
          target: `pickem:${questionId}`,
          before: { draft: true },
          after: { published: true },
        },
        tx,
      );
    });
    return { message: "Question publiée, inscrite au journal d'audit." };
  }

  /** Annulation par un administrateur : points effacés, motif montré aux participants. */
  async cancel(
    questionId: string,
    input: CancelPickemInput,
    actor: AuthUser,
  ): Promise<AdminWriteResponse> {
    const question = await this.prisma.pickemQuestion.findUnique({
      where: { id: questionId },
      include: { _count: { select: { answers: true } }, answers: { select: { userId: true } } },
    });
    const config = question ? readConfig(question.config) : null;
    if (!question || !config) throw notFound();
    if (question.status === "CANCELLED") throw new ConflictException("Question déjà annulée.");
    await this.prisma.$transaction(async (tx) => {
      await tx.pickemQuestion.update({
        where: { id: questionId },
        data: {
          status: "CANCELLED",
          answer: Prisma.DbNull,
          config: {
            ...config,
            cancelledByAdmin: true,
            cancelReason: input.reason,
          } as unknown as Prisma.InputJsonValue,
        },
      });
      await tx.pickemAnswer.updateMany({ where: { questionId }, data: { points: null } });
      await notifyPickem(
        tx,
        question.answers.map((a) => ({
          userId: a.userId,
          payload: {
            questionId,
            tournamentId: question.tournamentId,
            title: config.title,
            reason: input.reason,
          },
        })),
        "PICKEM_CANCELLED",
        questionId,
        this.now(),
      );
      await this.audit.record(
        {
          actorId: actor.id,
          action: "pickem.cancelled",
          target: `pickem:${questionId}`,
          before: { status: question.status },
          after: { status: "CANCELLED", reason: input.reason, answers: question._count.answers },
        },
        tx,
      );
    });
    return {
      message: `« ${config.title} » annulée : les ${question._count.answers} participants sont prévenus.`,
    };
  }
}
