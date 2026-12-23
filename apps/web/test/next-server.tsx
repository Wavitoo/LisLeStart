import type { ReactNode } from "react";
import { vi } from "vitest";
import {
  createMockAuthApi,
  MOCK_ADMIN_CREDENTIALS,
  MOCK_SPECTATOR_CREDENTIALS,
  SESSION_COOKIE,
} from "@/lib/api/auth-api";

/*
 * Rendu des pages serveur de Next dans Vitest, avec l'API simulée (API_MOCK=true) : seuls
 * next/headers, next/navigation et next/cache sont remplacés. Dans chaque fichier de test :
 *
 *   vi.mock("next/headers", async () => (await import("@/test/next-server")).headersModule);
 *   vi.mock("next/navigation", async () => (await import("@/test/next-server")).navigationModule);
 *   vi.mock("next/cache", async () => (await import("@/test/next-server")).cacheModule);
 */

process.env.API_MOCK = "true";

/** Cookies de la « requête » en cours, lus et écrits par cookies(). */
export const jar = new Map<string, string>();

export const headersModule = {
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    has: (name: string) => jar.has(name),
    set: (name: string | { name: string; value: string }, value?: string) =>
      typeof name === "string" ? jar.set(name, value ?? "") : jar.set(name.name, name.value),
    delete: (name: string) => jar.delete(name),
  }),
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }),
};

export class RedirectError extends Error {
  constructor(readonly url: string) {
    super(`redirect:${url}`);
  }
}
export class NotFoundError extends Error {
  constructor() {
    super("notFound");
  }
}

export const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() };
export const navigationModule = {
  redirect: (url: string) => {
    throw new RedirectError(url);
  },
  permanentRedirect: (url: string) => {
    throw new RedirectError(url);
  },
  notFound: () => {
    throw new NotFoundError();
  },
  useRouter: () => router,
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
};

export const cacheModule = { revalidatePath: vi.fn(), revalidateTag: vi.fn() };

/** Ouvre une session simulée (ou aucune) : les pages la liront dans le cookie. */
export async function loginAs(role: "admin" | "spectator" | null) {
  jar.delete(SESSION_COOKIE);
  if (!role) return;
  const result = await createMockAuthApi().login(
    role === "admin" ? MOCK_ADMIN_CREDENTIALS : MOCK_SPECTATOR_CREDENTIALS,
    { clientIp: null },
  );
  if (!result.ok) throw new Error(result.message);
  jar.set(SESSION_COOKIE, result.session.id);
}

/** Rend un élément (composants async compris) comme le serveur, puis le place dans le document. */
export async function renderServer(node: ReactNode): Promise<HTMLElement> {
  const { renderToReadableStream } = await import("react-dom/server.edge");
  const stream = await renderToReadableStream(node, {
    onError: (error) => {
      throw error;
    },
  });
  await stream.allReady;
  document.body.innerHTML = await new Response(stream).text();
  return document.body;
}

// Chaque page type ses propres paramètres : on l'appelle avec ceux de l'URL simulée
type PageModule = { default: (props: never) => unknown };

/** Appelle une page App Router avec ses paramètres puis la rend. */
export async function renderPage(
  load: () => Promise<PageModule>,
  params: Record<string, string> = {},
  searchParams: Record<string, string> = {},
): Promise<HTMLElement> {
  const { default: Page } = await load();
  const node = await Page({
    params: Promise.resolve(params),
    searchParams: Promise.resolve(searchParams),
  } as never);
  return renderServer(node as ReactNode);
}
