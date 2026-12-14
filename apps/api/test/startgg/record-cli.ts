/**
 * Point d'entrée : enregistre une vraie réponse start.gg en fixture nettoyée (facultatif).
 *
 *   export STARTGG_API_TOKEN=…   # dans le terminal seulement, jamais dans un fichier commité
 *   pnpm --filter @lislestart/api startgg:record <opération> <fichier.json> '<variables JSON>' <AAAA-MM-JJ> [description]
 *
 * Le jeton est lu uniquement dans STARTGG_API_TOKEN. La date d'enregistrement est passée en argument
 * (jamais lue sur l'horloge) pour que le manifeste reste reproductible.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isStartggOperation } from "./queries";
import { recordFixture, TOKEN_ENV } from "./record";

const USAGE =
  "Usage : startgg:record <opération> <fichier.json> '<variables JSON>' <AAAA-MM-JJ> [description]";

async function main(argv: string[]): Promise<void> {
  const [operationName, file, variablesJson, date, ...description] = argv;
  if (!operationName || !file || !variablesJson || !date) throw new Error(USAGE);
  if (!isStartggOperation(operationName)) {
    throw new Error(`Opération inconnue « ${operationName} » : voir test/startgg/queries.ts.`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Date invalide « ${date} ». ${USAGE}`);
  const variables = JSON.parse(variablesJson) as Record<string, unknown>;

  await recordFixture({
    token: process.env[TOKEN_ENV],
    operationName,
    variables,
    file,
    description: description.join(" ") || `Réponse enregistrée de ${operationName}.`,
    recordedAt: `${date}T00:00:00.000Z`,
    fetch,
    readFile: (path) => readFileSync(path, "utf8"),
    writeFile: (path, content) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    },
    log: (message) => console.info(message),
  });
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
