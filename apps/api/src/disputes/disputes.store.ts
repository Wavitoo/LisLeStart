/**
 * Données des déclarations de résultat et des litiges (#44), toujours lues et écrites dans la
 * transaction d'un match (`MatchesTransaction`) : même verrou d'étape, même tout ou rien que la
 * saisie (#35), les forfaits (#45) et le recalcul (#49).
 */
import { Injectable } from "@nestjs/common";
import type { DeclarationDifference } from "@lislestart/engine";
import { Prisma } from "@prisma/client";
import { PrismaMatchesTransaction, type MatchesTransaction } from "../matches/matches.repository";

export const DECLARATION_STATUSES = [
  "active",
  "confirmed",
  "withdrawn",
  "superseded",
  "archived",
] as const;
export type DeclarationStatusName = (typeof DECLARATION_STATUSES)[number];

export const DISPUTE_STATUSES = ["open", "resolved", "superseded"] as const;
export type DisputeStatusName = (typeof DISPUTE_STATUSES)[number];

export const DISPUTE_DECISIONS = ["ACCEPT_DECLARATION", "SET_RESULT", "FORFEIT", "REPLAY"] as const;
export type DisputeDecisionName = (typeof DISPUTE_DECISIONS)[number];

export type DisputeTriggerName = "conflict" | "contest";

/** Une manche déclarée, dans l'ordre des emplacements du match (forme de la saisie de #35). */
export interface DeclaredGame {
  scores: [number, number];
  stats: Record<string, string | number>;
}

/** Contenu d'une déclaration : seulement des nombres et des valeurs de statistiques. */
export interface DeclarationPayload {
  kind: "duel";
  games: DeclaredGame[];
}

export interface StoredDeclaration {
  id: string;
  matchId: string;
  teamId: string;
  declaredById: string | null;
  payload: DeclarationPayload;
  status: DeclarationStatusName;
  disputeId: string | null;
  createdAt: Date;
  closedAt: Date | null;
}

export interface NewDeclaration {
  matchId: string;
  teamId: string;
  declaredById: string;
  payload: DeclarationPayload;
  createdAt: Date;
}

export interface StoredDispute {
  id: string;
  matchId: string;
  trigger: DisputeTriggerName;
  openedById: string | null;
  openedAt: Date;
  status: DisputeStatusName;
  differences: DeclarationDifference[];
  decision: DisputeDecisionName | null;
  decidedTeamId: string | null;
  resolvedById: string | null;
  resolvedAt: Date | null;
  resolutionNote: string | null;
  resultEventId: string | null;
}

export interface NewDispute {
  matchId: string;
  trigger: DisputeTriggerName;
  openedById: string;
  openedAt: Date;
  differences: DeclarationDifference[];
}

/** Clôture d'un litige : RESOLVED (décision) ou SUPERSEDED (saisie directe par l'admin). */
export interface DisputeClosing {
  status: "resolved" | "superseded";
  decision?: DisputeDecisionName;
  decidedTeamId?: string | null;
  resolvedById: string | null;
  resolvedAt: Date;
  resolutionNote?: string;
}

export interface StoredStatement {
  id: string;
  disputeId: string;
  teamId: string;
  authorId: string | null;
  text: string;
  createdAt: Date;
}

export interface StoredEvidence {
  id: string;
  disputeId: string;
  teamId: string;
  uploadedById: string | null;
  kind: "file" | "link";
  storageKey: string | null;
  mime: string | null;
  size: number | null;
  sha256: string | null;
  width: number | null;
  height: number | null;
  url: string | null;
  createdAt: Date;
  expiresAt: Date | null;
}

export type NewEvidence =
  | {
      kind: "file";
      disputeId: string;
      teamId: string;
      uploadedById: string;
      storageKey: string;
      mime: string;
      size: number;
      sha256: string;
      width: number;
      height: number;
      createdAt: Date;
    }
  | {
      kind: "link";
      disputeId: string;
      teamId: string;
      uploadedById: string;
      url: string;
      createdAt: Date;
    };

/** Litige avec le tournoi et la phase de son match (file de l'administrateur). */
export interface DisputeWithPlace extends StoredDispute {
  stageId: string;
  tournamentId: string;
}

