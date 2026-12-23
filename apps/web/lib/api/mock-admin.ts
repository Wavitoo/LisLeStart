import type {
  AdminMatch,
  ImportBatchView,
  AdminPickemQuestion,
  AdminTournamentDetail,
  Dispute,
  Game,
  PredictionSettings,
  Registration,
  SeedingMode,
  StageSeeding,
  StartggImport,
  StartggSearchResult,
  StartggStatusResponse,
} from "@lislestart/shared";
import {
  AUDIT_PAGE_SIZE,
  type AdminApi,
  type AuditEntry,
  type ImportFileInput,
  type WriteResult,
} from "./admin-api";
import { mockTournamentData } from "./mock-tournaments";

/*
 * Back-office simulé (API_MOCK=true) : état en mémoire du serveur Next, données fictives
 * (aucune personne ni marque réelle). Les règles métier restent simplistes : le vrai calcul
 * (arbre, recalcul en cascade, audit) est fait par l'API.
 */

/** Jeux fictifs de démonstration, avec leurs statistiques par manche. */
export const MOCK_GAMES: Game[] = [
  {
    id: "game-fps",
    name: "FPS 5v5",
    statistics: [
      {
        id: "s1",
        key: "carte",
        label: "Carte",
        kind: "CHOICE",
        choices: ["Port", "Usine", "Désert"],
      },
      { id: "s2", key: "kills", label: "Kills", kind: "NUMBER", choices: [] },
      { id: "s3", key: "mvp", label: "MVP", kind: "PLAYER", choices: [] },
    ],
  },
  { id: "game-fighting", name: "Combat 1v1", statistics: [] },
  {
    id: "game-chess",
    name: "Échecs",
    statistics: [
      {
        id: "s4",
        key: "ouverture",
        label: "Ouverture",
        kind: "CHOICE",
        choices: ["Italienne", "Sicilienne"],
      },
    ],
  },
  {
    id: "game-foosball",
    name: "Babyfoot",
    statistics: [{ id: "s5", key: "buts", label: "Buts", kind: "NUMBER", choices: [] }],
  },
  { id: "game-racing", name: "Course de karts", statistics: [] },
];

const GAME_IDS: Record<string, string> = {
  "FPS 5v5": "game-fps",
  Échecs: "game-chess",
  Babyfoot: "game-foosball",
};

const ok = (message: string): WriteResult => ({ ok: true, message });
const notFound: WriteResult = { ok: false, message: "Élément introuvable : recharge la page." };
const READ_ONLY: WriteResult = {
  ok: false,
  message: "Tournoi importé en lecture seule : les modifications se font sur la source.",
};

const stationId = (name: string) => `station-${name.toLowerCase().replace(/\W+/g, "-")}`;

/**
 * Aperçu simulé d'un import CSV (format de docs/import.md) : en-tête puis une ligne par entrée.
 * Participants : colonne `name` obligatoire, `seed` facultative. Le vrai contrôle est celui de l'API.
 */
function mockPreview(id: string, tournamentId: string, input: ImportFileInput): ImportBatchView {
  const [header = "", ...lines] = input.content.split(/\r?\n/).filter((line) => line.trim());
  const columns = header.split(/[,;]/).map((c) => c.trim());
  const required =
    input.kind === "participants" ? "name" : input.kind === "seeding" ? "team" : "match";
  const rows = lines.map((line, index) => {
    const cells = line.split(/[,;]/).map((c) => c.trim());
    const data = Object.fromEntries(columns.map((c, i) => [c, cells[i] ?? ""]));
    const missing = !data[required];
    const issue = {
      severity: "error" as const,
      line: index + 2,
      path: null,
      column: required,
      code: "required" as const,
      message: `Colonne « ${required} » vide.`,
    };
    return {
      line: index + 2,
      path: null,
      valid: !missing,
      data,
      errors: missing ? [issue] : [],
      warnings: [],
    };
  });
  const fatal = !columns.includes(required);
  const errorCount = fatal ? 1 : rows.filter((r) => !r.valid).length;
  const now = new Date().toISOString();
  return {
    id,
    tournamentId,
    kind: input.kind,
    format: "csv",
    stageId: input.stageId,
    allowCorrections: input.allowCorrections,
    status: "preview",
    createdAt: now,
    expiresAt: now,
    committedAt: null,
    cancelledAt: null,
    revertedAt: null,
    fileSha256: "0".repeat(64),
    fileSize: input.content.length,
    rowCount: rows.length,
    errorCount,
    warningCount: 0,
    issues: fatal
      ? [
          {
            severity: "error",
            line: 1,
            path: null,
            column: required,
            code: "missing_column",
            message: `Colonne « ${required} » absente de l'en-tête.`,
          },
        ]
      : rows.flatMap((r) => r.errors),
    issuesTruncated: false,
    rows: fatal ? [] : rows,
    summary: { validRows: rows.filter((r) => r.valid).length, errorRows: errorCount, warnings: 0 },
    requiresConfirmation: false,
    canCommit: !fatal && errorCount === 0 && rows.length > 0,
  };
}

