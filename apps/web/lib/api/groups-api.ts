import type { AuthUser, FriendGroup, LeaderboardResponse } from "@lislestart/shared";
import { MESSAGES, MOCK_SPECTATOR_ID } from "./auth-api";
import { PublicApiError } from "./public-api";
import { apiFetch } from "./forward";

/** Résultat d'une création ou d'une adhésion : `message` s'affiche sous le champ. */
export type GroupResult = { ok: true; group: FriendGroup } | { ok: false; message: string };

/** Groupes d'amis de l'utilisateur connecté (toutes les routes demandent une session). */
export interface GroupsApi {
  mine(): Promise<FriendGroup[]>;
  create(name: string): Promise<GroupResult>;
  /** `code` : code d'invitation ou lien collé, normalisé par l'API. */
  join(code: string): Promise<GroupResult>;
  /** PublicApiError 403 si je ne suis pas membre, 404 si le groupe n'existe pas. */
  leaderboard(groupId: string): Promise<LeaderboardResponse>;
}

/** Les refus attendus (400, 404) portent un message en français de l'API, plus précis que le nôtre. */
function failure(status: number, body: unknown): GroupResult {
  if (status === 401) return { ok: false, message: "Ta session a expiré : reconnecte-toi." };
  if (status === 429) return { ok: false, message: MESSAGES.tooMany };
  const b = body as { message?: unknown; errors?: { message?: unknown }[] } | null;
  const detail = b?.errors?.[0]?.message ?? b?.message;
  if ((status === 400 || status === 404) && typeof detail === "string") {
    return { ok: false, message: detail };
  }
  return { ok: false, message: "Le serveur n'a pas pu enregistrer : réessaie dans un instant." };
}

export function createHttpGroupsApi(baseUrl: string, sessionCookie: string | null): GroupsApi {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (sessionCookie) headers.cookie = sessionCookie;

  async function get<T>(path: string): Promise<T> {
    let response: Response;
    try {
      response = await apiFetch(`${baseUrl}${path}`, { headers, cache: "no-store" });
    } catch {
      throw new PublicApiError(null);
    }
    if (!response.ok) throw new PublicApiError(response.status);
    return (await response.json()) as T;
  }

  async function post(path: string, payload: object): Promise<GroupResult> {
    let response: Response;
    try {
      response = await apiFetch(`${baseUrl}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        cache: "no-store",
      });
    } catch {
      return { ok: false, message: MESSAGES.network };
    }
    const body: unknown = await response.json().catch(() => null);
    return response.ok ? { ok: true, group: body as FriendGroup } : failure(response.status, body);
  }

  return {
    mine: () => get("/me/groups"),
    create: (name) => post("/groups", { name }),
    join: (code) => post("/groups/join", { code }),
    leaderboard: (id) => get(`/leaderboards?scope=group&id=${encodeURIComponent(id)}`),
  };
}

interface MockGroup {
  group: FriendGroup;
  members: { userId: string; displayName: string; points: number }[];
}

const holder = globalThis as { __seedlineMockGroups?: MockGroup[] };

/** Groupes de démonstration, partagés entre requêtes du serveur de dev (comme l'auth simulée). */
function mockStore(): MockGroup[] {
  return (holder.__seedlineMockGroups ??= [
    {
      group: { id: "lan-du-jeudi", name: "LAN du jeudi", memberCount: 4, inviteCode: "JEUD-7K2M" },
      members: [
        { userId: "mila", displayName: "Mila.K", points: 1185 },
        { userId: MOCK_SPECTATOR_ID, displayName: "Pacôme", points: 1090 },
        { userId: "zero", displayName: "zéro_tilt", points: 1040 },
        { userId: "yuna", displayName: "Yuna", points: 980 },
      ],
    },
    {
      group: { id: "babyfoot", name: "Babyfoot du midi", memberCount: 2, inviteCode: "BABY-F7MD" },
      members: [
        { userId: "mila", displayName: "Mila.K", points: 410 },
        { userId: "nova", displayName: "Nova", points: 380 },
      ],
    },
  ]);
}

/** API simulée : même comportement que l'API (code insensible à la casse, réservé aux membres). */
export function createMockGroupsApi(me: AuthUser | null): GroupsApi {
  const store = mockStore();
  const isMine = (g: MockGroup) => !!me && g.members.some((m) => m.userId === me.id);
  const view = (g: MockGroup): FriendGroup => ({ ...g.group, memberCount: g.members.length });
  const needSession = { ok: false, message: "Ta session a expiré : reconnecte-toi." } as const;

  return {
    async mine() {
      if (!me) throw new PublicApiError(401);
      return store.filter(isMine).map(view);
    },
    async create(name) {
      if (!me) return needSession;
      const id = `groupe-${store.length + 1}`;
      const code = `DEMO-${String(store.length + 1).padStart(4, "2")}`;
      const g: MockGroup = {
        group: { id, name: name.trim(), memberCount: 1, inviteCode: code },
        members: [{ userId: me.id, displayName: me.displayName, points: 0 }],
      };
      store.push(g);
      return { ok: true, group: view(g) };
    },
    async join(code) {
      if (!me) return needSession;
      const wanted = code
        .split(/[/=]/)
        .pop()
        ?.toUpperCase()
        .replace(/[^A-Z0-9]/g, "");
      const g = store.find((s) => s.group.inviteCode.replace("-", "") === wanted);
      if (!g) return { ok: false, message: "Aucun groupe ne correspond à ce code." };
      if (!isMine(g)) g.members.push({ userId: me.id, displayName: me.displayName, points: 0 });
      return { ok: true, group: view(g) };
    },
    async leaderboard(id) {
      const g = store.find((s) => s.group.id === id);
      if (!g) throw new PublicApiError(404);
      if (!isMine(g)) throw new PublicApiError(403);
      const sorted = [...g.members].sort((a, b) => b.points - a.points);
      const entries = sorted.map((m, i) => ({ ...m, rank: i + 1 }));
      return {
        scope: "group",
        title: g.group.name,
        entries: entries.slice(0, 10),
        me: entries.find((e) => e.userId === me?.id) ?? null,
        participantCount: entries.length,
      };
    },
  };
}
