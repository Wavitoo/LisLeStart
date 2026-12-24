import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

/*
 * IP du client pour la limitation de débit. Deux pièges évités ici :
 * - X-Forwarded-For est écrit en partie par le client : seule la dernière entrée, ajoutée par le
 *   proxy de l'hébergeur, est fiable. On ne fait donc confiance qu'aux `hops` proxys les plus
 *   proches, jamais à tout l'en-tête (`trustProxy: true` retient la première IP, falsifiable).
 * - Le serveur Next appelle l'API pour tous ses visiteurs : sans relais, ils partageraient une
 *   seule IP et donc une seule limite. Il relaie l'IP du visiteur dans un en-tête, accepté
 *   seulement avec le secret partagé WEB_PROXY_SECRET.
 */

export const WEB_SECRET_HEADER = "x-seedline-web-secret";
export const CLIENT_IP_HEADER = "x-seedline-client-ip";

/** TRUST_PROXY : nombre de proxys devant l'API (« true » = 1, celui de l'hébergeur). */
export function trustProxyOption(
  value: string | undefined,
): false | ((address: string, hop: number) => boolean) {
  const raw = (value ?? "").trim().toLowerCase();
  if (raw === "" || raw === "false" || raw === "0") return false;
  const hops = raw === "true" ? 1 : Number(raw);
  if (!Number.isInteger(hops) || hops < 0 || hops > 5) {
    throw new Error(`TRUST_PROXY invalide : « ${value} » (attendu : false, true ou 1 à 5).`);
  }
  // Fastify numérote les sauts depuis la socket : 0 = le proxy connecté à l'API
  return (_address, hop) => hop < hops;
}

/** IP relayée par le serveur Next, ou null si le secret manque, est faux ou si l'IP est invalide. */
export function webClientIp(
  headers: Record<string, string | string[] | undefined>,
  secret: string | null,
): string | null {
  const given = headers[WEB_SECRET_HEADER];
  const ip = headers[CLIENT_IP_HEADER];
  if (!secret || typeof given !== "string" || typeof ip !== "string") return null;
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return isIP(ip.trim()) ? ip.trim() : null;
}
