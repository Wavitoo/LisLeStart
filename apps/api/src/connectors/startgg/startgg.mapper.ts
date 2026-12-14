/**
 * Mapping PUR des réponses start.gg vers le modèle normalisé (`connector.types.ts`). Aucune I/O,
 * aucune horloge. C'est la SECONDE liste blanche (C2) : chaque fonction ne lit que les champs dont
 * le modèle a besoin et construit des objets neufs ; tout autre champ présent dans une réponse
 * (même ajouté par erreur ou par la source) est ignoré, donc jamais conservé.
 *
 * Champ absent ou nul : valeur nulle + avertissement, jamais d'échec. Type inattendu (réponse mal
 * formée) : `UpstreamError` (502).
 */
import { UpstreamError } from "../connector.errors";
import type {
  ConnectorEventSummary,
  ConnectorSearchPage,
  ConnectorWarning,
  ImportedBracketSide,
  ImportedMatch,
  ImportedMatchGame,
  ImportedMatchStatus,
  ImportedMatchUpdate,
  ImportedParticipant,
  ImportedStage,
  ImportedStageFormat,
  ImportedStanding,
  ImportedTournament,
} from "../connector.types";
import { startggPublicUrl } from "./startgg.url";
import { cleanText } from "../text";

/** Valeurs distinctes gardées par statistique (personnages, cartes) : listes de choix bornées. */
export const MAX_STAT_CHOICES = 200;
/** Longueur maximale d'un nom conservé (au-delà : tronqué, avec un avertissement). */
export const MAX_NAME_LENGTH = 200;

export const STAT_KEYS = { characters: ["personnage_1", "personnage_2"], map: "carte" } as const;

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const malformed = (what: string) =>
  new UpstreamError(`Réponse de start.gg inattendue (${what}) : import interrompu.`, "malformed");

/** Collecteur d'avertissements, sans doublon de code + message. */
export class Warnings {
  private readonly list: ConnectorWarning[] = [];
  private readonly seen = new Set<string>();

