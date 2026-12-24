"use server";

import type {
  ImportKind,
  MatchResultInput,
  PickemTemplate,
  PredictionSettings,
  RegistrationStatus,
  StatKind,
} from "@lislestart/shared";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { fromParisInput } from "@/lib/admin/paris-time";
import {
  ADMIN_ONLY_WRITE,
  type AdminApi,
  type ImportPreviewResult,
  type WriteResult,
} from "@/lib/api/admin-api";
import { getAdminApi, getCurrentUser } from "@/lib/api/server";

/*
 * Actions serveur du back-office. Elles relaient à l'API avec la session de l'administrateur :
 * droits, validation définitive et journal d'audit sont du ressort de l'API. Ici, on vérifie le
 * rôle pour éviter un aller-retour et on transforme le formulaire en corps JSON.
 */

type State = WriteResult | null;

async function asAdmin(run: (api: AdminApi) => Promise<WriteResult>): Promise<WriteResult> {
  const user = await getCurrentUser();
  if (!user || user.role !== "admin") return ADMIN_ONLY_WRITE;
  const result = await run(await getAdminApi());
  if (result.ok) revalidatePath("/admin", "layout");
  return result;
}

const text = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
const fail = (message: string): WriteResult => ({ ok: false, message });

/** Entier saisi, ou null si le champ est vide ou invalide. */
function integer(form: FormData, key: string): number | null {
  const raw = text(form, key);
  if (raw === "") return null;
  const value = Number(raw);
  return Number.isInteger(value) ? value : null;
}

export async function createGame(_: State, form: FormData) {
  const name = text(form, "name");
  if (!name) return fail("Donne un nom au jeu, par exemple « Babyfoot ».");
  return asAdmin((api) => api.createGame(name));
}

export async function addStatistic(_: State, form: FormData) {
  const label = text(form, "label");
  const kind = text(form, "kind") as StatKind;
  const key = text(form, "key");
  if (!label) return fail("Donne un libellé à la statistique, par exemple « Buts marqués ».");
  if (!/^[a-z][a-z0-9_]{1,31}$/.test(key)) {
    return fail(
      "La clé fait 2 à 32 caractères : minuscules, chiffres et _, en commençant par une lettre (ex. « buts »).",
    );
  }
  const choices =
    kind === "CHOICE"
      ? text(form, "choices")
          .split("\n")
          .map((choice) => choice.trim())
          .filter(Boolean)
      : [];
  if (kind === "CHOICE" && choices.length < 2) {
    return fail("Une statistique à choix demande au moins 2 valeurs, une par ligne.");
  }
  return asAdmin((api) => api.addStatistic(text(form, "gameId"), { key, label, kind, choices }));
}

export async function duplicateTournament(_: State, form: FormData) {
  let target: string | undefined;
  const result = await asAdmin(async (api) => {
    const duplicated = await api.duplicateTournament(text(form, "tournamentId"), {
      name: text(form, "name"),
      startsAt: text(form, "startsAt"),
      endsAt: text(form, "endsAt"),
    });
    target = duplicated.id;
    return duplicated;
  });
  if (result.ok && target) redirect(`/admin/tournois/${encodeURIComponent(target)}`);
  return result;
}

export async function saveTemplate(_: State, form: FormData) {
  const name = text(form, "name");
  if (!name) return fail("Donne un nom au modèle, par exemple « Coupe 5v5 du jeudi ».");
  return asAdmin((api) => api.saveTemplate(text(form, "tournamentId"), name));
}

export async function setRegistrationStatus(_: State, form: FormData) {
  const status = text(form, "status") as RegistrationStatus;
  return asAdmin((api) =>
    api.setRegistrationStatus(text(form, "tournamentId"), text(form, "registrationId"), status),
  );
}

