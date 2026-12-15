import type { Metadata } from "next";
import { cookies } from "next/headers";
import { SiteShell } from "@/components/site/site-shell";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { parsePrefs, PREFS_COOKIE, type Prefs } from "@/lib/prefs";
import { savePrefs } from "./actions";

export const metadata: Metadata = { title: "Paramètres · Seedline" };

interface Option<K extends keyof Prefs> {
  value: Prefs[K];
  label: string;
  hint: string;
}

const GROUPS: { [K in keyof Prefs]: { legend: string; options: Option<K>[] } } = {
  theme: {
    legend: "Thème",
    options: [
      {
        value: "dark",
        label: "Sombre",
        hint: "Le thème d'origine, conseillé pour les écrans projetés.",
      },
      { value: "light", label: "Clair", hint: "Fond clair, plus lisible en pleine lumière." },
    ],
  },
  font: {
    legend: "Police du texte",
    options: [
      {
        value: "default",
        label: "Standard",
        hint: "Manrope et Barlow Condensed (charte Seedline).",
      },
      {
        value: "dys",
        label: "Lisible pour la dyslexie",
        hint: "OpenDyslexic : lettres lestées en bas pour éviter les inversions.",
      },
    ],
  },
  text: {
    legend: "Taille du texte",
    options: [
      { value: "md", label: "Normale", hint: "Taille d'origine." },
      { value: "lg", label: "Grande", hint: "Tout le texte agrandi d'un huitième." },
    ],
  },
};

function Choices<K extends keyof Prefs>({ name, current }: { name: K; current: Prefs[K] }) {
  const { legend, options } = GROUPS[name];
  return (
    <fieldset className="flex flex-col gap-3 rounded-card border border-line bg-surface px-6 py-5">
      <legend className="float-left mb-1 w-full type-headline text-fg">{legend}</legend>
      {options.map((option) => (
        // Ligne entière cliquable ; la sélection se lit au point du bouton radio et à la bordure
        <label
          key={option.value}
          className="flex min-h-12 cursor-pointer items-start gap-3 rounded-control border border-line px-4 py-3 has-checked:border-2 has-checked:border-lime-line"
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            defaultChecked={current === option.value}
            className="mt-1 size-4.5 shrink-0 accent-lime"
            aria-describedby={`${name}-${option.value}-hint`}
          />
          <span className="flex flex-col">
            <span className="type-body-m-strong text-fg">{option.label}</span>
            <span id={`${name}-${option.value}-hint`} className="type-caption text-fg-muted">
              {option.hint}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

type Props = { searchParams: Promise<{ enregistre?: string }> };

/** Préférences d'affichage : thème, police adaptée à la dyslexie, taille du texte. */
export default async function SettingsPage({ searchParams }: Props) {
  const prefs = parsePrefs((await cookies()).get(PREFS_COOKIE)?.value);
  const saved = (await searchParams).enregistre === "1";
  return (
    <SiteShell>
      <div className="flex flex-col gap-1">
        <h1 className="type-display-xl text-fg">Paramètres</h1>
        <p className="type-body-m text-fg-muted">
          Adapte l&apos;affichage à tes besoins. Ces réglages restent sur cet appareil, compte ou
          pas.
        </p>
      </div>
      <form action={savePrefs} className="flex max-w-3xl flex-col gap-5">
        <Choices name="theme" current={prefs.theme} />
        <Choices name="font" current={prefs.font} />
        <Choices name="text" current={prefs.text} />
        <div className="flex flex-wrap items-center gap-4">
          <Button type="submit" variant="primary">
            Enregistrer
          </Button>
          <p role="status" className="flex items-center gap-1.5 type-body-s text-lime-text">
            {saved && (
              <>
                <Icon name="check" size={16} />
                Paramètres enregistrés.
              </>
            )}
          </p>
        </div>
      </form>
    </SiteShell>
  );
}
