import { describe, expect, it } from "vitest";
import type { FriendGroup } from "@lislestart/shared";
import { BadgesService } from "../badges/badges.service";
import type { BadgeHistory } from "../badges/badges.rules";
import { GroupsService } from "./groups.service";
import type { GroupsRepository } from "./groups.repository";

const group = { id: "g1", name: "Les amis", inviteCode: "ABCD-EFGH" } as unknown as FriendGroup;

describe("groupes : cas limites du service", () => {
  it("rejoindre : si la relecture échoue après l'ajout, le groupe trouvé par code est renvoyé", async () => {
    const repo = {
      findByCode: async () => group,
      addMember: async () => undefined,
      findById: async () => null,
    } as unknown as GroupsRepository;
    expect(await new GroupsService(repo).join("u1", "ABCD-EFGH")).toBe(group);
  });

  it("classement : « moi » absent de la liste vaut null", async () => {
    const repo = {
      findById: async () => group,
      isMember: async () => true,
      memberPoints: async () => [{ userId: "autre", displayName: "Autre", points: 3 }],
    } as unknown as GroupsRepository;
    const board = await new GroupsService(repo).leaderboard("g1", "moi");
    expect(board.me).toBeNull();
    expect(board.entries).toHaveLength(1);
  });
});

describe("badges : service et règles", () => {
  const history = (over: Partial<BadgeHistory>): BadgeHistory => ({
    predictions: [],
    pickems: [],
    wins: [],
    ...over,
  });
  const service = (h: BadgeHistory, title: string | null = null) =>
    new BadgesService({
      history: async () => h,
      titleOf: async () => title,
      setTitle: async () => undefined,
      recentPredictions: async () => [],
    } as never);

  it("deux victoires de tournoi et plusieurs Pick'em justes : badges datés dans l'ordre", async () => {
    const at = (day: number) => new Date(`2027-01-${String(day).padStart(2, "0")}T10:00:00Z`);
    const h = history({
      wins: [
        { tournamentId: "t2", tournamentName: "Coupe B", at: at(9) },
        { tournamentId: "t1", tournamentName: "Coupe A", at: at(3) },
      ],
      pickems: [
        { tournamentId: "t1", at: at(5), points: 10 },
        { tournamentId: "t1", at: at(2), points: 10 },
        { tournamentId: "t2", at: at(4), points: 0 },
      ],
      predictions: [{ tournamentId: "t1", at: at(1), points: 5 }],
    });
    const earned = await service(h).earned("u1");
    const tops = earned.filter((b) => b.id.startsWith("top-predictor:"));
    expect(tops.map((b) => b.id)).toEqual(["top-predictor:t1", "top-predictor:t2"]);
    expect(tops[0]!.description).toContain("Coupe A");
    const profile = await service(h, "top-predictor:t1").profile("u1");
    expect(profile.title?.id).toBe("top-predictor:t1");
    expect((await service(h, "inconnu").profile("u1")).title).toBeNull();
  });

  it("badges à seuil : obtenus sans tournoi associé", async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({
      tournamentId: "t1",
      at: new Date(Date.UTC(2027, 0, 1, 10, i)),
      points: 5,
    }));
    const earned = await service(history({ predictions: many, pickems: many })).earned("u1");
    const plain = earned.filter((b) => !b.id.startsWith("top-predictor:"));
    expect(plain.length).toBeGreaterThan(0);
    expect(plain.every((b) => !b.description.includes(" : "))).toBe(true);
  });
});
