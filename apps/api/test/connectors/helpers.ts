/**
 * Aides des tests du connecteur start.gg (#56) : 100 % hors ligne, sur les fixtures synthétiques
 * et le faux transport de #58. Aucun vrai jeton : `fakeToken()` en génère un au hasard à chaque
 * exécution (jamais écrit dans un fichier).
 */
import { randomBytes } from "node:crypto";
import { SecretToken } from "../../src/config";
import {
  SlidingWindowLimiter,
  STARTGG_RATE_LIMIT,
  type RateLimit,
  type Sleeper,
} from "../../src/connectors/rate-limiter";
import { StartggClient, type ClientOptions } from "../../src/connectors/startgg/startgg.client";
import { StartggConnector } from "../../src/connectors/startgg/startgg.connector";
import type {
  StartggRequest,
  StartggResponse,
  StartggTransport,
} from "../../src/connectors/startgg/startgg.transport";
import { FakeClock, FakeStartggTransport } from "../startgg/fake-transport";

/** Tailles de page des fixtures de #58 (le faux transport fait une correspondance exacte). */
export const FIXTURE_PAGE_SIZES: ClientOptions["pageSizes"] = {
  sets: 8,
  entrants: 16,
  standings: 16,
  phaseGroups: 10,
};

export const EVENT_REFERENCE = "tournament/tournoi-exemple/event/simple-1c1";

/** Faux jeton aléatoire, différent à chaque exécution. */
export function fakeToken(): string {
  return `faux-jeton-de-test-${randomBytes(16).toString("hex")}`;
}

export const fakeSecret = () => new SecretToken(fakeToken());

/** Attente virtuelle : fait avancer l'horloge simulée et note chaque délai. */
export class FakeSleeper implements Sleeper {
  readonly waits: number[] = [];

  constructor(private readonly clock: FakeClock) {}

  async sleep(ms: number): Promise<void> {
    this.waits.push(ms);
    this.clock.advance(ms);
  }
}

/**
 * Transport qui transforme le corps d'une opération (champs ajoutés à la main, fixture
 * modifiée) avant de le rendre au client. Le faux transport sous-jacent reste hors ligne.
 */
export class TransformingTransport implements StartggTransport {
  readonly requests: StartggRequest[] = [];
  /** Réponse fabriquée par le test à la place de la fixture (null : fixture normale). */
  intercept: ((request: StartggRequest) => StartggResponse | null) | null = null;

  constructor(
    readonly inner: StartggTransport,
    public transforms: Partial<Record<string, (body: unknown) => unknown>> = {},
  ) {}

  async execute(request: StartggRequest): Promise<StartggResponse> {
    this.requests.push(request);
    const forged = this.intercept?.(request) ?? null;
    if (forged) return forged;
    const response = await this.inner.execute(request);
    const transform = this.transforms[request.operationName];
    return transform ? { ...response, body: transform(structuredClone(response.body)) } : response;
  }
}

export interface Harness {
  clock: FakeClock;
  sleeper: FakeSleeper;
  fake: FakeStartggTransport;
  transport: TransformingTransport;
  limiter: SlidingWindowLimiter;
  client: StartggClient;
  connector: StartggConnector;
}

export function harness(
  transforms: Partial<Record<string, (body: unknown) => unknown>> = {},
  rate: RateLimit = STARTGG_RATE_LIMIT,
): Harness {
  const clock = new FakeClock();
  const sleeper = new FakeSleeper(clock);
  const fake = new FakeStartggTransport({ clock });
  const transport = new TransformingTransport(fake, transforms);
  const limiter = new SlidingWindowLimiter(rate, clock, sleeper);
  const client = new StartggClient(transport, limiter, sleeper, { pageSizes: FIXTURE_PAGE_SIZES });
  return {
    clock,
    sleeper,
    fake,
    transport,
    limiter,
    client,
    connector: new StartggConnector(client),
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Parcourt un JSON et applique `visit` à chaque objet (pour injecter des champs à la main). */
export function everyObject(value: unknown, visit: (o: Record<string, unknown>) => void): unknown {
  if (Array.isArray(value)) value.forEach((v) => everyObject(v, visit));
  else if (isRecord(value)) {
    visit(value);
    Object.values(value).forEach((v) => everyObject(v, visit));
  }
  return value;
}

/** Données personnelles FICTIVES ajoutées à la main pour vérifier qu'elles ne sont jamais gardées. */
export const INJECTED_PII = {
  email: "personne.fictive@example.test",
  gamerTag: "PseudoSecretFictif",
  firstName: "PrénomFictif",
  lastName: "NomFictif",
  avatar: "https://images.example.test/avatar-fictif.png",
  twitter: "@compte_fictif",
  city: "VilleFictiveSecrète",
};

export function injectPii(body: unknown): unknown {
  // Cibles relevées d'abord : les objets ajoutés ne sont pas reparcourus
  const targets: Record<string, unknown>[] = [];
  everyObject(body, (o) => {
    if ("id" in o) targets.push(o);
  });
  for (const o of targets) {
    {
      o.user = {
        id: 4242,
        email: INJECTED_PII.email,
        name: `${INJECTED_PII.firstName} ${INJECTED_PII.lastName}`,
        images: [{ url: INJECTED_PII.avatar }],
        authorizations: [{ externalUsername: INJECTED_PII.twitter }],
        location: { city: INJECTED_PII.city },
      };
      o.participants = [{ id: 4243, gamerTag: INJECTED_PII.gamerTag, email: INJECTED_PII.email }];
      o.contactInfo = INJECTED_PII.email;
    }
  }
  return body;
}

/** Chaînes de `INJECTED_PII` trouvées dans une valeur sérialisée. */
export function leakedPii(value: unknown): string[] {
  const text = JSON.stringify(value);
  return Object.values(INJECTED_PII).filter((pii) => text.includes(pii));
}
