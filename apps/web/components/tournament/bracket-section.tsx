import type { BracketStage } from "@lislestart/shared";
import { Heading, type HeadingLevel } from "@/components/ui/heading";
import type { TournamentPredictions } from "@/lib/api/predictions-api";
import { isEliminationFormat } from "@/lib/tournament/format";
import { Bracket } from "./bracket";
import { BracketPicker } from "./bracket-picker";
import { BracketTable } from "./bracket-table";
import { BracketViews } from "./bracket-views";
import { FfaView, PathView, RoundRobinView } from "./format-views";
import { GraphicPicker, type ViewKind } from "./graphic-picker";
import { EmptyState, SectionError, TournamentSection, type SectionData } from "./section";
import { TOURNAMENT_SECTIONS } from "./section-nav";

/** Vue native de chaque format ; les trois autres restent au choix de l'utilisateur. */
const DEFAULT_VIEW: Record<BracketStage["format"], ViewKind> = {
  single_elimination: "arbre",
  double_elimination: "arbre",
  round_robin: "grille",
  swiss: "parcours",
  free_for_all: "manches",
};

/** Les quatre graphiques d'une étape, tous lus dans ses tours et matchs. */
function stageViews(
  stage: BracketStage,
  predictions?: TournamentPredictions,
): Record<ViewKind, React.ReactNode> {
  return {
    arbre: <Bracket stage={stage} level={3} predictions={predictions} />,
    grille: <RoundRobinView stage={stage} level={3} />,
    parcours: <PathView stage={stage} level={3} />,
    manches: <FfaView stage={stage} level={3} />,
  };
}

/** Les étapes en arbre ; plusieurs étapes à élimination ont chacune leur titre de niveau 3. */
function Stages({
  stages,
  render,
}: {
  stages: BracketStage[];
  render: (stage: BracketStage, level: HeadingLevel) => React.ReactNode;
}) {
  if (stages.length === 1 && stages[0]) return <>{render(stages[0], 3)}</>;
  return (
    <div className="flex flex-col gap-8">
      {stages.map((stage) => (
        <div key={stage.id} className="flex flex-col gap-4">
          <Heading level={3} className="type-heading text-fg">
            {stage.name}
          </Heading>
          {render(stage, 4)}
        </div>
      ))}
    </div>
  );
}

export function BracketSection({
  result,
  predictions,
}: {
  result: SectionData<BracketStage[]>;
  predictions?: TournamentPredictions;
}) {
  let content: React.ReactNode;
  if (!result.ok) {
    content = <SectionError what="l'arbre" />;
  } else {
    // Étapes affichables : un arbre à élimination, ou au moins un match publié (poules, suisse, FFA)
    const shown = result.data.filter(
      (stage) =>
        isEliminationFormat(stage.format) || stage.rounds.some((round) => round.matches.length > 0),
    );
    if (shown.length === 0) {
      content = (
        <EmptyState>
          {result.data.length > 0 ? (
            <>
              Ce tournoi se joue sans arbre à élimination : les résultats sont dans le{" "}
              <a
                href={`#${TOURNAMENT_SECTIONS.standings.id}`}
                className="text-lime-text underline underline-offset-2"
              >
                classement
              </a>
              .
            </>
          ) : (
            "L'arbre sera publié à la clôture des inscriptions."
          )}
        </EmptyState>
      );
    } else {
      const predictable = shown.filter((stage) => stage.format === "single_elimination");
      content = (
        <BracketViews
          tree={
            <GraphicPicker
              stages={shown.map((stage) => ({
                id: stage.id,
                name: stage.name,
                defaultView: DEFAULT_VIEW[stage.format] ?? "arbre",
              }))}
              initialStageId={
                // La phase en cours : la première qui a encore un match à jouer
                (
                  shown.find((stage) =>
                    stage.rounds.some((round) => round.matches.some((m) => m.status !== "done")),
                  ) ?? shown.at(-1)
                )?.id
              }
              views={Object.fromEntries(
                shown.map((stage) => [stage.id, stageViews(stage, predictions)]),
              )}
            />
          }
          list={
            <Stages
              stages={shown}
              render={(stage, level) =>
                // Une manche FFA a plus de deux participants : ses cartes classées sont déjà une liste
                stage.format === "free_for_all" ? (
                  <FfaView stage={stage} level={level} />
                ) : (
                  <BracketTable stage={stage} level={level} predictions={predictions} />
                )
              }
            />
          }
          predict={
            predictable.length > 0 && (
              <Stages
                stages={predictable}
                render={(stage, level) => (
                  <BracketPicker
                    stage={stage}
                    level={level}
                    tournamentId={predictions?.tournamentId ?? ""}
                    saved={predictions?.brackets?.[stage.id]}
                  />
                )}
              />
            )
          }
        />
      );
    }
  }

  return <TournamentSection section="bracket">{content}</TournamentSection>;
}
