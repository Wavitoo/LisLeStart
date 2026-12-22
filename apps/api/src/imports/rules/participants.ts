/**
 * Règles d'un import de participants (#47), sans rien lire ni écrire. Chaque erreur reste sur sa
 * ligne ; une ligne refusée ne compte ni dans la capacité ni dans les doublons.
 *
 * - Nom unique dans le tournoi, comparé par sa clé (#31 : sans casse, sans accents, Unicode
 *   normalisé) : doublon dans le fichier ou avec une équipe existante → `duplicate_name`.
 * - Tête de série unique (fichier et équipes existantes), au plus la capacité → `duplicate_seed`,
 *   `invalid_value`.
 * - Référence externe unique (fichier et existantes) → `duplicate_external_ref`.
 * - Capacité (#30) : places occupées (inscriptions acceptées et équipes importées) + lignes
 *   valides ; la première ligne qui dépasse, et les suivantes, sont refusées (`capacity_exceeded`).
 * - Check-in (#32) : `checked_in` sans plage de check-in est ignoré (avertissement) ; avec une
 *   plage, une équipe sans check-in sera listée à la génération (avertissement).
 */
import { teamNameKey, type ImportIssue } from "@lislestart/shared";
import type { ParticipantRow, SourceRow } from "../formats";
import { error, warning, type IssueAt } from "../parse/issues";

export interface ExistingTeam {
  id: string;
  name: string;
  seed: number | null;
  externalId: string | null;
}

export interface ParticipantsContext {
  capacity: number;
  /** Places occupées avant l'import : inscriptions acceptées et équipes importées. */
  occupied: number;
  existing: readonly ExistingTeam[];
  hasCheckIn: boolean;
}

export interface ParticipantsPlan {
  /** Équipes à créer, dans l'ordre du fichier (lignes valides seulement). */
  create: (ParticipantRow & { checkedIn: boolean })[];
  occupiedAfter: number;
}

const at = (row: SourceRow, column: string, jsonField: string): IssueAt =>
  row.path !== null
    ? { path: `${row.path}.${jsonField}`, column: jsonField }
    : { line: row.line, column };

export function checkParticipants(
  rows: SourceRow<ParticipantRow>[],
  ctx: ParticipantsContext,
): ParticipantsPlan {
  const names = new Map<string, string>(); // clé → origine (« existante » ou ligne)
  for (const team of ctx.existing) names.set(teamNameKey(team.name), "existante");
  const seeds = new Set(ctx.existing.flatMap((t) => (t.seed === null ? [] : [t.seed])));
  const refs = new Set(ctx.existing.flatMap((t) => (t.externalId ? [t.externalId] : [])));
  const plan: ParticipantsPlan["create"] = [];
  let occupied = ctx.occupied;

  for (const row of rows) {
    const data = row.data;
    if (!data || row.errors.length > 0) continue;
    const errors: ImportIssue[] = [];
    const key = teamNameKey(data.name);
    const where = (column: string, json: string) => at(row, column, json);

    if (key.length === 0) {
      errors.push(error("required", "Nom : valeur obligatoire.", { ...where("name", "name") }));
    } else if (names.has(key)) {
      const origin = names.get(key)!;
      errors.push(
        error(
          "duplicate_name",
          origin === "existante"
            ? "Ce nom est déjà pris dans ce tournoi (sans tenir compte des majuscules ni des accents)."
            : `Ce nom est déjà utilisé par ${origin} du fichier (sans tenir compte des majuscules ni des accents).`,
          { ...where("name", "name"), value: data.name },
        ),
      );
    }
    if (data.seed !== null) {
      if (data.seed > ctx.capacity) {
        errors.push(
          error(
            "invalid_value",
            `Tête de série ${data.seed} : au plus ${ctx.capacity}, le nombre de places du tournoi.`,
            where("seed", "seed"),
          ),
        );
      } else if (seeds.has(data.seed)) {
        errors.push(
          error(
            "duplicate_seed",
            `Tête de série ${data.seed} déjà attribuée.`,
            where("seed", "seed"),
          ),
        );
      }
    }
    if (data.externalRef !== null && refs.has(data.externalRef)) {
      errors.push(
        error("duplicate_external_ref", "Référence externe déjà utilisée dans ce tournoi.", {
          ...where("external_ref", "externalRef"),
          value: data.externalRef,
        }),
      );
    }
    if (errors.length === 0 && occupied + 1 > ctx.capacity) {
      errors.push(
        error(
          "capacity_exceeded",
          `Capacité dépassée : le tournoi a ${ctx.capacity} places, toutes occupées à cette ligne.`,
          where("name", "name"),
        ),
      );
    }
    if (errors.length > 0) {
      row.errors.push(...errors);
      continue;
    }

    names.set(key, row.line !== null ? `la ligne ${row.line}` : (row.path ?? "une autre ligne"));
    if (data.seed !== null) seeds.add(data.seed);
    if (data.externalRef !== null) refs.add(data.externalRef);
    occupied += 1;
    if (!ctx.hasCheckIn && data.checkedIn !== null) {
      row.warnings.push(
        warning(
          "invalid_value",
          "Ce tournoi n'a pas de check-in : la valeur de checked_in est ignorée.",
          where("checked_in", "checkedIn"),
        ),
      );
    } else if (ctx.hasCheckIn && data.checkedIn !== true) {
      row.warnings.push(
        warning(
          "not_checked_in",
          "Check-in non fait : l'équipe sera signalée à la génération (check-in par " +
            "l'administrateur possible d'ici là).",
          where("checked_in", "checkedIn"),
        ),
      );
    }
    plan.push({ ...data, checkedIn: ctx.hasCheckIn && data.checkedIn === true });
  }
  return { create: plan, occupiedAfter: occupied };
}
