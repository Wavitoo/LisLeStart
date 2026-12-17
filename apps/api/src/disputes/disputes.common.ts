/**
 * Briques communes aux déclarations, litiges et preuves (#44) : erreurs, contexte d'un match
 * verrouillé, camp de l'utilisateur, vues sans pseudo.
 */
import {
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from "@nestjs/common";
import { normalizeDeclaredResult, type DeclarationDifference } from "@lislestart/engine";
import type { AuthUser } from "@lislestart/shared";
import type { ForfeitsTransaction } from "../forfeits/forfeits.repository";
import { isEliminationFormat, matchKey, type EliminationFormat } from "../matches/bracket";
import type { StageSnapshot, StoredMatch } from "../matches/matches.repository";
import { resolveStageHistory } from "../matches/stage-recompute.service";
import type {
  DeclarationPayload,
  DeclarationStatusName,
  DisputesScope,
  DisputesStore,
  StoredDeclaration,
  StoredDispute,
  StoredEvidence,
  StoredStatement,
} from "./disputes.store";

export const conflict = (code: string, message: string, extra: object = {}) =>
  new ConflictException({ statusCode: 409, code, message, ...extra });

export const forbidden = (code: string, message: string) =>
  new ForbiddenException({ statusCode: 403, code, message });

export const matchNotFound = () => new NotFoundException("Match introuvable.");
export const disputeNotFound = () => new NotFoundException("Litige introuvable.");

export const MESSAGES = {
  imported:
    "Tournoi importé (lecture seule) : ses résultats viennent de la source, ils ne se déclarent pas ici.",
  formatUnsupported:
    "Les déclarations ne concernent que les matchs à élimination simple ou double pour l'instant " +
    "(poules, ronde suisse et FFA : #163).",
  notSide: "Seuls les capitaines des équipes du match déclarent son résultat.",
  notCaptain: "Seul le capitaine de ton équipe déclare le résultat ou s'exprime dans le litige.",
  notStarted:
    "Le match n'a pas encore commencé : l'administrateur le lance (POST /matches/{id}/start) avant " +
    "toute déclaration.",
  decided: "Ce match a déjà un résultat. Une erreur se signale à l'administrateur, qui le corrige.",
  walkover:
    "Ce match est gagné d'office (équipe disqualifiée ou emplacement vide) : rien à déclarer.",
  notPlayable: "Ce match ne se joue pas (exempt ou reset inutile).",
  participantsUnknown: "Ce match attend encore un participant : rien à déclarer.",
  disputeOpen: "Un litige est ouvert sur ce match : l'administrateur le tranche.",
  disputeClosed: "Ce litige est déjà clos : plus aucun ajout ni décision.",
} as const;

/** Match verrouillé (verrou de son étape) avec ce qu'il faut pour décider. */
export interface MatchContext {
  stage: StageSnapshot;
  match: StoredMatch;
  format: EliminationFormat;
  scope: DisputesScope;
  /** Équipes des deux emplacements, quand elles sont connues. */
  sides: string[];
}

/**
 * Verrouille l'étape du match (comme la saisie de #35 et les forfaits de #45), puis le relit.
 * 404 si le match n'existe pas ; 409 pour un tournoi importé ou un format pas encore géré.
 */
export async function lockMatch(
  tx: ForfeitsTransaction,
  store: DisputesStore,
  matchId: string,
): Promise<MatchContext> {
  const stageId = await tx.stageIdOfMatch(matchId);
  if (!stageId || !(await tx.matches.lockStage(stageId))) throw matchNotFound();
  const stage = await tx.matches.loadStage(stageId);
  const match = stage?.matches.find((m) => m.id === matchId);
  if (!stage || !match) throw matchNotFound();
  if (stage.tournament.readOnly || stage.tournament.source !== "internal") {
    throw conflict("imported", MESSAGES.imported);
  }
  if (!isEliminationFormat(stage.format)) {
    throw conflict("format_unsupported", MESSAGES.formatUnsupported);
  }
  const scope = store.scope(tx.matches);
  if (!scope) throw new Error("Stockage des litiges indisponible dans cette transaction.");
  const sides = match.slots.flatMap((s) => (s.participantId ? [s.participantId] : []));
  return { stage, match, format: stage.format, scope, sides };
}

/** Le match peut recevoir des déclarations : lancé (#54), deux camps connus, pas encore décidé. */
export function assertDeclarable(ctx: MatchContext): [string, string] {
  const { stage, match, format } = ctx;
  const engine = resolveStageHistory(stage, format).resolved.matches.get(matchKey(match));
  if (!engine || engine.isBye || engine.state === "bye" || engine.state === "skipped") {
    throw conflict("not_playable", MESSAGES.notPlayable);
  }
  if (match.status === "done" || match.status === "forfeit" || engine.state === "done") {
    const walkover = engine.state === "done" && engine.outcome === "walkover";
    throw walkover
      ? conflict("walkover", MESSAGES.walkover)
      : conflict("already_decided", MESSAGES.decided);
  }
  const [a, b] = engine.slots.map((s) => s.participantId);
  if (engine.state !== "ready" || !a || !b) {
    throw conflict("participants_unknown", MESSAGES.participantsUnknown);
  }
  if (match.status !== "live" || !match.startedAt) {
    throw conflict("not_started", MESSAGES.notStarted);
  }
  return [a, b];
}

/** Camp de l'utilisateur dans le match (membre d'une des équipes), ou null. */
export const sideOf = (ctx: MatchContext, user: AuthUser): Promise<string | null> =>
  ctx.scope.teamOfUser(user.id, ctx.sides);

/** Camp que l'utilisateur représente : il doit en être le capitaine (le joueur, en solo). */
export async function actingSide(ctx: MatchContext, user: AuthUser): Promise<string> {
  const teamId = await sideOf(ctx, user);
  if (!teamId) throw forbidden("not_a_side", MESSAGES.notSide);
  const captains = await ctx.scope.captains([teamId]);
  if (captains.get(teamId) !== user.id) throw forbidden("not_captain", MESSAGES.notCaptain);
  return teamId;
}

/** Lecture réservée aux camps du match et aux administrateurs ; 404 pour les autres. */
export async function assertCanRead(
  ctx: MatchContext,
  user: AuthUser,
  notFound: () => HttpException,
) {
  if (user.role === "admin") return null;
  const teamId = await sideOf(ctx, user);
  if (!teamId) throw notFound();
  return teamId;
}

export const samePayload = (a: DeclarationPayload, b: DeclarationPayload) =>
  JSON.stringify(a) === JSON.stringify(b);

// --- Vues (jamais de pseudo, jamais de chemin de stockage) -------------------------------------

export interface DeclarationView {
  id: string;
  teamId: string;
  status: DeclarationStatusName;
  games: DeclarationPayload["games"];
  /** Vainqueur selon cette déclaration ; null si elle ne désigne pas de vainqueur. */
  winnerId: string | null;
  gamesWon: [number, number] | null;
  createdAt: string;
  closedAt: string | null;
  /** Déclaration du camp de l'utilisateur. */
  mine: boolean;
}

export function declarationView(
  d: StoredDeclaration,
  sides: readonly string[],
  bestOf: number,
  myTeamId: string | null,
): DeclarationView {
  let winnerId: string | null = null;
  let gamesWon: [number, number] | null = null;
  if (sides.length === 2) {
    try {
      const n = normalizeDeclaredResult({ kind: "duel", sides, bestOf }, d.payload);
      if (n.kind === "duel") {
        winnerId = sides[n.winnerSlot] ?? null;
        gamesWon = n.gamesWon;
      }
    } catch {
      // déclaration devenue incohérente (BO modifié) : pas de vainqueur affiché
    }
  }
  return {
    id: d.id,
    teamId: d.teamId,
    status: d.status,
    games: d.payload.games,
    winnerId,
    gamesWon,
    createdAt: d.createdAt.toISOString(),
    closedAt: d.closedAt?.toISOString() ?? null,
    mine: myTeamId !== null && d.teamId === myTeamId,
  };
}

export type PublicDeclarationState = "none" | "awaiting_confirmation" | "disputed";

export interface DisputeSummary {
  id: string;
  status: StoredDispute["status"];
  trigger: StoredDispute["trigger"];
  openedAt: string;
  differences: DeclarationDifference[];
}

export const disputeSummary = (d: StoredDispute): DisputeSummary => ({
  id: d.id,
  status: d.status,
  trigger: d.trigger,
  openedAt: d.openedAt.toISOString(),
  differences: d.differences,
});

export interface StatementView {
  id: string;
  teamId: string;
  text: string;
  createdAt: string;
}

export const statementView = (s: StoredStatement): StatementView => ({
  id: s.id,
  teamId: s.teamId,
  text: s.text,
  createdAt: s.createdAt.toISOString(),
});

/** Preuve : métadonnées seulement ; le fichier se lit par GET …/evidence/:evidenceId. */
export interface EvidenceView {
  id: string;
  teamId: string;
  kind: "file" | "link";
  mime: string | null;
  size: number | null;
  sha256: string | null;
  width: number | null;
  height: number | null;
  /** Lien https (kind « link ») : à afficher comme texte, jamais récupéré par le serveur. */
  url: string | null;
  createdAt: string;
  expiresAt: string | null;
}

export const evidenceView = (e: StoredEvidence): EvidenceView => ({
  id: e.id,
  teamId: e.teamId,
  kind: e.kind,
  mime: e.mime,
  size: e.size,
  sha256: e.sha256,
  width: e.width,
  height: e.height,
  url: e.url,
  createdAt: e.createdAt.toISOString(),
  expiresAt: e.expiresAt?.toISOString() ?? null,
});
