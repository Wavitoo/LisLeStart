import { describe, expect, it } from "vitest";
import {
  DEFAULT_TIMEZONE,
  formatScheduleLabel,
  isValidTimeZone,
  localDay,
  renderNotification,
} from "./notifications.text";

const ref = { matchId: "m", tournamentName: "Coupe", opponent: "Nova", scheduledLabel: null };

describe("fuseaux horaires", () => {
  it("accepte les fuseaux connus et refuse le reste", () => {
    expect(isValidTimeZone("Europe/Paris")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("../etc/passwd")).toBe(false);
    expect(isValidTimeZone("Mars/Olympus_Mons")).toBe(false);
  });

  it("formate l'horaire dans le fuseau demandé, avec repli sur Paris", () => {
    const date = new Date("2027-01-23T08:30:00Z");
    expect(formatScheduleLabel(null, "UTC")).toBeNull();
    expect(formatScheduleLabel(date, "UTC")).toMatch(/08:30/);
    expect(formatScheduleLabel(date, "invalide")).toMatch(/09:30/);
    expect(DEFAULT_TIMEZONE).toBe("Europe/Paris");
  });

  it("donne le jour local, avec repli sur Paris", () => {
    const late = new Date("2027-01-23T23:30:00Z");
    expect(localDay(late, "UTC")).toBe("2027-01-23");
    expect(localDay(late, "Europe/Paris")).toBe("2027-01-24");
    expect(localDay(late, "invalide")).toBe("2027-01-24");
  });
});

describe("renderNotification", () => {
  it("appel de match, avec ou sans rappel, poste et horaire", () => {
    expect(
      renderNotification("MATCH_CALLED", { ...ref, reminder: false, stationName: null }),
    ).toEqual({
      title: "Ton match est appelé",
      body: "Match contre Nova : présente-toi maintenant.",
    });
    const reminder = renderNotification("MATCH_CALLED", {
      ...ref,
      opponent: null,
      reminder: true,
      stationName: "Table 2",
      scheduledLabel: "sam. à 10:00",
    });
    expect(reminder.title).toMatch(/^Rappel/);
    expect(reminder.body).toBe(
      "Match contre un adversaire à déterminer (Table 2) : présente-toi maintenant (prévu sam. à 10:00).",
    );
  });

  it("annulation de l'appel", () => {
    expect(renderNotification("MATCH_CALL_CANCELLED", ref).title).toBe("Appel annulé");
  });

  it("match déplacé : horaire, poste, les deux ou rien", () => {
    const base = {
      ...ref,
      previousScheduledLabel: "A",
      scheduledLabel: "A",
      previousStationName: null,
      stationName: null,
    };
    expect(renderNotification("MATCH_RESCHEDULED", base).body).toContain(
      "planification mise à jour",
    );
    expect(
      renderNotification("MATCH_RESCHEDULED", { ...base, scheduledLabel: "B" }).body,
    ).toContain("nouvel horaire : B");
    expect(
      renderNotification("MATCH_RESCHEDULED", { ...base, scheduledLabel: null, stationName: "P1" })
        .body,
    ).toBe("Match contre Nova : nouvel horaire : horaire à définir, poste : P1.");
    expect(
      renderNotification("MATCH_RESCHEDULED", { ...base, previousStationName: "P1" }).body,
    ).toContain("poste : à définir");
  });

  it("résumé de planning : un seul match ou plusieurs", () => {
    expect(
      renderNotification("MATCH_RESCHEDULED_DIGEST", {
        total: 1,
        matches: [{ ...ref, scheduledLabel: "sam. à 10:00" }],
      }).body,
    ).toBe("Ton match contre Nova : nouvel horaire sam. à 10:00.");
    expect(renderNotification("MATCH_RESCHEDULED_DIGEST", { total: 3, matches: [ref] }).body).toBe(
      "3 de tes matchs ont un nouvel horaire. Consulte ton planning.",
    );
    expect(renderNotification("MATCH_RESCHEDULED_DIGEST", { total: 1, matches: [] }).body).toMatch(
      /3|1 de tes matchs/,
    );
  });

  it("Pick'em annulé et résolu", () => {
    expect(
      renderNotification("PICKEM_CANCELLED", { title: "Q", reason: "Donnée absente." }).body,
    ).toBe("« Q » est annulée : Donnée absente. Ta réponse ne compte plus.");
    expect(renderNotification("PICKEM_RESOLVED", { title: "Q", points: 40 }).title).toBe(
      "+40 points au Pick'em",
    );
  });

  it("type inconnu : notification générique", () => {
    expect(renderNotification("AUTRE" as never, {})).toEqual({
      title: "Notification",
      body: "AUTRE",
    });
  });
});
