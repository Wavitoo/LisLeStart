"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { prefsFromForm, PREFS_COOKIE, serializePrefs } from "@/lib/prefs";

/** Enregistre les préférences d'affichage (formulaire natif : marche aussi sans JavaScript). */
export async function savePrefs(form: FormData) {
  (await cookies()).set(PREFS_COOKIE, serializePrefs(prefsFromForm(form)), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 365 * 24 * 3600,
  });
  redirect("/parametres?enregistre=1");
}