export async function setCheckIn(_: State, form: FormData) {
  const id = text(form, "tournamentId");
  if (form.get("enabled") !== "on") return asAdmin((api) => api.setCheckIn(id, null));
  const opensAt = fromParisInput(text(form, "opensAt"));
  const closesAt = fromParisInput(text(form, "closesAt"));
  if (!opensAt || !closesAt)
    return fail("Indique l'ouverture et la fermeture du check-in (date et heure).");
  if (opensAt >= closesAt) return fail("La fermeture du check-in doit suivre son ouverture.");
  return asAdmin((api) => api.setCheckIn(id, { opensAt, closesAt }));
}

export async function replaceAbsent(_: State, form: FormData) {
  return asAdmin((api) => api.replaceAbsent(text(form, "tournamentId")));
}

export async function setSeeding(_: State, form: FormData) {
  const mode = text(form, "mode") === "auto" ? "auto" : "manual";
  const order = form.getAll("order").map(String);
  return asAdmin((api) => api.setSeeding(text(form, "stageId"), mode, order));
}

export async function scheduleMatch(_: State, form: FormData) {
  const raw = text(form, "scheduledAt");
  const scheduledAt = raw === "" ? null : fromParisInput(raw);
  if (raw !== "" && !scheduledAt) return fail("Heure invalide : choisis une date et une heure.");
  const duration = integer(form, "durationMinutes");
  if (
    text(form, "durationMinutes") !== "" &&
    (duration === null || duration < 5 || duration > 600)
  ) {
    return fail("Durée invalide : entre 5 et 600 minutes.");
  }
  return asAdmin((api) =>
    api.scheduleMatch(text(form, "matchId"), {
      scheduledAt,
      estimatedDurationMinutes: duration,
      stationId: text(form, "stationId") || null,
    }),
  );
}

export async function createStation(_: State, form: FormData) {
  const name = text(form, "name");
  if (!name || name.length > 80)
    return fail("Donne un nom de poste (80 caractères au plus), par exemple « Table 3 ».");
  return asAdmin((api) => api.createStation(text(form, "tournamentId"), name));
}

export async function recordResult(_: State, form: FormData) {
  const outcome = text(form, "outcome");
  let input: MatchResultInput;
  if (outcome === "score") {
    const scores = form.getAll("score").map((value) => Number(value));
    if (scores.some((score) => !Number.isInteger(score) || score < 0)) {
      return fail("Chaque score est un entier positif ou nul.");
    }
    input = { outcome, scores };
  } else if (outcome === "forfeit" || outcome === "disqualification" || outcome === "late") {
    const participantId = text(form, "participantId");
    if (!participantId) return fail("Choisis le participant concerné.");
    if (outcome === "disqualification") {
      const reason = text(form, "dqReason");
      if (reason.length < 3)
        return fail("Indique le motif de la disqualification : il est inscrit au journal d'audit.");
      const policy = text(form, "policy") === "void" ? "void" : "keep";
      input = { outcome, participantId, reason, policy };
    } else {
      input = { outcome, participantId };
    }
  } else {
    return fail("Choisis le type de saisie.");
  }
  const correction = text(form, "played") === "true" ? text(form, "reason") : null;
  if (correction === "")
    return fail("Indique le motif de la correction : il est inscrit au journal d'audit.");
  const bestOf = Number(text(form, "bestOf")) || 1;
  const tournamentId = text(form, "tournamentId");
  return asAdmin((api) =>
    api.recordResult(text(form, "matchId"), input, { tournamentId, bestOf, correction }),
  );
}

const IMPORT_KINDS: ImportKind[] = ["participants", "seeding", "results"];

/** Envoie le fichier à l'API, qui le contrôle ligne par ligne et renvoie l'aperçu (rien n'est appliqué). */
export async function previewImport(
  _: ImportPreviewResult | null,
  form: FormData,
): Promise<ImportPreviewResult> {
  const kind = text(form, "kind") as ImportKind;
  if (!IMPORT_KINDS.includes(kind)) return fail("Choisis le contenu du fichier.");
  const content = String(form.get("content") ?? "");
  if (!content.trim()) return fail("Choisis un fichier ou colle son contenu.");
  const stageId = text(form, "stageId") || null;
  if (kind !== "participants" && !stageId) return fail("Choisis la phase concernée.");
  const user = await getCurrentUser();
  if (!user || user.role !== "admin") return ADMIN_ONLY_WRITE;
  return (await getAdminApi()).previewImport(text(form, "tournamentId"), {
    kind,
    stageId,
    allowCorrections: form.get("allowCorrections") === "on",
    fileName:
      text(form, "fileName") ||
      (content.trimStart().startsWith("{") ? "import.json" : "import.csv"),
    content,
  });
}

