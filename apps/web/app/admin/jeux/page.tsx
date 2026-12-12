import type { StatKind } from "@lislestart/shared";
import type { Metadata } from "next";
import { addStatistic, createGame } from "@/app/admin/actions";
import { ActionForm } from "@/components/admin/action-form";
import {
  AdminPageHeader,
  AdminPanel,
  DataTable,
  Empty,
  Unavailable,
} from "@/components/admin/admin-page";
import { controlClass, Field } from "@/components/ui/field";
import { getAdminApi } from "@/lib/api/server";
import { cx } from "@/lib/cx";
import { plural } from "@/lib/plural";

export const metadata: Metadata = { title: "Jeux et statistiques · Seedline admin" };

const KIND_LABELS: Record<StatKind, string> = {
  CHOICE: "Choix dans une liste (carte, personnage…)",
  NUMBER: "Nombre (kills, buts…)",
  PLAYER: "Joueur du match (MVP…)",
};

export default async function GamesPage() {
  const games = await (await getAdminApi()).listGames();

  return (
    <div className="flex flex-col gap-6">
      <AdminPageHeader
        title="Jeux et statistiques"
        intro="Les statistiques relevées à chaque manche servent aux Pick'em : une question n'est proposée que si sa statistique est relevée."
      />

      <AdminPanel id="nouveau-jeu" title="Nouveau jeu">
        <ActionForm action={createGame} submitLabel="Créer le jeu" variant="primary">
          <Field id="game-name" label="Nom du jeu" hint="Unique, 80 caractères maximum.">
            {(a11y) => (
              <input
                {...a11y}
                name="name"
                required
                maxLength={80}
                placeholder="Babyfoot"
                className={cx(controlClass, "max-w-md")}
              />
            )}
          </Field>
        </ActionForm>
      </AdminPanel>

      {games === null ? (
        <Unavailable what="les jeux" />
      ) : games.length === 0 ? (
        <Empty>Aucun jeu déclaré : crée le premier ci-dessus.</Empty>
      ) : (
        games.map((game) => (
          <AdminPanel
            key={game.id}
            id={`jeu-${game.id}`}
            title={game.name}
            description={plural(
              game.statistics.length,
              "statistique relevée",
              "statistiques relevées",
            )}
          >
            {game.statistics.length > 0 && (
              <DataTable caption={`Statistiques de ${game.name}`}>
                <thead>
                  <tr>
                    <th scope="col">Libellé</th>
                    <th scope="col">Clé</th>
                    <th scope="col">Type</th>
                    <th scope="col">Valeurs</th>
                  </tr>
                </thead>
                <tbody>
                  {game.statistics.map((stat) => (
                    <tr key={stat.id}>
                      <td>{stat.label}</td>
                      <td className="type-mono-s">{stat.key}</td>
                      <td>{KIND_LABELS[stat.kind]}</td>
                      <td>{stat.choices.length > 0 ? stat.choices.join(", ") : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
            )}

            <details className="rounded-field border border-line-strong p-4">
              <summary className="cursor-pointer type-label text-lime-text">
                Ajouter une statistique<span className="sr-only"> à {game.name}</span>
              </summary>
              <ActionForm
                action={addStatistic}
                hidden={{ gameId: game.id }}
                submitLabel="Ajouter la statistique"
                className="mt-4"
              >
                <div className="grid gap-4 md:grid-cols-3">
                  <Field id={`${game.id}-label`} label="Libellé">
                    {(a11y) => (
                      <input
                        {...a11y}
                        name="label"
                        required
                        maxLength={80}
                        placeholder="Buts marqués"
                        className={controlClass}
                      />
                    )}
                  </Field>
                  <Field
                    id={`${game.id}-key`}
                    label="Clé technique"
                    hint="Minuscules, chiffres et _ (ex. buts_marques)."
                  >
                    {(a11y) => (
                      <input
                        {...a11y}
                        name="key"
                        required
                        pattern="[a-z][a-z0-9_]{1,31}"
                        placeholder="buts"
                        className={cx(controlClass, "type-mono-s")}
                      />
                    )}
                  </Field>
                  <Field id={`${game.id}-kind`} label="Type">
                    {(a11y) => (
                      <select {...a11y} name="kind" className={cx(controlClass, "type-body-m")}>
                        {Object.entries(KIND_LABELS).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                </div>
                <Field
                  id={`${game.id}-choices`}
                  label="Valeurs possibles"
                  hint="Seulement pour un choix dans une liste : une valeur par ligne, au moins 2."
                >
                  {(a11y) => (
                    <textarea
                      {...a11y}
                      name="choices"
                      rows={3}
                      className={cx(controlClass, "h-auto max-w-md py-2")}
                    />
                  )}
                </Field>
              </ActionForm>
            </details>
          </AdminPanel>
        ))
      )}
    </div>
  );
}