function internalTournaments(): Map<string, AdminTournamentDetail> {
  const tournaments = new Map<string, AdminTournamentDetail>();
  for (const { detail, participants, schedule } of Object.values(mockTournamentData())) {
    const registrations: Registration[] = participants.participants.map((participant, index) => ({
      id: `reg-${participant.id}`,
      teamId: participant.id,
      name: participant.name,
      status: "approved",
      checkIn: participant.checkIn,
      seed: participant.seed,
      answers: [
        {
          label: "Pseudo Discord",
          value: `${participant.name.toLowerCase().replace(/\W+/g, "")}#${1000 + index}`,
        },
      ],
      registeredAt: "2026-11-20T10:00:00+01:00",
    }));
    if (detail.id === "coupe-hiver") {
      registrations.push(
        {
          id: "reg-pending-1",
          teamId: null,
          name: "Les Marmottes",
          status: "pending",
          checkIn: "pending",
          seed: null,
          answers: [{ label: "Pseudo Discord", value: "marmottes#2001" }],
          registeredAt: "2026-12-01T09:00:00+01:00",
        },
        {
          id: "reg-wait-1",
          teamId: null,
          name: "Vent du Nord",
          status: "waitlisted",
          checkIn: "pending",
          seed: null,
          answers: [{ label: "Pseudo Discord", value: "ventdunord#2002" }],
          registeredAt: "2026-12-02T09:00:00+01:00",
        },
      );
    }
    const stations = [...new Set(schedule.flatMap((m) => (m.station ? [m.station] : [])))].map(
      (name) => ({ id: stationId(name), name }),
    );
    const matches: AdminMatch[] = schedule.map((match) => ({
      id: match.id,
      stageName: match.stageName,
      roundLabel: match.roundLabel,
      bestOf: 3,
      scheduledAt: match.scheduledAt,
      durationMinutes: 45,
      station: match.station,
      stationId: match.station ? stationId(match.station) : null,
      status: match.status,
      slots: match.slots.map(({ participantId, name, score }) => ({ participantId, name, score })),
      winnerId: match.winnerId,
      lateParticipantIds: [],
    }));
    tournaments.set(detail.id, {
      tournament: {
        ...detail,
        gameId: GAME_IDS[detail.game] ?? "game-fps",
        readOnly: false,
        sourceUrl: null,
      },
      registrations,
      checkIn: {
        opensAt: new Date(Date.parse(detail.startsAt) - 3_600_000).toISOString(),
        closesAt: detail.startsAt,
      },
      seeding: detail.stages.map((stage) => seedingOf(stage.id, "manual")),
      matches,
      imports: [],
      stations,
    });
  }
  return tournaments;
}

const seedingOf = (stageId: string, mode: SeedingMode): StageSeeding => ({
  stageId,
  mode,
  entrants: [],
  note: null,
});

/** Comme l'API : la 1re phase classe les acceptés (par seed), les suivantes attendent leurs qualifiés. */
function withEntrants(detail: AdminTournamentDetail): AdminTournamentDetail {
  const accepted = detail.registrations
    .filter((r) => r.status === "approved" && r.teamId)
    .sort((a, b) => (a.seed ?? Infinity) - (b.seed ?? Infinity))
    .map((r) => ({ id: r.teamId!, name: r.name }));
  detail.seeding = detail.seeding.map((stage, index) =>
    index === 0
      ? { ...stage, entrants: accepted, note: null }
      : { ...stage, entrants: [], note: "Les qualifiés de cette phase ne sont pas encore connus." },
  );
  return detail;
}

