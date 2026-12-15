/**
 * Préférences d'affichage (thème, police, taille du texte), gardées dans un cookie lisible par le
 * serveur : la page arrive déjà avec le bon rendu, sans flash, même sans JavaScript.
 */
export const PREFS_COOKIE = "seedline-prefs";

export interface Prefs {
  theme: "dark" | "light";
  font: "default" | "dys";
  text: "md" | "lg";
}

export const DEFAULT_PREFS: Prefs = { theme: "dark", font: "default", text: "md" };

const ALLOWED: { [K in keyof Prefs]: readonly Prefs[K][] } = {
  theme: ["dark", "light"],
  font: ["default", "dys"],
  text: ["md", "lg"],
};

function pick<K extends keyof Prefs>(key: K, value: unknown): Prefs[K] {
  return (ALLOWED[key] as readonly unknown[]).includes(value)
    ? (value as Prefs[K])
    : DEFAULT_PREFS[key];
}

/** Valeur du cookie (« theme=light&font=dys&text=lg ») → préférences ; toute valeur inconnue est ignorée. */
export function parsePrefs(raw: string | undefined | null): Prefs {
  const params = new URLSearchParams(raw ?? "");
  return {
    theme: pick("theme", params.get("theme")),
    font: pick("font", params.get("font")),
    text: pick("text", params.get("text")),
  };
}

export function serializePrefs(prefs: Prefs): string {
  return new URLSearchParams({ ...prefs }).toString();
}

/** Formulaire de la page Paramètres → préférences validées. */
export function prefsFromForm(form: FormData): Prefs {
  return {
    theme: pick("theme", form.get("theme")),
    font: pick("font", form.get("font")),
    text: pick("text", form.get("text")),
  };
}
