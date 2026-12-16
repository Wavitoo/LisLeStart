import type { RegistrationModeName } from "./registrations.schemas";

/**
 * Règles pures des inscriptions (#30) : fenêtre et état affiché. L'heure vient toujours de
 * l'horloge du serveur (Clock), jamais du client.
 */

export const REGISTRATION_STATES = [
  "closed",
  "not_yet_open",
  "open",
  "full",
  "ended",
  "frozen",
] as const;

/**
 * - closed : mode fermé, ou tournoi importé (lecture seule) ;
 * - not_yet_open / ended : hors de la fenêtre de dates ;
 * - open : demandes acceptées, places libres ;
 * - full : demandes acceptées, mais toutes les places sont prises (nouvelles demandes en attente) ;
 * - frozen : matchs générés, inscriptions figées (forfait : issue #45).
 */
export type RegistrationState = (typeof REGISTRATION_STATES)[number];

export interface RegistrationWindow {
  mode: RegistrationModeName;
  opensAt: Date | null;
  closesAt: Date | null;
}

export type WindowCheck = "ok" | "closed" | "not_yet_open" | "ended";

/** Fenêtre ouverte : mode différent de « closed » et opensAt ≤ now < closesAt (bornes nulles = sans limite). */
export function checkWindow(window: RegistrationWindow, now: Date): WindowCheck {
  if (window.mode === "closed") return "closed";
  if (window.opensAt && now.getTime() < window.opensAt.getTime()) return "not_yet_open";
  if (window.closesAt && now.getTime() >= window.closesAt.getTime()) return "ended";
  return "ok";
}

export interface StateInput extends RegistrationWindow {
  imported: boolean;
  generated: boolean;
  capacity: number;
  accepted: number;
}

export function registrationState(input: StateInput, now: Date): RegistrationState {
  if (input.imported) return "closed";
  if (input.generated) return "frozen";
  const window = checkWindow(input, now);
  if (window !== "ok") return window;
  return input.accepted >= input.capacity ? "full" : "open";
}

/** Places libres, jamais négatif. */
export const freePlaces = (capacity: number, accepted: number) => Math.max(0, capacity - accepted);