function importedTournament(slug: string, name: string, now: number): AdminTournamentDetail {
  return {
    tournament: {
      id: `sgg-${slug}`,
      name,
      game: "Combat 1v1",
      gameId: "game-fighting",
      source: "startgg",
      location: "onsite",
      startsAt: new Date(now - 86_400_000).toISOString(),
      endsAt: new Date(now + 86_400_000).toISOString(),
      participantCount: 32,
      participantMode: "solo",
      capacity: 32,
      description: null,
      stages: [{ id: `sgg-${slug}-pools`, name: "Pools", format: "double_elimination" }],
      finalBestOf: 5,
      readOnly: true,
      sourceUrl: `https://www.start.gg/tournament/${slug}`,
    },
    registrations: [],
    checkIn: null,
    seeding: [seedingOf(`sgg-${slug}-pools`, "auto")],
    matches: [],
    imports: [],
    stations: [],
  };
}

const SEARCH_RESULTS = [
  { slug: "open-des-remparts", name: "Open des Remparts", entrantCount: 32 },
  { slug: "coupe-des-lucioles", name: "Coupe des Lucioles", entrantCount: 64 },
  { slug: "tournoi-du-phare", name: "Tournoi du Phare", entrantCount: 24 },
];

/** Journal d'audit fictif (plus récent d'abord) : comptes simulés, aucune donnée réelle. */
const MOCK_AUDIT: AuditEntry[] = [
  {
    id: "audit-8",
    actorId: "mock-admin",
    action: "dispute.decided",
    target: "match:ch-q3",
    before: { declarations: ["2-1", "1-2"] },
    after: { scores: [2, 1], note: "Capture de l'écran de fin fournie" },
    createdAt: "2026-12-15T16:42:00.000Z",
  },
  {
    id: "audit-7",
    actorId: null,
    action: "pickem.resolved",
    target: "pickem:q2",
    before: { status: "locked" },
    after: { status: "resolved", answer: "Team Orage" },
    createdAt: "2026-12-15T16:30:00.000Z",
  },
  {
    id: "audit-6",
    actorId: "mock-admin",
    action: "score.corrected",
    target: "match:ch-q2",
    before: { scores: [2, 0] },
    after: { scores: [2, 1], reason: "Manche 2 mal reportée" },
    createdAt: "2026-12-15T15:58:00.000Z",
  },
  {
    id: "audit-5",
    actorId: null,
    action: "result.invalidated",
    target: "match:ch-wf",
    before: { winner: "Pixel Fury" },
    after: null,
    createdAt: "2026-12-15T15:58:00.000Z",
  },
  {
    id: "audit-4",
    actorId: "mock-admin",
    action: "score.entered",
    target: "match:ch-q2",
    before: null,
    after: { scores: [2, 0] },
    createdAt: "2026-12-15T15:20:00.000Z",
  },
  {
    id: "audit-3",
    actorId: "mock-admin",
    action: "match.started",
    target: "match:ch-q2",
    before: { status: "called" },
    after: { status: "live" },
    createdAt: "2026-12-15T14:35:00.000Z",
  },
  {
    id: "audit-2",
    actorId: "mock-admin",
    action: "pickem.created",
    target: "pickem:q1",
    before: null,
    after: { title: "Qui sera le plus souvent MVP ?", points: 30 },
    createdAt: "2026-12-14T18:00:00.000Z",
  },
  {
    id: "audit-1",
    actorId: "mock-admin",
    action: "tournament.created",
    target: "tournament:coupe-hiver",
    before: null,
    after: { name: "Coupe d'hiver" },
    createdAt: "2026-12-10T09:00:00.000Z",
  },
];

