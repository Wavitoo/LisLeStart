import { describe, expect, it } from "vitest";
import { CLIENT_IP_HEADER, trustProxyOption, WEB_SECRET_HEADER, webClientIp } from "./client-ip";

const SECRET = "s".repeat(32);

describe("trustProxyOption", () => {
  it("aucun proxy par défaut", () => {
    for (const value of [undefined, "", "false", "0"]) expect(trustProxyOption(value)).toBe(false);
  });

  it("« true » = le seul proxy de l'hébergeur ; un nombre = autant de proxys", () => {
    const one = trustProxyOption("true");
    expect(one && [one("10.0.0.1", 0), one("6.6.6.6", 1)]).toEqual([true, false]);
    const two = trustProxyOption("2");
    expect(two && [two("a", 1), two("b", 2)]).toEqual([true, false]);
  });

  it("valeur invalide : arrêt au démarrage", () => {
    for (const value of ["oui", "-1", "1.5", "9"]) {
      expect(() => trustProxyOption(value)).toThrow(/TRUST_PROXY invalide/);
    }
  });
});

describe("webClientIp", () => {
  const relayed = (secret: string, ip: string) => ({
    [WEB_SECRET_HEADER]: secret,
    [CLIENT_IP_HEADER]: ip,
  });

  it("IP relayée par le web avec le bon secret", () => {
    expect(webClientIp(relayed(SECRET, " 203.0.113.9 "), SECRET)).toBe("203.0.113.9");
    expect(webClientIp(relayed(SECRET, "2001:db8::1"), SECRET)).toBe("2001:db8::1");
  });

  it("ignorée sans secret configuré, avec un secret faux ou une IP invalide", () => {
    expect(webClientIp(relayed(SECRET, "203.0.113.9"), null)).toBeNull();
    expect(webClientIp(relayed("x".repeat(32), "203.0.113.9"), SECRET)).toBeNull();
    expect(webClientIp(relayed("court", "203.0.113.9"), SECRET)).toBeNull();
    expect(webClientIp(relayed(SECRET, "pas-une-ip"), SECRET)).toBeNull();
    expect(webClientIp({ [CLIENT_IP_HEADER]: "203.0.113.9" }, SECRET)).toBeNull();
  });
});
