/**
 * Garde-fou de génération (#32), vu par les générations de #35 et #43 : traitement opportuniste
 * du check-in, puis refus tant qu'une échéance court (sauf confirmation explicite). Port abstrait
 * pour que la génération ne dépende pas du service de check-in (et reste testable sans lui).
 */
export abstract class CheckInGate {
  abstract beforeGeneration(
    tournamentId: string,
    options: { confirmExcludeUnchecked: boolean; actorId: string | null },
  ): Promise<void>;
}