export function createMockAdminStore(): Omit<AdminApi, "createTournament"> {
  const now = Date.now();
  const games = structuredClone(MOCK_GAMES);
  const tournaments = internalTournaments();
  const remparts = importedTournament("open-des-remparts", "Open des Remparts", now);
  tournaments.set(remparts.tournament.id, remparts);
  const snapshots = new Map<string, { tournamentId: string; before: AdminTournamentDetail }>();
  const previews = new Map<string, ImportBatchView>();
  /** Réglages par défaut d'un tournoi, créés à la première lecture ou écriture. */
  const settingsOf = (id: string): PredictionSettings[] => {
    const known = settings.get(id);
    if (known) return known;
    const list = (tournaments.get(id)?.tournament.stages ?? []).map((stage) => ({
      stageId: stage.id,
      stageName: stage.name,
      format: stage.format,
      matchMode: true,
      bracketMode: stage.format.endsWith("elimination"),
      points: 10,
      exactScoreBonus: 5,
      risingPoints: true,
    }));
    settings.set(id, list);
    return list;
  };
  const settings = new Map<string, PredictionSettings[]>();
  const questions = new Map<string, AdminPickemQuestion[]>([
    [
      "coupe-hiver",
      [
        {
          id: "q1",
          title: "Qui sera le plus souvent MVP ?",
          template: "best_on_stat",
          status: "open",
          points: 30,
          closesAt: null,
          answerCount: 412,
          correctPercent: null,
          cancelReason: null,
        },
        {
          id: "q2",
          title: "Carte : laquelle sera la plus jouée ?",
          template: "most_picked",
          status: "open",
          points: 20,
          closesAt: null,
          answerCount: 388,
          correctPercent: null,
          cancelReason: null,
        },
        {
          id: "q3",
          title: "Un 2-0 en quarts ?",
          template: "yes_no",
          status: "resolved",
          points: 10,
          closesAt: null,
          answerCount: 455,
          correctPercent: 63,
          cancelReason: null,
        },
        {
          id: "q4",
          title: "Personnage le plus joué ?",
          template: "most_picked",
          status: "cancelled",
          points: 20,
          closesAt: null,
          answerCount: 120,
          correctPercent: null,
          cancelReason: "Le personnage joué n'a pas été relevé pendant les matchs.",
        },
      ],
    ],
  ]);
  const disputes: Dispute[] = [
    {
      id: "d1",
      tournamentId: "coupe-hiver",
      tournamentName: "Coupe d'hiver",
      matchId: tournaments.get("coupe-hiver")?.matches[0]?.id ?? "m1",
      matchLabel: "Quart de finale 1",
      bestOf: 3,
      status: "open",
      openedAt: new Date(now - 20 * 60_000).toISOString(),
      participants: [
        { id: "p1", name: "Les Hiboux" },
        { id: "p2", name: "Brise-Glace" },
      ],
      declarations: [
        {
          participantId: "p1",
          participantName: "Les Hiboux",
          declaredBy: "Capitaine des Hiboux",
          scores: [2, 1],
          evidence: {
            note: "Capture de l'écran de fin de la manche 3.",
            url: "https://example.test/preuve-hiboux.png",
          },
          declaredAt: new Date(now - 25 * 60_000).toISOString(),
        },
        {
          participantId: "p2",
          participantName: "Brise-Glace",
          declaredBy: "Capitaine de Brise-Glace",
          scores: [1, 2],
          evidence: {
            note: "La manche 2 a été rejouée après une déconnexion, nous l'avons gagnée.",
            url: null,
          },
          declaredAt: new Date(now - 22 * 60_000).toISOString(),
        },
      ],
      decision: null,
    },
  ];
  const imports: StartggImport[] = [
    {
      tournamentId: remparts.tournament.id,
      name: remparts.tournament.name,
      sourceUrl: remparts.tournament.sourceUrl ?? "",
      syncStatus: "ok",
      lastSyncAt: new Date(now - 4 * 60_000).toISOString(),
      nextSyncAt: new Date(now + 60_000).toISOString(),
      error: null,
    },
    {
      tournamentId: "sgg-coupe-des-lucioles",
      name: "Coupe des Lucioles",
      sourceUrl: "https://www.start.gg/tournament/coupe-des-lucioles",
      syncStatus: "error",
      lastSyncAt: new Date(now - 3_600_000).toISOString(),
      nextSyncAt: new Date(now + 5 * 60_000).toISOString(),
      error: "start.gg ne répond pas : données en cache affichées, nouvel essai automatique.",
    },
  ];
  const lucioles = importedTournament("coupe-des-lucioles", "Coupe des Lucioles", now);
  tournaments.set(lucioles.tournament.id, lucioles);
  const templates: string[] = [];

  const findMatch = (matchId: string) => {
    for (const detail of tournaments.values()) {
      const match = detail.matches.find((candidate) => candidate.id === matchId);
      if (match) return { detail, match };
    }
    return null;
  };
  const applyScores = (match: AdminMatch, scores: number[]) => {
    match.slots.forEach((slot, index) => (slot.score = scores[index] ?? 0));
    const best = Math.max(...scores);
    match.winnerId = match.slots[scores.indexOf(best)]?.participantId ?? null;
    match.status = "done";
  };

  return {
    async listGames() {
      return structuredClone(games);
    },
    async createGame(name) {
      if (games.some((game) => game.name.toLowerCase() === name.toLowerCase())) {
        return { ok: false, message: `Un jeu s'appelle déjà « ${name} » : choisis un autre nom.` };
      }
      games.push({ id: `game-${games.length + 1}`, name, statistics: [] });
      games.sort((a, b) => a.name.localeCompare(b.name, "fr"));
      return ok(`Jeu « ${name} » créé.`);
    },
    async addStatistic(gameId, input) {
      const game = games.find((candidate) => candidate.id === gameId);
      if (!game) return notFound;
      if (game.statistics.some((stat) => stat.key === input.key)) {
        return { ok: false, message: `La clé « ${input.key} » existe déjà pour ce jeu.` };
      }
      game.statistics.push({ id: `${gameId}-${input.key}`, ...input });
      game.statistics.sort((a, b) => a.key.localeCompare(b.key));
      return ok(`Statistique « ${input.label} » ajoutée.`);
    },

    async overview() {
      const list = [...tournaments.values()];
      return {
        serverTime: new Date().toISOString(),
        tournaments: list.map(({ tournament }) => tournament),
        awaitingResults: list.flatMap(({ tournament, matches }) =>
          matches
            .filter((match) => match.status === "live" || match.status === "called")
            .map((match) => ({
              ...match,
              tournamentId: tournament.id,
              tournamentName: tournament.name,
            })),
        ),
        openDisputes: disputes.filter((dispute) => dispute.status === "open"),
        recentImports: imports.slice(0, 3),
      };
    },
    async listTournaments() {
      return [...tournaments.values()].map(({ tournament }) => tournament);
    },
    async tournament(id) {
      const detail = tournaments.get(id);
      return detail ? withEntrants(structuredClone(detail)) : null;
    },
    async duplicateTournament(id) {
      const detail = tournaments.get(id);
      if (!detail) return notFound;
      if (detail.tournament.readOnly) return READ_ONLY;
      const copyId = `${id}-copie-${tournaments.size}`;
      const copy = structuredClone(detail);
      copy.tournament = {
        ...copy.tournament,
        id: copyId,
        name: `${detail.tournament.name} (copie)`,
        participantCount: 0,
      };
      Object.assign(copy, { registrations: [], matches: [], imports: [] });
      tournaments.set(copyId, copy);
      return { ok: true, message: "Tournoi dupliqué.", id: copyId };
    },
    async saveTemplate(id, name) {
      if (!tournaments.has(id)) return notFound;
      templates.push(name);
      return ok(`Modèle « ${name} » enregistré.`);
    },
    async setRegistrationStatus(tournamentId, registrationId, status) {
      const detail = tournaments.get(tournamentId);
      const registration = detail?.registrations.find((r) => r.id === registrationId);
      if (!detail || !registration) return notFound;
      // Mêmes règles que l'API (registrations.service, promotionRule) ; shortcut: sans promotion par remplacement
      const count = (s: Registration["status"]) =>
        detail.registrations.filter((r) => r.status === s).length;
      const free = detail.tournament.capacity - count("approved");
      const standard = !detail.checkIn || Date.now() < Date.parse(detail.checkIn.closesAt);
      if (status === "waitlisted" && standard && free > count("waitlisted"))
        return {
          ok: false,
          message:
            "Il reste des places libres : accepte la demande plutôt que de la mettre en liste d'attente.",
        };
      if (status === "approved" && registration.status === "waitlisted" && (!standard || free <= 0))
        return {
          ok: false,
          message:
            "Aucune place libre (ou check-in déjà fermé) : l'inscription reste en liste d'attente.",
        };
      if (status === "pending" && !["refused", "waitlisted"].includes(registration.status))
        return {
          ok: false,
          message:
            "Seule une inscription refusée ou en liste d'attente peut être remise à valider.",
        };
      registration.status = status;
      const messages = {
        approved: "Inscription acceptée.",
        refused: "Inscription refusée.",
        waitlisted: "Inscription mise en liste d'attente.",
        pending: "Inscription remise à valider.",
      };
      return ok(messages[status]);
    },
    async setCheckIn(id, window) {
      const detail = tournaments.get(id);
      if (!detail) return notFound;
      detail.checkIn = window;
      return ok(window ? "Check-in enregistré." : "Check-in désactivé.");
    },
    async replaceAbsent(id) {
      const detail = tournaments.get(id);
      if (!detail) return notFound;
      const absent = detail.registrations.filter(
        (r) => r.status === "approved" && r.checkIn === "absent",
      );
      const waiting = detail.registrations.filter((r) => r.status === "waitlisted");
      const count = Math.min(absent.length, waiting.length);
      absent.slice(0, count).forEach((registration, index) => {
        const replacement = waiting[index];
        if (!replacement) return;
        Object.assign(replacement, {
          status: "approved",
          checkIn: "checked_in",
          seed: registration.seed,
        });
        Object.assign(registration, { status: "refused", seed: null });
      });
      return ok("Absents remplacés.");
      return ok(
        `${count} absent${count > 1 ? "s" : ""} remplacé${count > 1 ? "s" : ""} par la liste d'attente` +
          (absent.length > count ? ` ; ${absent.length - count} sans remplaçant.` : "."),
      );
    },
    async setSeeding(stageId, mode, order) {
      const detail = [...tournaments.values()].find((d) =>
        d.tournament.stages.some((stage) => stage.id === stageId),
      );
      if (!detail) return notFound;
      if (detail.tournament.stages[0]?.id !== stageId) {
        if (mode === "manual")
          return { ok: false, message: "Les qualifiés de cette phase ne sont pas encore connus." };
        detail.seeding = detail.seeding.map((s) => (s.stageId === stageId ? { ...s, mode } : s));
        return ok("Seeding enregistré.");
      }
      const approved = detail.registrations.filter((r) => r.status === "approved");
      const sorted =
        mode === "auto"
          ? [...approved].sort((a, b) => a.registeredAt.localeCompare(b.registeredAt))
          : order
              .map((teamId) => approved.find((r) => r.teamId === teamId))
              .filter((r) => r !== undefined);
      if (sorted.length !== approved.length)
        return {
          ok: false,
          message: "La liste ne correspond plus aux inscrits : recharge la page.",
        };
      sorted.forEach((registration, index) => (registration.seed = index + 1));
      detail.seeding = detail.seeding.map((stage) =>
        stage.stageId === stageId ? { ...stage, mode } : stage,
      );
      return ok("Seeding enregistré.");
    },
    async scheduleMatch(matchId, input) {
      const found = findMatch(matchId);
      if (!found) return notFound;
      if (found.detail.tournament.readOnly) return READ_ONLY;
      found.match.scheduledAt = input.scheduledAt;
      found.match.durationMinutes = input.estimatedDurationMinutes;
      found.match.stationId = input.stationId;
      found.match.station =
        found.detail.stations.find((station) => station.id === input.stationId)?.name ?? null;
      return ok("Match planifié.");
    },
    async createStation(tournamentId, name) {
      const detail = tournaments.get(tournamentId);
      if (!detail) return notFound;
      if (detail.stations.some((station) => station.name === name)) {
        return { ok: false, message: `Le poste « ${name} » existe déjà.` };
      }
      detail.stations.push({ id: stationId(name), name });
      return ok(`Poste « ${name} » créé.`);
    },
    async recordResult(matchId, input, context) {
      const found = findMatch(matchId);
      if (!found) return notFound;
      const { match, detail } = found;
      if (detail.tournament.readOnly) return READ_ONLY;
      if (input.outcome === "score") {
        if (input.scores.length !== match.slots.length || new Set(input.scores).size === 1) {
          return {
            ok: false,
            message: "Score invalide : un vainqueur est obligatoire, sans égalité.",
          };
        }
        applyScores(match, input.scores);
        return ok(
          context?.correction
            ? "Résultat corrigé : arbre et points recalculés."
            : "Résultat enregistré au journal d'audit.",
        );
      }
      if (input.outcome === "late") {
        match.lateParticipantIds.push(input.participantId);
        return ok("Retard signalé.");
      }
      match.winnerId =
        match.slots.find((slot) => slot.participantId !== input.participantId)?.participantId ??
        null;
      match.status = input.outcome === "forfeit" ? "forfeit" : "done";
      return ok(
        input.outcome === "forfeit"
          ? "Forfait enregistré : arbre et points recalculés."
          : "Disqualification enregistrée : arbre et points recalculés.",
      );
    },
    async previewImport(id, input) {
      const detail = tournaments.get(id);
      if (!detail) return notFound;
      if (detail.tournament.readOnly) return READ_ONLY;
      const batch = mockPreview(`import-${Date.now()}`, id, input);
      previews.set(batch.id, batch);
      return {
        ok: batch.canCommit,
        message: batch.canCommit
          ? `${batch.summary.validRows} ligne(s) prête(s) : vérifie l'aperçu puis valide.`
          : `${batch.errorCount} erreur(s) dans le fichier : corrige-le puis vérifie à nouveau.`,
        batch,
      };
    },
    async commitImport(batchId) {
      const batch = previews.get(batchId);
      const detail = batch?.tournamentId ? tournaments.get(batch.tournamentId) : undefined;
      if (!batch || !detail || !batch.canCommit) return notFound;
      const before = structuredClone(detail);
      for (const row of batch.rows ?? []) {
        if (batch.kind !== "participants") continue;
        const name = String(row.data.name);
        detail.registrations.push({
          id: `reg-import-${detail.registrations.length + 1}`,
          teamId: `team-import-${detail.registrations.length + 1}`,
          name,
          status: "approved",
          checkIn: "pending",
          seed: Number(row.data.seed) || null,
          answers: [],
          registeredAt: new Date().toISOString(),
        });
      }
      previews.delete(batchId);
      snapshots.set(batchId, { tournamentId: detail.tournament.id, before });
      detail.imports.forEach((entry) => (entry.undoable = false));
      detail.imports.unshift({
        id: batchId,
        kind: batch.kind,
        rowCount: batch.rowCount,
        importedAt: new Date().toISOString(),
        undoable: true,
      });
      return ok("Import validé : même recalcul qu'une saisie.");
    },
    async cancelImport(batchId) {
      return previews.delete(batchId) ? ok("Aperçu abandonné.") : notFound;
    },
    async undoImport(importId) {
      const snapshot = snapshots.get(importId);
      if (!snapshot || tournaments.get(snapshot.tournamentId)?.imports[0]?.id !== importId) {
        return { ok: false, message: "Seul le dernier import peut être annulé." };
      }
      const { before, tournamentId } = snapshot;
      // Annulation du dernier import seulement : l'état d'avant contient déjà la bonne liste.
      tournaments.set(tournamentId, before);
      snapshots.delete(importId);
      return ok("Import annulé.");
    },

    async predictionSettings(id) {
      if (!tournaments.has(id)) return null;
      return structuredClone(settingsOf(id));
    },
    async savePredictionSettings(input) {
      for (const id of tournaments.keys()) {
        const list = settingsOf(id);
        const index = list.findIndex((entry) => entry.stageId === input.stageId);
        if (index >= 0) {
          list[index] = input;
          return ok("Mode et barème des pronostics enregistrés.");
        }
      }
      return notFound;
    },
    async pickem(id) {
      const detail = tournaments.get(id);
      if (!detail) return null;
      const game = games.find((candidate) => candidate.id === detail.tournament.gameId);
      return {
        source: detail.tournament.source,
        predictorCount: 640,
        statistics:
          detail.tournament.source === "startgg" ? [] : structuredClone(game?.statistics ?? []),
        stages: detail.tournament.stages.map(({ id: stageId, name }) => ({ id: stageId, name })),
        questions: structuredClone(questions.get(id) ?? []),
      };
    },
    async createPickem(id, input) {
      if (!tournaments.has(id)) return notFound;
      const list = questions.get(id) ?? [];
      list.unshift({
        id: `q-${Date.now()}`,
        title: input.title,
        template: input.template,
        status: input.publish ? "open" : "draft",
        points: input.points,
        closesAt: input.closesAt,
        answerCount: 0,
        correctPercent: null,
        cancelReason: null,
      });
      questions.set(id, list);
      return ok(input.publish ? "Question publiée." : "Question enregistrée en brouillon.");
    },
    async cancelPickem(questionId, reason) {
      for (const list of questions.values()) {
        const question = list.find((candidate) => candidate.id === questionId);
        if (question) {
          Object.assign(question, { status: "cancelled", cancelReason: reason });
          return ok("Question annulée, participants prévenus.");
        }
      }
      return notFound;
    },

    async disputes() {
      return structuredClone(disputes);
    },
    async auditLog(query) {
      const filtered = MOCK_AUDIT.filter(
        (entry) =>
          (!query.action || entry.action === query.action) &&
          (!query.target || entry.target.includes(query.target)),
      );
      const start = query.cursor ? filtered.findIndex((e) => e.id === query.cursor) + 1 : 0;
      return structuredClone(filtered.slice(start, start + AUDIT_PAGE_SIZE));
    },
    async decideDispute(id, input) {
      const dispute = disputes.find((candidate) => candidate.id === id);
      if (!dispute) return notFound;
      if (dispute.status === "resolved")
        return { ok: false, message: "Ce litige est déjà tranché." };
      dispute.status = "resolved";
      dispute.decision = { ...input, decidedAt: new Date().toISOString() };
      const found = findMatch(dispute.matchId);
      if (found) applyScores(found.match, input.scores);
      return ok("Décision enregistrée, recalcul lancé.");
    },

    async startgg(): Promise<StartggStatusResponse> {
      return {
        available: true,
        configured: true,
        checkedAt: new Date().toISOString(),
        rateLimit: {
          remaining: 68,
          limit: 80,
          resetsAt: new Date(Date.now() + 45_000).toISOString(),
        },
        imports: structuredClone(imports),
      };
    },
    async searchStartgg(query) {
      // « panne » simule un start.gg qui ne répond pas
      if (query.toLowerCase().includes("panne")) return null;
      const needle = query.toLowerCase().replace(/^https?:\/\/(www\.)?start\.gg\/tournament\//, "");
      return SEARCH_RESULTS.filter(
        (result) => result.slug.includes(needle) || result.name.toLowerCase().includes(needle),
      ).map((result): StartggSearchResult => ({
        ...result,
        startsAt: new Date(now + 7 * 86_400_000).toISOString(),
        url: `https://www.start.gg/tournament/${result.slug}`,
        alreadyImported: imports.some((entry) => entry.tournamentId === `sgg-${result.slug}`),
      }));
    },
    async importStartgg(slug) {
      const result = SEARCH_RESULTS.find((candidate) => candidate.slug === slug);
      if (!result) return notFound;
      if (imports.some((entry) => entry.tournamentId === `sgg-${slug}`)) {
        return { ok: false, message: "Ce tournoi est déjà importé." };
      }
      const detail = importedTournament(slug, result.name, Date.now());
      tournaments.set(detail.tournament.id, detail);
      imports.unshift({
        tournamentId: detail.tournament.id,
        name: result.name,
        sourceUrl: detail.tournament.sourceUrl ?? "",
        syncStatus: "syncing",
        lastSyncAt: null,
        nextSyncAt: new Date(Date.now() + 60_000).toISOString(),
        error: null,
      });
      return ok("Import terminé.");
    },
    async syncStartgg(tournamentId) {
      const entry = imports.find((candidate) => candidate.tournamentId === tournamentId);
      if (!entry) return notFound;
      Object.assign(entry, {
        syncStatus: "ok",
        error: null,
        lastSyncAt: new Date().toISOString(),
        nextSyncAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      });
      return ok("Synchronisation lancée.");
    },
  };
}
