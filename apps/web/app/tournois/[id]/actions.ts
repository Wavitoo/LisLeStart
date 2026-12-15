"use server";

import type {
  BracketPickInput,
  MyBracketPrediction,
  MyPrediction,
  PredictionInput,
} from "@lislestart/shared";
import { revalidatePath } from "next/cache";
import type { WriteResult } from "@/lib/api/predictions-api";
import { getPredictionsApi } from "@/lib/api/server";

/* Relais vers l'API avec la session (cookie HttpOnly) ; verrouillage et validation font foi côté API. */

export async function predictMatch(
  tournamentId: string,
  matchId: string,
  input: PredictionInput,
): Promise<WriteResult<MyPrediction>> {
  const result = await (await getPredictionsApi()).predict(matchId, input);
  if (result.ok) {
    revalidatePath(`/tournois/${tournamentId}`);
    revalidatePath("/pronostics");
  }
  return result;
}

export async function saveBracketPrediction(
  tournamentId: string,
  stageId: string,
  picks: BracketPickInput[],
): Promise<WriteResult<MyBracketPrediction>> {
  const result = await (await getPredictionsApi()).saveBracket(stageId, picks);
  if (result.ok) revalidatePath(`/tournois/${tournamentId}`);
  return result;
}