/** Opérations sur les déclarations et litiges dans la transaction d'un match. */
export interface DisputesScope {
  /** Équipe de l'utilisateur parmi celles données (titulaire ou remplaçant) ; null sinon. */
  teamOfUser(userId: string, teamIds: readonly string[]): Promise<string | null>;
  /** Capitaine de chaque équipe (null : équipe importée sans capitaine). */
  captains(teamIds: readonly string[]): Promise<Map<string, string | null>>;
  /** Déclarations d'un match, les plus anciennes d'abord ; filtrées par statut si demandé. */
  declarations(
    matchId: string,
    statuses?: readonly DeclarationStatusName[],
  ): Promise<StoredDeclaration[]>;
  /** @throws Prisma P2002 si le camp a déjà une déclaration ACTIVE (index unique partiel). */
  createDeclaration(input: NewDeclaration): Promise<StoredDeclaration>;
  /** Ferme des déclarations ACTIVES (les autres ne changent pas) ; renvoie le nombre fermé. */
  closeDeclarations(
    ids: readonly string[],
    status: Exclude<DeclarationStatusName, "active">,
    at: Date,
  ): Promise<number>;
  linkDeclarations(ids: readonly string[], disputeId: string): Promise<void>;
  openDispute(matchId: string): Promise<StoredDispute | null>;
  dispute(id: string): Promise<StoredDispute | null>;
  /** @throws Prisma P2002 si le match a déjà un litige OPEN (index unique partiel). */
  createDispute(input: NewDispute): Promise<StoredDispute>;
  /** Clôt un litige s'il est toujours OPEN ; false sinon. */
  closeDispute(id: string, closing: DisputeClosing): Promise<boolean>;
  setDisputeResultEvent(id: string, resultEventId: string): Promise<void>;
  statements(disputeId: string): Promise<StoredStatement[]>;
  /** @throws Prisma P2002 si le camp a déjà sa déclaration écrite. */
  createStatement(input: Omit<StoredStatement, "id">): Promise<StoredStatement>;
  evidence(disputeId: string): Promise<StoredEvidence[]>;
  createEvidence(input: NewEvidence): Promise<StoredEvidence>;
  /** Supprime la ligne ; false si elle n'existait plus. */
  deleteEvidence(id: string): Promise<boolean>;
  /** Date de suppression des preuves d'un litige clos. */
  setEvidenceExpiry(disputeId: string, expiresAt: Date): Promise<void>;
  /** Litiges des matchs d'un tournoi, du plus ancien au plus récent. */
  disputesOfTournament(
    tournamentId: string,
    status: DisputeStatusName | null,
  ): Promise<DisputeWithPlace[]>;
  /** Déclarations ACTIVES des matchs d'un tournoi, avec la phase du match. */
  activeDeclarationsOfTournament(
    tournamentId: string,
  ): Promise<(StoredDeclaration & { stageId: string })[]>;
  /** Preuves dont la date de suppression est passée, au plus `limit`. */
  expiredEvidence(now: Date, limit: number): Promise<StoredEvidence[]>;
  /** Parmi ces clés de stockage, celles qui ont encore une ligne. */
  existingStorageKeys(keys: readonly string[]): Promise<Set<string>>;
}

/** Accès aux déclarations et litiges ; remplacé par un faux en mémoire dans les tests. */
export abstract class DisputesStore {
  /**
   * Opérations dans cette transaction. null : transaction d'un autre dépôt (faux en mémoire des
   * tests d'avant #44), qui n'a donc aucune déclaration ni aucun litige.
   */
  abstract scope(tx: MatchesTransaction): DisputesScope | null;
}

const upper = <T extends string>(value: T) => value.toUpperCase() as Uppercase<T>;
const lower = <T extends string>(value: T) => value.toLowerCase() as Lowercase<T>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Payload JSON relu sans lui faire confiance : seules les manches bien formées sont gardées. */
export function toDeclarationPayload(value: unknown): DeclarationPayload {
  const games = isRecord(value) && Array.isArray(value.games) ? value.games : [];
  return {
    kind: "duel",
    games: games.flatMap((g: unknown) => {
      if (!isRecord(g) || !Array.isArray(g.scores) || g.scores.length !== 2) return [];
      const [a, b] = g.scores as unknown[];
      if (typeof a !== "number" || typeof b !== "number") return [];
      const stats = isRecord(g.stats)
        ? Object.fromEntries(
            Object.entries(g.stats).filter(
              (e): e is [string, string | number] =>
                typeof e[1] === "string" || typeof e[1] === "number",
            ),
          )
        : {};
      return [{ scores: [a, b] as [number, number], stats }];
    }),
  };
}