  add(code: string, message: string): void {
    const key = `${code}|${message}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.list.push({ code, message });
  }

  all(): ConnectorWarning[] {
    return [...this.list];
  }
}

// ---------------------------------------------------------------------------------------------
// Lecture de champs
// ---------------------------------------------------------------------------------------------

/** Identifiant (entier ou texte) → texte ; null si absent ; erreur si d'un autre type. */
export function readId(value: unknown, what: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  if (typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value)) return value;
  throw malformed(what);
}

function requireId(value: unknown, what: string): string {
  const id = readId(value, what);
  if (id === null) throw malformed(what);
  return id;
}

function readInt(value: unknown, what: string): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isInteger(value)) return value;
  throw malformed(what);
}

function readBool(value: unknown, what: string): boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value;
  throw malformed(what);
}

/** Horodatage Unix en secondes → Date. */
function readDate(value: unknown, what: string): Date | null {
  const seconds = readInt(value, what);
  if (seconds === null) return null;
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) throw malformed(what);
  return date;
}

function readArray(value: unknown, what: string): unknown[] | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value;
  throw malformed(what);
}

/**
 * Nom tel que reçu (C10) : seuls les caractères de contrôle (y compris les marques de direction
 * du texte) et les espaces superflus sont retirés. Rien d'autre n'est modifié.
 */
export function cleanName(value: unknown, what: string, warnings?: Warnings): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw malformed(what);
  const cleaned = cleanText(value);
  if (cleaned === "") return null;
  if ([...cleaned].length > MAX_NAME_LENGTH) {
    warnings?.add("name_truncated", `Nom trop long tronqué à ${MAX_NAME_LENGTH} caractères.`);
    return [...cleaned].slice(0, MAX_NAME_LENGTH).join("");
  }
  return cleaned;
}

const iso = (date: Date | null) => date?.toISOString() ?? null;

// ---------------------------------------------------------------------------------------------
// Recherche, tournoi, phases
// ---------------------------------------------------------------------------------------------

export function mapSearch(data: Json, page: number, perPage: number): ConnectorSearchPage {
  const connection = data.tournaments;
  if (connection === null || connection === undefined) {
    return { page, perPage, total: 0, totalPages: 0, results: [] };
  }
  if (!isRecord(connection)) throw malformed("recherche");
  const info = isRecord(connection.pageInfo) ? connection.pageInfo : {};
  const nodes = readArray(connection.nodes, "recherche") ?? [];
  return {
    page,
    perPage,
    total: readInt(info.total, "recherche") ?? nodes.length,
    totalPages: readInt(info.totalPages, "recherche") ?? (nodes.length > 0 ? page : 0),
    results: nodes
      .map((node) => {
        if (!isRecord(node)) throw malformed("recherche");
        const slug = typeof node.slug === "string" ? node.slug : null;
        return {
          reference: slug ?? "",
          name: cleanName(node.name, "nom du tournoi") ?? "(sans nom)",
          startsAt: iso(readDate(node.startAt, "date du tournoi")),
          endsAt: iso(readDate(node.endAt, "date du tournoi")),
          participants: readInt(node.numAttendees, "nombre de participants"),
          url: startggPublicUrl(slug),
        };
      })
      .filter((r) => r.reference !== "" && r.url !== null),
  };
}

export interface RawEvent {
  id: string;
  name: string | null;
  slug: string | null;
  type: number | null;
  numEntrants: number | null;
  startAt: Date | null;
  teamSize: number | null;
  game: string | null;
}

export interface RawTournament {
  id: string;
  name: string | null;
  slug: string | null;
  startAt: Date | null;
  endAt: Date | null;
  isOnline: boolean | null;
  events: RawEvent[];
}

/** `data.tournament` → tournoi, ou null s'il est introuvable. */
export function mapTournament(data: Json): RawTournament | null {
  const t = data.tournament;
  if (t === null || t === undefined) return null;
  if (!isRecord(t)) throw malformed("tournoi");
  if (typeof t.id !== "number") throw malformed("identifiant du tournoi");
  const events = readArray(t.events, "événements du tournoi") ?? [];
  return {
    id: requireId(t.id, "identifiant du tournoi"),
    name: cleanName(t.name, "nom du tournoi"),
    slug: typeof t.slug === "string" ? t.slug : null,
    startAt: readDate(t.startAt, "date du tournoi"),
    endAt: readDate(t.endAt, "date du tournoi"),
    isOnline: readBool(t.isOnline, "lieu du tournoi"),
    events: events.map((e) => {
      if (!isRecord(e)) throw malformed("événement");
      const roster = isRecord(e.teamRosterSize) ? e.teamRosterSize : null;
      const videogame = isRecord(e.videogame) ? e.videogame : null;
      return {
        id: requireId(e.id, "identifiant d'événement"),
        name: cleanName(e.name, "nom d'événement"),
        slug: typeof e.slug === "string" ? e.slug : null,
        type: readInt(e.type, "type d'événement"),
        numEntrants: readInt(e.numEntrants, "nombre d'inscrits"),
        startAt: readDate(e.startAt, "date d'événement"),
        teamSize: roster ? readInt(roster.maxPlayers, "taille d'équipe") : null,
        game: videogame
          ? (cleanName(videogame.displayName, "jeu") ?? cleanName(videogame.name, "jeu"))
          : null,
      };
    }),
  };
}

export function eventSummary(event: RawEvent): ConnectorEventSummary {
  return {
    reference: event.slug ?? "",
    externalId: event.id,
    name: event.name ?? "(sans nom)",
    game: event.game,
    participants: event.numEntrants,
    startsAt: iso(event.startAt),
    url: startggPublicUrl(event.slug),
  };
}

/** Types de phase start.gg pris en charge → format de la plateforme. */
export const PHASE_FORMATS: Readonly<Record<string, ImportedStageFormat>> = {
  SINGLE_ELIMINATION: "single_elimination",
  DOUBLE_ELIMINATION: "double_elimination",
  ROUND_ROBIN: "round_robin",
  SWISS: "swiss",
};

export interface RawPhase {
  id: string;
  name: string | null;
  order: number | null;
  bracketType: string | null;
  format: ImportedStageFormat | null;
}

export function mapPhases(data: Json): { phases: RawPhase[]; setCount: number | null } | null {
  const event = data.event;
  if (event === null || event === undefined) return null;
  if (!isRecord(event)) throw malformed("phases");
  const phases = (readArray(event.phases, "phases") ?? []).map((p) => {
    if (!isRecord(p)) throw malformed("phase");
    const bracketType = typeof p.bracketType === "string" ? p.bracketType : null;
    return {
      id: requireId(p.id, "identifiant de phase"),
      name: cleanName(p.name, "nom de phase"),
      order: readInt(p.phaseOrder, "ordre de phase"),
      bracketType,
      format: bracketType ? (PHASE_FORMATS[bracketType] ?? null) : null,
    };
  });
  const sets = isRecord(event.sets) && isRecord(event.sets.pageInfo) ? event.sets.pageInfo : null;
  return { phases, setCount: sets ? readInt(sets.total, "nombre de sets") : null };
}

export interface RawGroup {
  id: string;
  label: string;
}

export function mapGroups(nodes: unknown[]): RawGroup[] {
  return nodes.map((g, index) => {
    if (!isRecord(g)) throw malformed("groupe de phase");
    return {
      id: requireId(g.id, "identifiant de groupe"),
      label: cleanName(g.displayIdentifier, "nom de groupe") ?? String(index + 1),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Inscrits, sets, classement
// ---------------------------------------------------------------------------------------------

export interface RawEntrant {
  id: string;
  name: string | null;
  seed: number | null;
  /** Tête de série par phase (identifiant de phase → rang). */
  phaseSeeds: Map<string, number>;
}

export function mapEntrants(nodes: unknown[], warnings: Warnings): RawEntrant[] {
  return nodes.map((n) => {
    if (!isRecord(n)) throw malformed("inscrit");
    const phaseSeeds = new Map<string, number>();
    for (const s of readArray(n.seeds, "têtes de série") ?? []) {
      if (!isRecord(s)) throw malformed("tête de série");
      const phaseId = isRecord(s.phase) ? readId(s.phase.id, "phase d'une tête de série") : null;
      const seedNum = readInt(s.seedNum, "tête de série");
      if (phaseId !== null && seedNum !== null) phaseSeeds.set(phaseId, seedNum);
    }
    return {
      id: requireId(n.id, "identifiant d'inscrit"),
      name: cleanName(n.name, "nom d'inscrit", warnings),
      seed: readInt(n.initialSeedNum, "tête de série"),
      phaseSeeds,
    };
  });
}

export interface RawSlot {
  prereqType: string | null;
  prereqId: string | null;
  prereqPlacement: number | null;
  entrantId: string | null;
  score: number | null;
}

export interface RawGame {
  number: number | null;
  winnerId: string | null;
  scores: [number | null, number | null];
  map: string | null;
  /** Personnage choisi, par identifiant d'inscrit. */
  characters: Map<string, string>;
}

export interface RawSet {
  id: string;
  round: number | null;
  state: number | null;
  winnerId: string | null;
  totalGames: number | null;
  startAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  groupId: string | null;
  slots: RawSlot[];
  games: RawGame[];
}

function readScore(value: unknown): number | null {
  if (!isRecord(value) || !isRecord(value.stats) || !isRecord(value.stats.score)) return null;
  const score = value.stats.score.value;
  if (score === null || score === undefined) return null;
  if (typeof score !== "number" || !Number.isFinite(score)) throw malformed("score");
  return score;
}

export function mapSet(node: unknown): RawSet {
  if (!isRecord(node)) throw malformed("set");
  const slots = (readArray(node.slots, "emplacements") ?? []).map((s): RawSlot => {
    if (!isRecord(s)) throw malformed("emplacement");
    return {
      prereqType: typeof s.prereqType === "string" ? s.prereqType : null,
      prereqId: readId(s.prereqId, "origine d'un emplacement"),
      prereqPlacement: readInt(s.prereqPlacement, "origine d'un emplacement"),
      entrantId: isRecord(s.entrant) ? readId(s.entrant.id, "inscrit d'un emplacement") : null,
      score: readScore(s.standing),
    };
  });
  const games = (readArray(node.games, "manches") ?? []).map((g): RawGame => {
    if (!isRecord(g)) throw malformed("manche");
    const characters = new Map<string, string>();
    for (const sel of readArray(g.selections, "sélections") ?? []) {
      if (!isRecord(sel) || sel.selectionType !== "CHARACTER") continue;
      const entrantId = isRecord(sel.entrant) ? readId(sel.entrant.id, "sélection") : null;
      const name = isRecord(sel.character) ? cleanName(sel.character.name, "personnage") : null;
      if (entrantId !== null && name !== null && !characters.has(entrantId)) {
        characters.set(entrantId, name);
      }
    }
    const score = (v: unknown) => {
      if (v === null || v === undefined) return null;
      if (typeof v !== "number" || !Number.isFinite(v)) throw malformed("score de manche");
      return v;
    };
    return {
      number: readInt(g.orderNum, "numéro de manche"),
      winnerId: readId(g.winnerId, "vainqueur de manche"),
      scores: [score(g.entrant1Score), score(g.entrant2Score)],
      map: isRecord(g.stage) ? cleanName(g.stage.name, "carte") : null,
      characters,
    };
  });
  return {
    id: requireId(node.id, "identifiant de set"),
    round: readInt(node.round, "tour"),
    state: readInt(node.state, "état du set"),
    winnerId: readId(node.winnerId, "vainqueur"),
    totalGames: readInt(node.totalGames, "nombre de manches"),
    startAt: readDate(node.startAt, "date du set"),
    startedAt: readDate(node.startedAt, "début du set"),
    completedAt: readDate(node.completedAt, "fin du set"),
    groupId: isRecord(node.phaseGroup) ? readId(node.phaseGroup.id, "groupe du set") : null,
    slots,
    games,
  };
}

export function mapStandings(nodes: unknown[]): ImportedStanding[] {
  return nodes.flatMap((n) => {
    if (!isRecord(n)) throw malformed("classement");
    const placement = readInt(n.placement, "place");
    const ref = isRecord(n.entrant) ? readId(n.entrant.id, "inscrit classé") : null;
    return placement !== null && ref !== null ? [{ participantRef: ref, placement }] : [];
  });
}

// ---------------------------------------------------------------------------------------------
// Construction du modèle normalisé
// ---------------------------------------------------------------------------------------------

/** État d'un set (ActivityState de start.gg) → statut de la plateforme. */
function statusOf(set: RawSet, warnings: Warnings): ImportedMatchStatus {
  const dq = set.slots.some((s) => s.score !== null && s.score < 0);
  switch (set.state) {
    case 3:
      if (set.winnerId === null) {
        warnings.add(
          "winner_missing",
          "Set terminé sans vainqueur à la source : il reste fermé aux pronostics, sans résultat.",
        );
        return "live";
      }
      return dq ? "forfeit" : "done";
    case 2:
      return "live";
    case 6:
      return set.startedAt ? "live" : "called";
    case 1:
    case 4:
    case 7:
      return set.startedAt ? "live" : "scheduled";
    default:
      warnings.add("state_unknown", "État de set inconnu : traité comme « à venir ».");
      return set.startedAt ? "live" : "scheduled";
  }
}

/** Côté du bracket de chaque set d'un groupe à élimination ; null si non pris en charge. */
function eliminationSides(
  format: ImportedStageFormat,
  sets: RawSet[],
): Map<string, ImportedBracketSide | "reset"> {
  const byId = new Map(sets.map((s) => [s.id, s]));
  const sides = new Map<string, ImportedBracketSide | "reset">();
  const feeders = (s: RawSet) =>
    s.slots.flatMap((slot) =>
      slot.prereqType === "set" && slot.prereqId !== null && byId.has(slot.prereqId)
        ? [byId.get(slot.prereqId)!]
        : [],
    );
  for (const s of sets) sides.set(s.id, (s.round ?? 0) < 0 ? "losers" : "winners");
  if (format === "double_elimination") {
    // Grande finale : set positif alimenté par un set des perdants ; reset : alimenté par la GF
    for (const s of sets) {
      if ((s.round ?? 0) > 0 && feeders(s).some((f) => (f.round ?? 0) < 0)) {
        sides.set(s.id, "grand_final");
      }
    }
    for (const s of sets) {
      if (
        sides.get(s.id) === "winners" &&
        feeders(s).some((f) => sides.get(f.id) === "grand_final")
      ) {
        sides.set(s.id, "reset");
      }
    }
  }
  return sides;
}

interface NumberedGroup {
  /** Identifiant de set → tour et numéro dans le groupe (avant décalage entre groupes). */
  refs: Map<string, { round: number; number: number }>;
  sides: Map<string, ImportedBracketSide | null>;
  winnersRoundCount: number | null;
}

class StructureError extends Error {}

/**
 * Tours et numéros d'un groupe à élimination, dans la numérotation de la plateforme
 * (docs/tournament-formats.md) : gagnants 1..k, perdants k+1..3k−2, grande finale 3k−1, reset 3k.
 * Dans un tour, le match n reçoit les matchs 2n−1 et 2n du tour précédent du même côté, comme
 * dans l'arbre généré par le moteur : les numéros se déduisent des liens, du haut vers le bas.
 */
function numberElimination(format: ImportedStageFormat, sets: RawSet[]): NumberedGroup {
  const sides = eliminationSides(format, sets);
  const sideOf = (s: RawSet) => sides.get(s.id)!;
  const winners = sets.filter((s) => sideOf(s) === "winners");
  const winnerRounds = [...new Set(winners.map((s) => s.round ?? 0))].sort((a, b) => a - b);
  const k = Math.max(1, winnerRounds.length);
  const losersRounds = [
    ...new Set(sets.filter((s) => sideOf(s) === "losers").map((s) => Math.abs(s.round ?? 0))),
  ].sort((a, b) => a - b);
  if (format === "double_elimination" && losersRounds.length > 2 * (k - 1)) {
    throw new StructureError("trop de tours dans le bracket des perdants");
  }
  const roundOf = (s: RawSet): number => {
    switch (sideOf(s)) {
      case "winners":
        return winnerRounds.indexOf(s.round ?? 0) + 1;
      case "losers":
        return k + losersRounds.indexOf(Math.abs(s.round ?? 0)) + 1;
      case "grand_final":
        return 3 * k - 1;
      case "reset":
        return 3 * k;
    }
  };
  const sideName = (s: RawSet): ImportedBracketSide =>
    sideOf(s) === "reset" ? "grand_final" : (sideOf(s) as ImportedBracketSide);

  const byId = new Map(sets.map((s) => [s.id, s]));
  const byRound = new Map<number, RawSet[]>();
  for (const s of sets) byRound.set(roundOf(s), [...(byRound.get(roundOf(s)) ?? []), s]);
  const numbers = new Map<string, number>();
  const next = new Map<number, number>();
  const assign = (s: RawSet) => {
    if (numbers.has(s.id)) return;
    const round = roundOf(s);
    const n = (next.get(round) ?? 0) + 1;
    next.set(round, n);
    numbers.set(s.id, n);
  };
  const byIdOrder = (a: RawSet, b: RawSet) =>
    a.id.length - b.id.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

  for (const round of [...byRound.keys()].sort((a, b) => b - a)) {
    const inRound = byRound.get(round)!;
    // Sets que rien n'a numérotés (sommet d'un côté) : par identifiant
    for (const s of [...inRound].sort(byIdOrder)) if (!numbers.has(s.id)) assign(s);
    for (const s of [...inRound].sort((a, b) => numbers.get(a.id)! - numbers.get(b.id)!)) {
      for (const slot of s.slots) {
        const feeder = slot.prereqType === "set" && slot.prereqId ? byId.get(slot.prereqId) : null;
        if (feeder && sideName(feeder) === sideName(s) && sideOf(s) !== "reset") assign(feeder);
      }
    }
  }
  const refs = new Map(sets.map((s) => [s.id, { round: roundOf(s), number: numbers.get(s.id)! }]));
  return {
    refs,
    sides: new Map(sets.map((s) => [s.id, format === "single_elimination" ? null : sideName(s)])),
    winnersRoundCount: k,
  };
}

/** Poules et ronde suisse : tour de la source (normalisé à partir de 1), numéros par identifiant. */
function numberRounds(sets: RawSet[]): NumberedGroup {
  const rounds = [...new Set(sets.map((s) => s.round ?? 0))].sort((a, b) => a - b);
  const next = new Map<number, number>();
  const refs = new Map<string, { round: number; number: number }>();
  const ordered = [...sets].sort(
    (a, b) => a.id.length - b.id.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  for (const s of ordered) {
    const round = rounds.indexOf(s.round ?? 0) + 1;
    const n = (next.get(round) ?? 0) + 1;
    next.set(round, n);
    refs.set(s.id, { round, number: n });
  }
  return { refs, sides: new Map(sets.map((s) => [s.id, null])), winnersRoundCount: null };
}

export interface EventPayload {
  tournament: RawTournament;
  event: RawEvent;
  phases: RawPhase[];
  groupsByPhase: Map<string, RawGroup[]>;
  entrants: RawEntrant[];
  sets: RawSet[];
  standings: ImportedStanding[];
  /** Avertissements déjà émis pendant la lecture. */
  warnings: Warnings;
}

/** Assemble le modèle normalisé d'un événement (fonction pure). */
export function buildImportedTournament(payload: EventPayload): ImportedTournament {
  const { tournament, event, warnings } = payload;
  const missing = (field: string) =>
    warnings.add("field_missing", `Donnée absente à la source : ${field}.`);

  // Participants : nom public et tête de série, rien d'autre
  const participants: ImportedParticipant[] = [];
  const entrantById = new Map<string, RawEntrant>();
  for (const e of payload.entrants) {
    if (entrantById.has(e.id)) continue;
    entrantById.set(e.id, e);
    if (e.name === null) missing("nom d'un inscrit");
    participants.push({
      externalId: e.id,
      name: e.name ?? `Participant ${participants.length + 1}`,
      seed: e.seed,
    });
  }

  // Statistiques : choix bornés
  const characters = new Set<string>();
  const maps = new Set<string>();
  const keep = (set: Set<string>, value: string | null, label: string): string | null => {
    if (value === null) return null;
    if (set.has(value)) return value;
    if (set.size >= MAX_STAT_CHOICES) {
      warnings.add(
        "stat_choices_capped",
        `Plus de ${MAX_STAT_CHOICES} ${label} différents : les suivants ne sont pas importés.`,
      );
      return null;
    }
    set.add(value);
    return value;
  };

  const phases = [...payload.phases].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.id < b.id ? -1 : 1),
  );
  const phaseOfGroup = new Map<string, RawPhase>();
  for (const phase of phases) {
    for (const g of payload.groupsByPhase.get(phase.id) ?? []) phaseOfGroup.set(g.id, phase);
  }
  const setsByGroup = new Map<string, RawSet[]>();
  for (const s of payload.sets) {
    const phase = s.groupId !== null ? phaseOfGroup.get(s.groupId) : undefined;
    if (!phase) {
      warnings.add("set_orphan", "Set rattaché à aucune phase connue : ignoré.");
      continue;
    }
    if (phase.format === null) continue; // phase ignorée (avertissement émis plus bas)
    setsByGroup.set(s.groupId!, [...(setsByGroup.get(s.groupId!) ?? []), s]);
  }

  const stages: ImportedStage[] = [];
  for (const phase of phases) {
    const phaseName = phase.name ?? `Phase ${phase.order ?? stages.length + 1}`;
    if (phase.format === null) {
      warnings.add(
        "phase_unsupported",
        `Phase « ${phaseName} » ignorée : format ${phase.bracketType ?? "inconnu"} non pris ` +
          "en charge (élimination simple ou double, poules et ronde suisse le sont).",
      );
      continue;
    }
    const groups = payload.groupsByPhase.get(phase.id) ?? [];
    if (groups.length === 0) {
      warnings.add(
        "phase_empty",
        `Phase « ${phaseName} » sans aucun groupe : aucun match importé.`,
      );
    }
    const stage: ImportedStage = {
      externalId: phase.id,
      name: phaseName,
      order: stages.length + 1,
      format: phase.format,
      winnersRoundCount: null,
      groups: [],
      matches: [],
    };
    const offsets = new Map<number, number>();
    for (const group of groups) {
      const sets = setsByGroup.get(group.id) ?? [];
      let numbered: NumberedGroup;
      try {
        numbered =
          phase.format === "single_elimination" || phase.format === "double_elimination"
            ? numberElimination(phase.format, sets)
            : numberRounds(sets);
      } catch (error) {
        if (!(error instanceof StructureError)) throw error;
        warnings.add(
          "group_unsupported",
          `Groupe ${group.label} de la phase « ${phaseName} » ignoré : structure d'arbre non ` +
            `reconnue (${error.message}).`,
        );
        continue;
      }
      if (numbered.winnersRoundCount !== null) {
        stage.winnersRoundCount = Math.max(
          stage.winnersRoundCount ?? 0,
          numbered.winnersRoundCount,
        );
      }
      // Plusieurs groupes dans une phase : numéros décalés tour par tour (unicité tour + numéro)
      const groupOffsets = new Map(offsets);
      const refOf = (setId: string) => {
        const r = numbered.refs.get(setId)!;
        return { round: r.round, number: r.number + (groupOffsets.get(r.round) ?? 0) };
      };
      for (const setId of numbered.refs.keys()) {
        const r = refOf(setId);
        offsets.set(r.round, Math.max(offsets.get(r.round) ?? 0, r.number));
      }

      const setById = new Map(sets.map((s) => [s.id, s]));
      const members = new Set<string>();
      for (const s of sets) {
        stage.matches.push(
          buildMatch(s, {
            phase,
            group,
            ref: refOf(s.id),
            side: numbered.sides.get(s.id) ?? null,
            refOf: (id) => (setById.has(id) ? refOf(id) : null),
            sideOf: (id) => numbered.sides.get(id) ?? null,
            entrantById,
            warnings,
            keepCharacter: (v) => keep(characters, v, "personnages"),
            keepMap: (v) => keep(maps, v, "cartes"),
            members,
          }),
        );
      }
      stage.groups.push({
        externalId: group.id,
        label: group.label,
        participantRefs: [...members].sort(),
      });
    }
    stage.matches.sort((a, b) => a.round - b.round || a.number - b.number);
    stages.push(stage);
  }

  if (tournament.name === null) missing("nom du tournoi");
  if (event.name === null) missing("nom de l'événement");
  if (event.game === null) missing("jeu");
  if (event.startAt === null && tournament.startAt === null) missing("date de début");
  if (tournament.isOnline === null) missing("lieu (en ligne ou présentiel)");
  if (event.slug === null) missing("lien public de l'événement");
  if (payload.standings.length === 0) missing("classement final (pas encore disponible)");
  if (event.type !== 1 && event.teamSize === null) missing("taille des équipes");

  return {
    source: "STARTGG",
    externalId: event.id,
    sourceSlug: event.slug,
    tournamentName: tournament.name ?? "Tournoi start.gg",
    eventName: event.name ?? "Événement",
    game: { name: event.game, characters: [...characters].sort(), maps: [...maps].sort() },
    startsAt: event.startAt ?? tournament.startAt,
    endsAt: tournament.endAt,
    location: tournament.isOnline === null ? null : tournament.isOnline ? "ONLINE" : "ONSITE",
    teamSize: event.type === 1 ? 1 : event.teamSize,
    stages,
    participants,
    standings: payload.standings.filter((s) => entrantById.has(s.participantRef)),
    warnings: warnings.all(),
  };
}

