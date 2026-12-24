import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type BrowserContext } from "@playwright/test";

export const API_URL = process.env.E2E_API_URL ?? "http://localhost:4000";
const FILE = join(__dirname, ".auth/sessions.json");

/** Comptes fictifs créés par les tests (aucune donnée réelle). */
const account = (key: string, displayName: string, role: "player" | "spectator") => ({
  key,
  email: `e2e-${key}@example.test`,
  displayName,
  role,
});
export const PLAYERS = [1, 2, 3].map((n) => account(`joueur${n}`, `E2E Joueur ${n}`, "player"));
export const PLAYER_4 = account("joueur4", "E2E Joueur 4", "player");
/** Spectateur : pronostique sans participer. */
export const FAN = account("fan", "E2E Spectateur", "spectator");
const ACCOUNTS = [...PLAYERS, PLAYER_4, FAN];
// Mot de passe d'un compte de test local, pas un secret
export const PLAYER_PASSWORD = "e2e-compte-fictif-local";

export type Sessions = Record<string, string>;

const sidOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => /^sid=([^;]+)/.exec(c)?.[1])
    .find(Boolean);

/** Limites de débit de l'API (5 connexions, 10 inscriptions par minute et par IP) : sur 429, on attend la fenêtre suivante, une fois. */
async function send(path: string, init: RequestInit): Promise<Response> {
  const res = await fetch(`${API_URL}${path}`, init);
  if (res.status !== 429) return res;
  const wait = Number(res.headers.get("retry-after")) || 61;
  await new Promise((r) => setTimeout(r, (wait + 1) * 1000));
  return fetch(`${API_URL}${path}`, init);
}

const post = (path: string, body: object) =>
  send(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function stillValid(sid: string): Promise<boolean> {
  const res = await fetch(`${API_URL}/auth/me`, { headers: { cookie: `sid=${sid}` } });
  return res.ok;
}

async function login(email: string, password: string, register?: object): Promise<string> {
  let res = await post("/auth/login", { email, password });
  if (res.status === 401 && register) res = await post("/auth/register", register);
  const sid = res.ok ? sidOf(res) : undefined;
  if (!sid) throw new Error(`Connexion impossible pour ${email} : HTTP ${res.status}`);
  return sid;
}

/** Sessions valides (admin + joueurs), réutilisées d'un lancement à l'autre. */
export async function ensureSessions(): Promise<Sessions> {
  const health = await fetch(`${API_URL}/health`).catch(() => null);
  if (!health?.ok)
    throw new Error(
      `API injoignable sur ${API_URL} : lance-la (pnpm --filter @lislestart/api dev).`,
    );
  const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD)
    throw new Error("ADMIN_EMAIL et ADMIN_PASSWORD manquent (.env à la racine).");

  // Lecture directe, sans test d'existence préalable (pas de fenêtre entre test et lecture)
  let cached: Sessions = {};
  try {
    cached = JSON.parse(readFileSync(FILE, "utf8")) as Sessions;
  } catch {
    // Premier lancement ou fichier illisible : on se reconnecte
  }
  const sessions: Sessions = {};
  const keep = async (key: string, open: () => Promise<string>) => {
    const sid = cached[key];
    sessions[key] = sid && (await stillValid(sid)) ? sid : await open();
  };
  await keep("admin", () => login(ADMIN_EMAIL, ADMIN_PASSWORD));
  for (const p of ACCOUNTS) {
    await keep(p.key, () =>
      login(p.email, PLAYER_PASSWORD, {
        email: p.email,
        password: PLAYER_PASSWORD,
        displayName: p.displayName,
        role: p.role,
      }),
    );
  }
  mkdirSync(join(__dirname, ".auth"), { recursive: true });
  writeFileSync(FILE, JSON.stringify(sessions));
  return sessions;
}

export function readSessions(): Sessions {
  return JSON.parse(readFileSync(FILE, "utf8"));
}

/** Appel direct à l'API avec la session `who`. */
export async function api<T = unknown>(
  who: string,
  method: string,
  path: string,
  body?: object,
): Promise<T> {
  const res = await send(path, {
    method,
    headers: {
      cookie: `sid=${readSessions()[who]}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  expect(res.ok, `${method} ${path} → ${res.status} ${text}`).toBe(true);
  return (text ? JSON.parse(text) : null) as T;
}

/** Le navigateur porte la session : le serveur Next la relaie à l'API. */
export async function signInAs(context: BrowserContext, who: string) {
  await context.addCookies([
    { name: "sid", value: readSessions()[who]!, domain: "localhost", path: "/" },
  ]);
}
