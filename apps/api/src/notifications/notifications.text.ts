/**
 * Textes des notifications (#46), en français, générés côté serveur à partir de la charge utile
 * structurée : le client n'assemble jamais de phrase. Fonctions pures.
 */
import type {
  MatchCalledPayload,
  MatchRescheduledDigestPayload,
  MatchRescheduledPayload,
  NotificationMatchRef,
  NotificationType,
  PickemCancelledPayload,
  PickemResolvedPayload,
} from "@lislestart/shared";

/** Fuseau par défaut d'un tournoi (colonne `Tournament.timezone`). */
export const DEFAULT_TIMEZONE = "Europe/Paris";

/** Identifiant IANA reconnu par le moteur Intl du serveur. */
export function isValidTimeZone(value: string): boolean {
  if (!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(value) && value !== "UTC") return false;
  try {
    new Intl.DateTimeFormat("fr-FR", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** « sam. 23 janv. à 14:30 », dans le fuseau du tournoi ; null sans date. */
export function formatScheduleLabel(date: Date | null, timezone: string): string | null {
  if (!date) return null;
  const zone = isValidTimeZone(timezone) ? timezone : DEFAULT_TIMEZONE;
  const day = new Intl.DateTimeFormat("fr-FR", {
    timeZone: zone,
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(date);
  const time = new Intl.DateTimeFormat("fr-FR", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
  return `${day} à ${time}`;
}

/** Jour calendaire (AAAA-MM-JJ) d'un instant dans le fuseau du tournoi. */
export function localDay(date: Date, timezone: string): string {
  const zone = isValidTimeZone(timezone) ? timezone : DEFAULT_TIMEZONE;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

const against = (ref: NotificationMatchRef) =>
  ref.opponent ? `contre ${ref.opponent}` : "contre un adversaire à déterminer";

const where = (station: string | null) => (station ? ` (${station})` : "");

const when = (label: string | null) => label ?? "horaire à définir";

export interface RenderedNotification {
  title: string;
  body: string;
}

/** Titre et texte d'une notification, à partir de son type et de sa charge utile. */
export function renderNotification(type: NotificationType, payload: unknown): RenderedNotification {
  switch (type) {
    case "MATCH_CALLED": {
      const p = payload as MatchCalledPayload;
      return {
        title: p.reminder ? "Rappel : ton match est appelé" : "Ton match est appelé",
        body:
          `Match ${against(p)}${where(p.stationName)} : présente-toi maintenant` +
          (p.scheduledLabel ? ` (prévu ${p.scheduledLabel}).` : "."),
      };
    }
    case "MATCH_CALL_CANCELLED": {
      const p = payload as NotificationMatchRef;
      return {
        title: "Appel annulé",
        body: `L'appel de ton match ${against(p)} est annulé. Attends le prochain appel.`,
      };
    }
    case "MATCH_RESCHEDULED": {
      const p = payload as MatchRescheduledPayload;
      const moved = p.previousScheduledLabel !== p.scheduledLabel;
      const station = p.previousStationName !== p.stationName;
      const parts = [
        moved ? `nouvel horaire : ${when(p.scheduledLabel)}` : null,
        station ? `poste : ${p.stationName ?? "à définir"}` : null,
      ].filter((x): x is string => x !== null);
      return {
        title: "Ton match a changé",
        body: `Match ${against(p)} : ${parts.join(", ") || "planification mise à jour"}.`,
      };
    }
    case "MATCH_RESCHEDULED_DIGEST": {
      const p = payload as MatchRescheduledDigestPayload;
      const first = p.matches[0];
      return {
        title: "Planning modifié",
        body:
          p.total === 1 && first
            ? `Ton match ${against(first)} : nouvel horaire ${when(first.scheduledLabel)}.`
            : `${p.total} de tes matchs ont un nouvel horaire. Consulte ton planning.`,
      };
    }
    case "PICKEM_CANCELLED": {
      const p = payload as PickemCancelledPayload;
      return {
        title: "Question annulée",
        body: `« ${p.title} » est annulée : ${p.reason} Ta réponse ne compte plus.`,
      };
    }
    case "PICKEM_RESOLVED": {
      const p = payload as PickemResolvedPayload;
      return {
        title: `+${p.points} points au Pick'em`,
        body: `Bonne réponse à « ${p.title} » : tu gagnes ${p.points} points.`,
      };
    }
    default: {
      const unknown: never = type;
      return { title: "Notification", body: String(unknown) };
    }
  }
}
