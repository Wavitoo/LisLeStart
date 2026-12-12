"use server";

import { revalidatePath } from "next/cache";
import { getProfileApi } from "@/lib/api/server";

export type TitleFormState =
  { status: "idle" } | { status: "saved" } | { status: "error"; message: string };

/** Titre affiché : l'API vérifie que le badge est obtenu ; chaîne vide = aucun titre. */
export async function chooseTitle(_: TitleFormState, formData: FormData): Promise<TitleFormState> {
  const value = formData.get("badgeId");
  if (typeof value !== "string") {
    return { status: "error", message: "Choisis un titre dans la liste, ou « Aucun titre »." };
  }
  const result = await (await getProfileApi()).setTitle(value === "" ? null : value);
  if (!result.ok) return { status: "error", message: result.message };
  revalidatePath("/profil");
  return { status: "saved" };
}