interface MatchContext {
  phase: RawPhase;
  group: RawGroup;
  ref: { round: number; number: number };
  side: ImportedBracketSide | null;
  refOf: (setId: string) => { round: number; number: number } | null;
  sideOf: (setId: string) => ImportedBracketSide | null;
  entrantById: Map<string, RawEntrant>;
  warnings: Warnings;
  keepCharacter: (value: string | null) => string | null;
  keepMap: (value: string | null) => string | null;
  members: Set<string>;
}

function buildMatch(set: RawSet, ctx: MatchContext): ImportedMatch {
  const { warnings } = ctx;
  const status = statusOf(set, warnings);
  const raw = rawSlots(set);
  if (set.slots.length > 2) {
    warnings.add(
      "slots_extra",
      "Set à plus de deux emplacements : seuls les deux premiers sont gardés.",
    );
  }
  const known = (id: string | null) => (id !== null && ctx.entrantById.has(id) ? id : null);
  const slots = raw.map((slot) => {
    const participantRef = known(slot.entrantId);
    if (slot.entrantId !== null && participantRef === null) {
      warnings.add("entrant_unknown", "Emplacement d'un inscrit inconnu : laissé vide.");
    }
    if (participantRef) ctx.members.add(participantRef);
    const from = slot.prereqType === "set" && slot.prereqId ? ctx.refOf(slot.prereqId) : null;
    let fromResult: "winner" | "loser" | null = null;
    if (from) {
      const feederSide = ctx.sideOf(slot.prereqId!);
      if (ctx.side === "grand_final" && feederSide === "grand_final") {
        fromResult = null; // reset : reprend les deux finalistes, comme dans le moteur
      } else if (slot.prereqPlacement === 2) {
        fromResult = "loser";
      } else if (slot.prereqPlacement === 1) {
        fromResult = "winner";
      } else {
        // Placement non fourni : un set des gagnants qui alimente les perdants y envoie son perdant
        fromResult = feederSide === "winners" && ctx.side === "losers" ? "loser" : "winner";
      }
    }
    return {
      participantRef,
      seed: participantRef
        ? (ctx.entrantById.get(participantRef)!.phaseSeeds.get(ctx.phase.id) ?? null)
        : null,
      isBye: slot.prereqType === "bye",
      from,
      fromResult,
    };
  }) as ImportedMatch["slots"];

  const outcome = setOutcome(set, status, raw, [slots[0].participantRef, slots[1].participantRef], {
    known,
    warnings,
    keepCharacter: ctx.keepCharacter,
    keepMap: ctx.keepMap,
  });

  return {
    externalId: set.id,
    groupRef: ctx.group.id,
    round: ctx.ref.round,
    number: ctx.ref.number,
    bracket: ctx.side,
    bestOf: outcome.bestOf,
    status,
    scheduledAt: set.startAt,
    startedAt: outcome.startedAt,
    slots,
    winnerRef: outcome.winnerRef,
    gamesWon: outcome.gamesWon,
    games: outcome.games,
  };
}