export async function commitImport(_: State, form: FormData) {
  return asAdmin((api) =>
    api.commitImport(text(form, "batchId"), form.get("confirmInvalidation") === "on"),
  );
}

export async function cancelImport(_: State, form: FormData) {
  return asAdmin((api) => api.cancelImport(text(form, "batchId")));
}

export async function undoImport(_: State, form: FormData) {
  return asAdmin((api) => api.undoImport(text(form, "importId")));
}

export async function savePredictionSettings(_: State, form: FormData) {
  const points = integer(form, "points");
  const bonus = integer(form, "exactScoreBonus");
  if (points === null || points < 1 || points > 100)
    return fail("Points d'un bon vainqueur : entre 1 et 100.");
  if (bonus === null || bonus < 0 || bonus > 100)
    return fail("Bonus score exact : entre 0 et 100.");
  const matchMode = form.get("matchMode") === "on";
  const bracketMode = form.get("bracketMode") === "on";
  if (!matchMode && !bracketMode)
    return fail("Active au moins un mode : match par match ou arbre complet.");
  return asAdmin((api) =>
    api.savePredictionSettings({
      stageId: text(form, "stageId"),
      stageName: text(form, "stageName"),
      format: text(form, "format") as PredictionSettings["format"],
      matchMode,
      bracketMode,
      points,
      exactScoreBonus: bonus,
      risingPoints: form.get("risingPoints") === "on",
    }),
  );
}

export async function createPickem(_: State, form: FormData) {
  const points = integer(form, "points");
  if (points === null || points < 10 || points > 50) return fail("Points : entre 10 et 50.");
  const subject = text(form, "subject");
  const title = text(form, "title");
  if (!subject || !title) return fail("Choisis un sujet de question parmi ceux proposés.");
  const closing = text(form, "closesAt");
  const closesAt = closing === "" ? null : fromParisInput(closing);
  if (closing !== "" && !closesAt) return fail("Clôture invalide : choisis une date et une heure.");
  return asAdmin((api) =>
    api.createPickem(text(form, "tournamentId"), {
      template: text(form, "template") as PickemTemplate,
      title,
      subject,
      stageId: text(form, "stageId") || null,
      points,
      closesAt,
      publish: text(form, "publish") === "1",
    }),
  );
}

export async function cancelPickem(_: State, form: FormData) {
  const reason = text(form, "reason");
  if (reason.length < 10)
    return fail("Explique la raison en une phrase : elle est envoyée aux participants.");
  return asAdmin((api) => api.cancelPickem(text(form, "questionId"), reason));
}

export async function decideDispute(_: State, form: FormData) {
  const scores = form.getAll("score").map((value) => Number(value));
  if (scores.length === 0 || scores.some((score) => !Number.isInteger(score) || score < 0)) {
    return fail("Indique le score retenu : un entier positif ou nul par participant.");
  }
  const comment = text(form, "comment");
  if (comment.length < 10)
    return fail("Motive la décision en une phrase : elle est inscrite au journal d'audit.");
  const bestOf = Number(text(form, "bestOf")) || 1;
  return asAdmin((api) => api.decideDispute(text(form, "disputeId"), { scores, comment }, bestOf));
}

export async function importStartgg(_: State, form: FormData) {
  return asAdmin((api) => api.importStartgg(text(form, "slug")));
}

export async function syncStartgg(_: State, form: FormData) {
  return asAdmin((api) => api.syncStartgg(text(form, "tournamentId")));
}
