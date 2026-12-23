/** Configuration lue une fois au démarrage ; une valeur manquante arrête l'API avec un message clair. */
export interface AppConfig {
  sessionSecret: string;
  redisUrl: string;
  cookie: {
    secure: boolean;
    sameSite: "lax" | "strict" | "none";
  };
  /** Premier administrateur à créer au démarrage, si ADMIN_EMAIL est défini. */
  initialAdmin: { email: string; displayName: string; password: string } | null;
  /** Secret partagé avec le serveur Next pour relayer l'IP de ses visiteurs ; null = pas de relais. */
  webProxySecret: string | null;
}

const SAME_SITE = ["lax", "strict", "none"] as const;

function loadInitialAdmin(env: NodeJS.ProcessEnv): AppConfig["initialAdmin"] {
  const email = env.ADMIN_EMAIL?.trim().toLowerCase();
  if (!email) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error(`ADMIN_EMAIL invalide : « ${email} ».`);
  }
  const password = env.ADMIN_PASSWORD ?? "";
  if (password.length < 12 || password.length > 128) {
    throw new Error(
      "ADMIN_PASSWORD doit faire entre 12 et 128 caractères quand ADMIN_EMAIL est défini.",
    );
  }
  return { email, displayName: env.ADMIN_DISPLAY_NAME?.trim() || "admin", password };
}

function loadWebProxySecret(env: NodeJS.ProcessEnv): string | null {
  const secret = env.WEB_PROXY_SECRET?.trim();
  if (!secret) return null;
  if (secret.length < 32) {
    throw new Error(
      "WEB_PROXY_SECRET trop court (32 caractères minimum) : génère-le avec openssl rand -hex 32",
    );
  }
  return secret;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const sessionSecret = env.SESSION_SECRET ?? "";
  if (sessionSecret.length < 32) {
    throw new Error(
      "SESSION_SECRET manquant ou trop court (32 caractères minimum). Lance scripts/setup.sh ou génère-le avec : openssl rand -hex 32",
    );
  }

  const sameSite = (env.COOKIE_SAME_SITE ?? "lax").toLowerCase();
  if (!SAME_SITE.includes(sameSite as AppConfig["cookie"]["sameSite"])) {
    throw new Error(`COOKIE_SAME_SITE invalide : « ${sameSite} » (attendu : lax, strict ou none).`);
  }

  return {
    sessionSecret,
    redisUrl: env.REDIS_URL ?? "redis://localhost:6379",
    cookie: {
      // SameSite=None impose Secure ; en local (http) le cookie reste non sécurisé
      secure: env.NODE_ENV === "production" || sameSite === "none",
      sameSite: sameSite as AppConfig["cookie"]["sameSite"],
    },
    initialAdmin: loadInitialAdmin(env),
    webProxySecret: loadWebProxySecret(env),
  };
}

export const APP_CONFIG = Symbol("APP_CONFIG");

/**
 * Jeton d'API d'un connecteur. La valeur est dans un champ privé : elle n'apparaît ni dans
 * `JSON.stringify`, ni dans `console.log`, ni dans un message d'erreur. Seul le transport HTTP
 * l'appelle avec `reveal()`, pour l'en-tête Authorization.
 */
export class SecretToken {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return "[jeton masqué]";
  }

  toJSON(): string {
    return "[jeton masqué]";
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return "[jeton masqué]";
  }
}

/** Configuration du connecteur start.gg (issue #56), lue une seule fois au démarrage. */
export interface StartggConfig {
  /** null : jeton absent, le connecteur répond 503 et le reste de l'API fonctionne. */
  token: SecretToken | null;
}

/** STARTGG_API_TOKEN : facultatif. Jamais journalisé ; un seul jeton pour tout le produit. */
export function loadStartggConfig(env: NodeJS.ProcessEnv = process.env): StartggConfig {
  const raw = env.STARTGG_API_TOKEN?.trim() ?? "";
  return { token: raw === "" ? null : new SecretToken(raw) };
}

export const STARTGG_CONFIG = Symbol("STARTGG_CONFIG");