interface OutcomeContext {
  known: (id: string | null) => string | null;
  warnings: Warnings;
  keepCharacter: (value: string | null) => string | null;
  keepMap: (value: string | null) => string | null;
}

interface SetOutcome {
  bestOf: number;
  startedAt: Date | null;
  winnerRef: string | null;
  gamesWon: [number, number] | null;
  games: ImportedMatchGame[];
}

/**
 * Résultat d'un set (manches, vainqueur, score, format) : partagé par l'import et la passe
 * légère de la synchronisation (#57), pour qu'un set soit lu de la même façon par les deux.
 */
function setOutcome(
  set: RawSet,
  status: ImportedMatchStatus,
  raw: RawSlot[],
  refs: [string | null, string | null],
  ctx: OutcomeContext,
): SetOutcome {
  const { known, warnings } = ctx;
  const slotOfEntrant = (id: string | null): 0 | 1 | null =>
    id === null ? null : refs[0] === id ? 0 : refs[1] === id ? 1 : null;

  // Manches : scores, personnages par emplacement, carte
  const games: ImportedMatchGame[] = [];
  set.games.forEach((g, index) => {
    let winnerSlot = slotOfEntrant(g.winnerId);
    const [a, b] = g.scores;
    if (winnerSlot === null && a !== null && b !== null && a !== b) winnerSlot = a > b ? 0 : 1;
    if (winnerSlot === null) {
      warnings.add("game_winner_missing", "Manche sans vainqueur identifiable : ignorée.");
      return;
    }
    let scores: [number, number];
    if (a !== null && b !== null) scores = [a, b];
    else {
      warnings.add(
        "game_scores_missing",
        "Scores de manche absents : 1-0 noté pour le vainqueur de la manche.",
      );
      scores = winnerSlot === 0 ? [1, 0] : [0, 1];
    }
    const stats: Record<string, string> = {};
    refs.forEach((ref, i) => {
      const character = ref ? ctx.keepCharacter(g.characters.get(ref) ?? null) : null;
      if (character !== null) stats[STAT_KEYS.characters[i]!] = character;
    });
    const map = ctx.keepMap(g.map);
    if (map !== null) stats[STAT_KEYS.map] = map;
    games.push({ number: g.number ?? index + 1, scores, winnerSlot, stats });
  });
  games.sort((x, y) => x.number - y.number);
  // Numéros uniques (une source incohérente ne doit pas casser l'unicité en base)
  games.forEach((g, i) => (g.number = i + 1));

  const winnerRef = status === "done" || status === "forfeit" ? known(set.winnerId) : null;
  let gamesWon: [number, number] | null = null;
  const [s0, s1] = [raw[0]!.score, raw[1]!.score];
  if (s0 !== null && s1 !== null) gamesWon = [Math.max(0, s0), Math.max(0, s1)];
  else if (games.length > 0) {
    gamesWon = [
      games.filter((g) => g.winnerSlot === 0).length,
      games.filter((g) => g.winnerSlot === 1).length,
    ];
  }
  if ((status === "done" || status === "forfeit") && winnerRef === null) {
    warnings.add("winner_unknown", "Vainqueur d'un set terminé introuvable parmi les inscrits.");
  }
  if (status === "done" && gamesWon === null) {
    warnings.add("score_missing", "Score d'un set terminé absent : 1-0 noté pour le vainqueur.");
    gamesWon = slotOfEntrant(winnerRef) === 1 ? [0, 1] : [1, 0];
  }
  const decided = gamesWon ? Math.max(gamesWon[0], gamesWon[1]) : 0;
  const bestOf =
    set.totalGames !== null && set.totalGames >= 1
      ? set.totalGames
      : decided > 0
        ? 2 * decided - 1
        : 1;

  return {
    bestOf,
    startedAt:
      set.startedAt ?? (status === "done" || status === "forfeit" ? set.completedAt : null),
    winnerRef,
    gamesWon: status === "done" || status === "forfeit" ? gamesWon : null,
    games: status === "done" ? games : [],
  };
}