export function toDifferences(value: unknown): DeclarationDifference[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((d: unknown) =>
    isRecord(d) && typeof d.field === "string" && isRecord(d.values)
      ? [{ field: d.field, values: d.values as DeclarationDifference["values"] }]
      : [],
  );
}

type DeclarationRow = Prisma.ResultDeclarationGetPayload<object>;
type DisputeRow = Prisma.DisputeGetPayload<object>;
type EvidenceRow = Prisma.DisputeEvidenceGetPayload<object>;

const toDeclaration = (row: DeclarationRow): StoredDeclaration => ({
  id: row.id,
  matchId: row.matchId,
  teamId: row.teamId,
  declaredById: row.declaredById,
  payload: toDeclarationPayload(row.payload),
  status: lower(row.status),
  disputeId: row.disputeId,
  createdAt: row.createdAt,
  closedAt: row.closedAt,
});

const toDispute = (row: DisputeRow): StoredDispute => ({
  id: row.id,
  matchId: row.matchId,
  trigger: lower(row.trigger),
  openedById: row.openedById,
  openedAt: row.openedAt,
  status: lower(row.status),
  differences: toDifferences(row.differences),
  decision: row.decision,
  decidedTeamId: row.decidedTeamId,
  resolvedById: row.resolvedById,
  resolvedAt: row.resolvedAt,
  resolutionNote: row.resolutionNote,
  resultEventId: row.resultEventId,
});

const toEvidence = (row: EvidenceRow): StoredEvidence => ({ ...row, kind: lower(row.kind) });

const json = (value: unknown) => value as Prisma.InputJsonValue;

/** Opérations Prisma, sur le client de la transaction du match. */
export class PrismaDisputesScope implements DisputesScope {
  constructor(private readonly db: Prisma.TransactionClient) {}

  async teamOfUser(userId: string, teamIds: readonly string[]): Promise<string | null> {
    if (teamIds.length === 0) return null;
    const row = await this.db.teamMember.findFirst({
      where: { userId, teamId: { in: [...teamIds] } },
      select: { teamId: true },
    });
    return row?.teamId ?? null;
  }

  async captains(teamIds: readonly string[]): Promise<Map<string, string | null>> {
    const rows = await this.db.team.findMany({
      where: { id: { in: [...teamIds] } },
      select: { id: true, captainId: true },
    });
    return new Map(rows.map((r) => [r.id, r.captainId]));
  }

