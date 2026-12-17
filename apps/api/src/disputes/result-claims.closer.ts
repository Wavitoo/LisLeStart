/**
 * Clôture des déclarations et du litige d'un match décidé par une autre voie (#44) : saisie
 * directe par l'administrateur (#35), forfait (#45), disqualification de l'adversaire. Appelé par
 * le recalcul de l'étape (`StageRecomputeService`), dans la MÊME transaction que le résultat :
 * les déclarations ACTIVES passent en SUPERSEDED, le litige OPEN aussi, avec une trace au journal.
 * Ne fait rien quand il n'y a ni déclaration ni litige en cours : le comportement de #35 et #45
 * est alors strictement inchangé.
 */
import { Inject, Injectable } from "@nestjs/common";
import { AuditService } from "../audit/audit.service";
import { Clock } from "../common/clock";
import type { MatchesTransaction, StoredMatch } from "../matches/matches.repository";
import { DISPUTES_CONFIG, type DisputesConfig } from "./disputes.config";
import { DisputesStore } from "./disputes.store";

@Injectable()
export class ResultClaimsCloser {
  constructor(
    private readonly store: DisputesStore,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    @Inject(DISPUTES_CONFIG) private readonly config: DisputesConfig,
  ) {}

  /** Matchs réécrits par le recalcul et désormais décidés : leurs déclarations sont closes. */
  async closeDecided(
    tx: MatchesTransaction,
    matches: readonly StoredMatch[],
    cause: { actorId: string | null; eventId: string | null },
  ): Promise<void> {
    const decided = matches.filter((m) => m.status === "done" || m.status === "forfeit");
    if (decided.length === 0) return;
    const scope = this.store.scope(tx);
    if (!scope) return;
    const now = this.clock.now();
    for (const match of decided) {
      const active = await scope.declarations(match.id, ["active"]);
      const open = await scope.openDispute(match.id);
      if (active.length === 0 && !open) continue;
      await scope.closeDeclarations(
        active.map((d) => d.id),
        "superseded",
        now,
      );
      if (open) {
        await scope.closeDispute(open.id, {
          status: "superseded",
          resolvedById: cause.actorId,
          resolvedAt: now,
        });
        await scope.setEvidenceExpiry(open.id, new Date(now.getTime() + this.config.retentionMs));
        await this.audit.record(
          {
            actorId: cause.actorId,
            action: "dispute.superseded",
            target: `dispute:${open.id}`,
            before: { status: "open" },
            after: {
              matchId: match.id,
              status: "superseded",
              causeEventId: cause.eventId,
              closedDeclarationIds: active.map((d) => d.id),
            },
          },
          tx.db,
        );
      } else {
        await this.audit.record(
          {
            actorId: cause.actorId,
            action: "result.declaration.superseded",
            target: `match:${match.id}`,
            after: {
              matchId: match.id,
              causeEventId: cause.eventId,
              closedDeclarationIds: active.map((d) => d.id),
            },
          },
          tx.db,
        );
      }
    }
  }
}
