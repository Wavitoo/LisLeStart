/*
 * Appels du serveur Next vers l'API. Tous les visiteurs du web passent par ce serveur : sans relais,
 * l'API les verrait sous une seule IP et leur imposerait une seule limite de débit. Avec
 * WEB_PROXY_SECRET (le même des deux côtés), chaque appel porte l'IP du visiteur ; l'API ne la
 * croit qu'avec ce secret.
 */

export const WEB_SECRET_HEADER = "x-seedline-web-secret";
export const CLIENT_IP_HEADER = "x-seedline-client-ip";

/**
 * IP du visiteur : dernière entrée de X-Forwarded-For, la seule ajoutée par le proxy de
 * l'hébergeur (les précédentes viennent du client et se falsifient).
 * shortcut: suppose un seul proxy devant Next (Render) ; avec un CDN en plus, prendre l'avant-dernière.
 */
export function clientIpOf(headers: Headers): string | null {
  const last = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  return last || headers.get("x-real-ip")?.trim() || null;
}

async function relayHeaders(): Promise<Record<string, string> | null> {
  const secret = process.env.WEB_PROXY_SECRET;
  if (!secret) return null;
  try {
    const { headers } = await import("next/headers");
    const ip = clientIpOf(await headers());
    return ip ? { [WEB_SECRET_HEADER]: secret, [CLIENT_IP_HEADER]: ip } : null;
  } catch {
    return null; // hors d'une requête (build, tâche) : pas de visiteur à relayer
  }
}

/** `fetch` vers l'API, avec l'IP du visiteur relayée quand le relais est configuré. */
export async function apiFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const headers = { ...(init.headers as Record<string, string> | undefined) };
  // Fastify refuse un content-type JSON sans corps (accepter, liste d'attente, déconnexion…)
  if (init.body == null) delete headers["content-type"];
  return fetch(url, { ...init, headers: { ...headers, ...(await relayHeaders()) } });
}