/** Emplacements bruts d'un set, complétés à deux. */
function rawSlots(set: RawSet): RawSlot[] {
  return [0, 1].map(
    (i) =>
      set.slots[i] ?? {
        prereqType: null,
        prereqId: null,
        prereqPlacement: null,
        entrantId: null,
        score: null,
      },
  );
}

/**
 * Passe légère de la synchronisation (#57) : un set modifié, lu sans la structure de sa phase.
 * Les inscrits inconnus (`knownEntrants`) ne sont pas gardés : `unknownEntrant` le signale, et
 * la synchronisation fait alors une passe complète (nouvel inscrit à la source).
 */
export function mapSetUpdate(
  set: RawSet,
  knownEntrants: ReadonlySet<string>,
  warnings: Warnings,
  keepCharacter: (value: string | null) => string | null,
  keepMap: (value: string | null) => string | null,
): ImportedMatchUpdate {
  const status = statusOf(set, warnings);
  const raw = rawSlots(set);
  const known = (id: string | null) => (id !== null && knownEntrants.has(id) ? id : null);
  const refs = raw.map((slot) => known(slot.entrantId)) as [string | null, string | null];
  const unknownEntrant = raw.some(
    (slot) => slot.entrantId !== null && known(slot.entrantId) === null,
  );
  const outcome = setOutcome(set, status, raw, refs, { known, warnings, keepCharacter, keepMap });
  return {
    externalId: set.id,
    groupRef: set.groupId,
    status,
    scheduledAt: set.startAt,
    participantRefs: refs,
    unknownEntrant,
    ...outcome,
  };
}
