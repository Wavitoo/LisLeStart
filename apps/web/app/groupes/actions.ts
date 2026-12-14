"use server";

import { revalidatePath } from "next/cache";
import type { GroupResult } from "@/lib/api/groups-api";
import { getGroupsApi } from "@/lib/api/server";

/* Relais vers l'API avec la session (cookie HttpOnly) ; la validation qui fait foi est côté API. */

export async function createGroup(name: string): Promise<GroupResult> {
  const result = await (await getGroupsApi()).create(name);
  if (result.ok) revalidatePath("/groupes");
  return result;
}

export async function joinGroup(code: string): Promise<GroupResult> {
  const result = await (await getGroupsApi()).join(code);
  if (result.ok) revalidatePath("/groupes");
  return result;
}