  async declarations(
    matchId: string,
    statuses?: readonly DeclarationStatusName[],
  ): Promise<StoredDeclaration[]> {
    const rows = await this.db.resultDeclaration.findMany({
      where: { matchId, ...(statuses ? { status: { in: statuses.map(upper) } } : {}) },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return rows.map(toDeclaration);
  }

  async createDeclaration(input: NewDeclaration): Promise<StoredDeclaration> {
    const row = await this.db.resultDeclaration.create({
      data: { ...input, payload: json(input.payload) },
    });
    return toDeclaration(row);
  }

  async closeDeclarations(
    ids: readonly string[],
    status: Exclude<DeclarationStatusName, "active">,
    at: Date,
  ): Promise<number> {
    if (ids.length === 0) return 0;
    const { count } = await this.db.resultDeclaration.updateMany({
      where: { id: { in: [...ids] }, status: "ACTIVE" },
      data: { status: upper(status), closedAt: at },
    });
    return count;
  }

  async linkDeclarations(ids: readonly string[], disputeId: string): Promise<void> {
    if (ids.length === 0) return;
    await this.db.resultDeclaration.updateMany({
      where: { id: { in: [...ids] } },
      data: { disputeId },
    });
  }

  async openDispute(matchId: string): Promise<StoredDispute | null> {
    const row = await this.db.dispute.findFirst({ where: { matchId, status: "OPEN" } });
    return row ? toDispute(row) : null;
  }

  async dispute(id: string): Promise<StoredDispute | null> {
    const row = await this.db.dispute.findUnique({ where: { id } });
    return row ? toDispute(row) : null;
  }

  async createDispute(input: NewDispute): Promise<StoredDispute> {
    const row = await this.db.dispute.create({
      data: {
        matchId: input.matchId,
        trigger: upper(input.trigger),
        openedById: input.openedById,
        openedAt: input.openedAt,
        differences: json(input.differences),
      },
    });
    return toDispute(row);
  }

  async closeDispute(id: string, closing: DisputeClosing): Promise<boolean> {
    const { count } = await this.db.dispute.updateMany({
      where: { id, status: "OPEN" },
      data: {
        status: upper(closing.status),
        decision: closing.decision ?? null,
        decidedTeamId: closing.decidedTeamId ?? null,
        resolvedById: closing.resolvedById,
        resolvedAt: closing.resolvedAt,
        resolutionNote: closing.resolutionNote ?? null,
      },
    });
    return count === 1;
  }

  async setDisputeResultEvent(id: string, resultEventId: string): Promise<void> {
    await this.db.dispute.update({ where: { id }, data: { resultEventId } });
  }

  statements(disputeId: string): Promise<StoredStatement[]> {
    return this.db.disputeStatement.findMany({
      where: { disputeId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  }

  createStatement(input: Omit<StoredStatement, "id">): Promise<StoredStatement> {
    return this.db.disputeStatement.create({ data: input });
  }

  async evidence(disputeId: string): Promise<StoredEvidence[]> {
    const rows = await this.db.disputeEvidence.findMany({
      where: { disputeId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return rows.map(toEvidence);
  }

  async createEvidence(input: NewEvidence): Promise<StoredEvidence> {
    const row = await this.db.disputeEvidence.create({
      data: { ...input, kind: upper(input.kind) },
    });
    return toEvidence(row);
  }

  async deleteEvidence(id: string): Promise<boolean> {
    const { count } = await this.db.disputeEvidence.deleteMany({ where: { id } });
    return count === 1;
  }

  async setEvidenceExpiry(disputeId: string, expiresAt: Date): Promise<void> {
    await this.db.disputeEvidence.updateMany({ where: { disputeId }, data: { expiresAt } });
  }

  async disputesOfTournament(
    tournamentId: string,
    status: DisputeStatusName | null,
  ): Promise<DisputeWithPlace[]> {
    const rows = await this.db.dispute.findMany({
      where: {
        match: { stage: { tournamentId } },
        ...(status ? { status: upper(status) } : {}),
      },
      include: { match: { select: { stageId: true } } },
      orderBy: [{ openedAt: "asc" }, { id: "asc" }],
    });
    return rows.map(({ match, ...row }) => ({
      ...toDispute(row),
      stageId: match.stageId,
      tournamentId,
    }));
  }

  async activeDeclarationsOfTournament(
    tournamentId: string,
  ): Promise<(StoredDeclaration & { stageId: string })[]> {
    const rows = await this.db.resultDeclaration.findMany({
      where: { status: "ACTIVE", match: { stage: { tournamentId } } },
      include: { match: { select: { stageId: true } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return rows.map(({ match, ...row }) => ({ ...toDeclaration(row), stageId: match.stageId }));
  }

  async expiredEvidence(now: Date, limit: number): Promise<StoredEvidence[]> {
    const rows = await this.db.disputeEvidence.findMany({
      where: { expiresAt: { lte: now } },
      orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
      take: limit,
    });
    return rows.map(toEvidence);
  }

  async existingStorageKeys(keys: readonly string[]): Promise<Set<string>> {
    if (keys.length === 0) return new Set();
    const rows = await this.db.disputeEvidence.findMany({
      where: { storageKey: { in: [...keys] } },
      select: { storageKey: true },
    });
    return new Set(rows.flatMap((r) => (r.storageKey ? [r.storageKey] : [])));
  }
}

@Injectable()
export class PrismaDisputesStore extends DisputesStore {
  scope(tx: MatchesTransaction): DisputesScope | null {
    return tx instanceof PrismaMatchesTransaction ? new PrismaDisputesScope(tx.db) : null;
  }
}

/** Violation d'un index unique (déclaration ACTIVE ou litige OPEN en double, écriture concurrente). */
export const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
