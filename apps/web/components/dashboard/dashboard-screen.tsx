"use client";

import type { ClientToServerEvents, ServerToClientEvents } from "@lislestart/shared";
import * as Tabs from "@radix-ui/react-tabs";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { io, type Socket } from "socket.io-client";
import { Icon } from "@/components/ui/icon";
import { cx } from "@/lib/cx";

type View = "arbre" | "classement";

const ROTATION_MS = 20_000;
const TOOLBAR_HIDE_MS = 3_000;
// Un résultat déclenche souvent plusieurs événements (match, classement) : un seul rechargement.
const REFRESH_DELAY_MS = 1_000;
// Filet de sécurité si le temps réel ne répond pas (API simulée, coupure réseau).
const POLL_MS = 30_000;

/** Recharge les données du serveur à chaque événement temps réel du tournoi. */
function useLiveRefresh(tournamentId: string) {
  const router = useRouter();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      timer ??= setTimeout(() => {
        timer = null;
        router.refresh();
      }, REFRESH_DELAY_MS);
    };
    const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io(
      process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000",
      { withCredentials: true },
    );
    socket.on("connect", () => {
      socket.emit("subscribe", { type: "tournament", id: tournamentId }, () => {});
      refresh(); // rattrape ce qui a changé pendant une coupure
    });
    socket.on("match:updated", refresh);
    socket.on("standings:updated", refresh);
    const poll = setInterval(() => router.refresh(), POLL_MS);
    return () => {
      if (timer) clearTimeout(timer);
      clearInterval(poll);
      socket.disconnect();
    };
  }, [tournamentId, router]);
}

function toggleFullscreen() {
  const done = document.fullscreenElement
    ? document.exitFullscreen()
    : document.documentElement.requestFullscreen();
  done.catch(() => {}); // refusé par le navigateur (iframe, réglages) : rien à faire
}

const segment =
  "flex h-11 items-center rounded-nav border border-transparent px-4 type-body-m-strong text-fg-muted " +
  "data-[state=active]:border-line-strong data-[state=active]:bg-raised data-[state=active]:text-fg data-[state=active]:shadow-md";
const pill =
  "flex h-12 items-center gap-2.5 rounded-full bg-sidebar pr-4.5 pl-4 type-body-l text-fg";

/**
 * Écran du dashboard : bascule Arbre / Classement (onglets, rotation toutes les 20 s), barre de
 * contrôle qui apparaît au mouvement de souris ou au clavier puis se masque après 3 s,
 * F pour le plein écran, Échap pour quitter. Les annonces lecteur d'écran sont coupées par défaut
 * (écran projeté, maquette « Direct et répartition ») : pas de région aria-live.
 */
export function DashboardScreen({
  tournamentId,
  tournamentName,
  header,
  live,
  bracket,
  standings,
  side,
}: {
  tournamentId: string;
  tournamentName: string;
  header: ReactNode;
  live: ReactNode;
  /** null : pas d'arbre (format sans élimination). */
  bracket: ReactNode | null;
  /** null : pas de classement. */
  standings: ReactNode | null;
  side: ReactNode;
}) {
  const router = useRouter();
  const exitHref = `/tournois/${encodeURIComponent(tournamentId)}`;
  const both = bracket !== null && standings !== null;
  const [view, setView] = useState<View>(bracket !== null ? "arbre" : "classement");
  const [rotate, setRotate] = useState(both);
  const [toolbar, setToolbar] = useState(true);
  const toolbarRef = useRef<HTMLDivElement>(null);

  useLiveRefresh(tournamentId);

  useEffect(() => {
    if (!rotate || !both) return;
    const id = setInterval(
      () => setView((v) => (v === "arbre" ? "classement" : "arbre")),
      ROTATION_MS,
    );
    return () => clearInterval(id);
  }, [rotate, both]);

  // Barre de contrôle : visible au mouvement, masquée après 3 s sauf si le focus y est.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const show = () => {
      setToolbar(true);
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!toolbarRef.current?.contains(document.activeElement)) setToolbar(false);
      }, TOOLBAR_HIDE_MS);
    };
    show();
    const events = ["mousemove", "keydown", "focusin"] as const;
    events.forEach((e) => window.addEventListener(e, show));
    return () => {
      clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, show));
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "f" || event.key === "F") toggleFullscreen();
      // En plein écran, Échap est gardé par le navigateur pour en sortir.
      else if (event.key === "Escape" && !document.fullscreenElement) router.push(exitHref);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, exitHref]);

  return (
    <Tabs.Root
      value={view}
      onValueChange={(v) => setView(v as View)}
      className="flex min-h-dvh flex-col gap-7 px-12 py-11 xl:h-dvh"
    >
      {header}
      <div className="grid min-h-0 flex-1 gap-7 xl:grid-cols-[minmax(0,1fr)_40rem]">
        <div className="flex min-h-0 min-w-0 flex-col gap-7">
          {live}
          {bracket !== null && (
            <Tabs.Content value="arbre" tabIndex={-1} className="flex min-h-0 flex-1 flex-col">
              {bracket}
            </Tabs.Content>
          )}
          {standings !== null && (
            <Tabs.Content value="classement" tabIndex={-1} className="flex min-h-0 flex-1 flex-col">
              {standings}
            </Tabs.Content>
          )}
        </div>
        <div className="flex min-h-0 flex-col gap-7">{side}</div>
      </div>

      <div
        ref={toolbarRef}
        role="toolbar"
        aria-label="Contrôles du dashboard"
        className={cx(
          "fixed bottom-6 left-1/2 flex w-max -translate-x-1/2 items-center gap-4 rounded-full border border-line-strong bg-surface py-3 pr-5 pl-3 shadow-2xl transition-opacity",
          toolbar ? "opacity-100" : "pointer-events-none opacity-0",
        )}
      >
        <Link href={exitHref} className={pill}>
          <Icon name="chevron-left" size={22} />
          Quitter · Échap
        </Link>
        <span aria-hidden="true" className="h-8 w-px bg-line-strong" />
        <p className="px-2 type-body-l whitespace-nowrap text-fg">{tournamentName}</p>
        {both && (
          <>
            <Tabs.List
              aria-label="Affichage"
              className="flex gap-0.5 rounded-control bg-sidebar p-0.75"
            >
              <Tabs.Trigger value="arbre" className={segment}>
                Arbre
              </Tabs.Trigger>
              <Tabs.Trigger value="classement" className={segment}>
                Classement
              </Tabs.Trigger>
            </Tabs.List>
            <span aria-hidden="true" className="h-8 w-px bg-line-strong" />
            <button
              type="button"
              role="switch"
              aria-checked={rotate}
              onClick={() => setRotate((r) => !r)}
              className="flex h-12 items-center gap-2.5 rounded-full type-body-l whitespace-nowrap text-fg-secondary"
            >
              Alterner toutes les 20 s
              <Icon name={rotate ? "switch-on" : "switch-off"} size={46} height={28} />
            </button>
          </>
        )}
        <span aria-hidden="true" className="h-8 w-px bg-line-strong" />
        <button type="button" onClick={toggleFullscreen} className={pill}>
          <Icon name="expand" size={22} />
          Plein écran · F
        </button>
      </div>
    </Tabs.Root>
  );
}
