"use client";

import type { FriendGroup } from "@lislestart/shared";
import * as Dialog from "@radix-ui/react-dialog";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { createGroup, joinGroup } from "@/app/groupes/actions";
import { Button } from "@/components/ui/button";
import { controlClass, Field } from "@/components/ui/field";
import { Icon, TintedIcon } from "@/components/ui/icon";
import type { GroupResult } from "@/lib/api/groups-api";

/** Lien qui ouvre la fenêtre « Rejoindre » déjà remplie. */
export const invitePath = (code: string) => `/groupes?code=${encodeURIComponent(code)}`;

/** Lien d'invitation et code, avec un bouton Copier dont l'effet est annoncé (role=status). */
export function InviteLink({ code }: { code: string }) {
  const [origin, setOrigin] = useState("");
  const [copied, setCopied] = useState(false);
  // L'origine n'existe que dans le navigateur : rendu serveur avec le seul chemin
  useEffect(() => setOrigin(window.location.origin), []);
  const link = `${origin}${invitePath(code)}`;

  async function copy() {
    await navigator.clipboard.writeText(link);
    setCopied(true);
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 rounded-control border border-line-strong bg-night py-1.5 pr-1.5 pl-3">
        <TintedIcon name="link" size={16} className="text-fg-muted" />
        <span className="min-w-0 flex-1 break-all type-mono-s text-fg-secondary">{link}</span>
        <button
          type="button"
          onClick={copy}
          className={
            copied
              ? "flex min-h-11 items-center gap-1.5 rounded-nav bg-lime-soft px-3 type-body-s text-lime-text"
              : "flex min-h-11 items-center gap-1.5 rounded-nav bg-raised px-3 type-body-s text-fg hover:bg-line"
          }
        >
          <TintedIcon name={copied ? "check" : "copy"} size={14} />
          {copied ? "Copié" : "Copier le lien"}
        </button>
      </div>
      <span role="status" className="sr-only">
        {copied ? "Lien d'invitation copié." : ""}
      </span>
      <p className="flex items-center gap-2">
        <span className="type-body-s text-fg-muted">Ou le code</span>
        <span className="font-mono text-xl font-bold text-lime-text">{code}</span>
      </p>
    </div>
  );
}

function GroupDialog({
  trigger,
  title,
  description,
  open,
  onOpenChange,
  children,
}: {
  trigger: ReactNode;
  title: string;
  description: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-night/80" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 flex max-h-[90vh] w-[calc(100vw-2rem)] max-w-120 -translate-x-1/2 -translate-y-1/2 flex-col gap-5 overflow-y-auto rounded-card border border-line bg-surface px-8 pt-6 pb-7 shadow-[0_24px_64px_-8px_#05081459]">
          <div className="flex items-start gap-3">
            <div className="flex flex-1 flex-col gap-1">
              <Dialog.Title className="type-display-s text-fg">{title}</Dialog.Title>
              <Dialog.Description className="type-body-s text-fg-muted">
                {description}
              </Dialog.Description>
            </div>
            <Dialog.Close
              aria-label="Fermer"
              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-raised hover:bg-line"
            >
              <Icon name="x" size={14} />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Champ unique envoyé à une action serveur ; l'erreur de l'API s'affiche sous le champ. */
function useSubmit(action: (value: string) => Promise<GroupResult>) {
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  async function submit(value: string): Promise<FriendGroup | null> {
    setPending(true);
    const result = await action(value).catch((): GroupResult => ({
      ok: false,
      message: "Le serveur ne répond pas : réessaie.",
    }));
    setPending(false);
    setError(result.ok ? undefined : result.message);
    return result.ok ? result.group : null;
  }
  return { error, setError, pending, submit };
}

export function CreateGroupDialog({ trigger }: { trigger: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [created, setCreated] = useState<FriendGroup | null>(null);
  const { error, setError, pending, submit } = useSubmit(createGroup);

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      setName("");
      setCreated(null);
      setError(undefined);
    }
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return setError("Donne un nom au groupe, par exemple « LAN du jeudi ».");
    setCreated(await submit(name));
  }

  if (created) {
    return (
      <GroupDialog
        trigger={trigger}
        open={open}
        onOpenChange={onOpenChange}
        title="Groupe créé"
        description="Partage ce lien ou ce code. Chaque invité arrive directement dans le groupe."
      >
        <p
          role="status"
          className="flex items-center gap-2.5 rounded-control bg-lime-soft px-3.5 py-3 type-body-m-strong text-lime-text"
        >
          <TintedIcon name="check" size={18} />« {created.name} » est prêt.
        </p>
        <InviteLink code={created.inviteCode} />
        <Link
          href={`/groupes/${created.id}`}
          className="flex h-12 items-center justify-center rounded-control bg-lime px-5.5 type-label text-on-accent"
        >
          Voir le groupe
        </Link>
      </GroupDialog>
    );
  }

  return (
    <GroupDialog
      trigger={trigger}
      open={open}
      onOpenChange={onOpenChange}
      title="Créer un groupe"
      description="Ton groupe a son propre classement. Il est privé : on le rejoint seulement sur invitation."
    >
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-5">
        <Field
          id="group-name"
          label="Nom du groupe"
          hint="40 caractères max. Visible par les membres."
          error={error}
        >
          {(a11y) => (
            <input
              {...a11y}
              value={name}
              maxLength={40}
              autoComplete="off"
              onChange={(e) => setName(e.target.value)}
              className={controlClass}
            />
          )}
        </Field>
        <div className="flex gap-3">
          <Dialog.Close asChild>
            <Button variant="secondary">Annuler</Button>
          </Dialog.Close>
          <Button
            type="submit"
            variant="primary"
            loading={pending}
            loadingLabel="Création…"
            className="flex-1"
          >
            Créer le groupe
          </Button>
        </div>
      </form>
    </GroupDialog>
  );
}

/** `initialCode` : code du lien d'invitation ouvert, la fenêtre s'ouvre alors toute seule. */
export function JoinGroupDialog({
  trigger,
  initialCode = "",
}: {
  trigger: ReactNode;
  initialCode?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(initialCode !== "");
  const [code, setCode] = useState(initialCode);
  const { error, setError, pending, submit } = useSubmit(joinGroup);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!code.trim()) return setError("Colle le lien reçu ou tape le code, par exemple K7PM-Q2XD.");
    const group = await submit(code);
    if (group) router.push(`/groupes/${group.id}`);
  }

  return (
    <GroupDialog
      trigger={trigger}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setError(undefined);
      }}
      title="Rejoindre un groupe"
      description="Colle le lien reçu ou tape le code. Les majuscules ne comptent pas."
    >
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-5">
        <Field id="group-code" label="Code ou lien" error={error}>
          {(a11y) => (
            <input
              {...a11y}
              value={code}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setCode(e.target.value)}
              className={controlClass}
            />
          )}
        </Field>
        <div className="flex gap-3">
          <Dialog.Close asChild>
            <Button variant="secondary">Annuler</Button>
          </Dialog.Close>
          <Button
            type="submit"
            variant="primary"
            loading={pending}
            loadingLabel="Vérification…"
            className="flex-1"
          >
            Rejoindre
          </Button>
        </div>
      </form>
    </GroupDialog>
  );
}
