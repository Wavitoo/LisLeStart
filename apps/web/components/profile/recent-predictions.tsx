import type { RecentPrediction } from "@lislestart/shared";
import { Chip } from "@/components/ui/chip";
import { TintedIcon } from "@/components/ui/icon";

/** Carte « Derniers pronostics » de la maquette : état en icône + mot (Juste, Faux). */
export function RecentPredictions({ predictions }: { predictions: RecentPrediction[] }) {
  return (
    <section
      aria-labelledby="derniers-pronostics"
      className="flex flex-col gap-1 rounded-card border border-line bg-surface px-6 py-5.5"
    >
      <h2 id="derniers-pronostics" className="type-headline text-fg">
        Derniers pronostics
      </h2>
      <ul>
        {predictions.map((prediction) => (
          <li key={prediction.matchId} className="flex items-center gap-2.5 py-2">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate type-body-s text-fg">{prediction.matchName}</span>
              <span className="truncate type-caption text-fg-muted">
                Mon choix : {prediction.pick}
              </span>
            </span>
            <Chip
              variant={prediction.correct ? "success" : "alert"}
              icon={
                <TintedIcon name={prediction.correct ? "check" : "x"} size={16} className="block" />
              }
              className="shrink-0"
            >
              {prediction.correct ? "Juste" : "Faux"}
            </Chip>
          </li>
        ))}
      </ul>
    </section>
  );
}
