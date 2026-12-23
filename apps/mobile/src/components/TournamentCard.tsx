import type { TournamentSummary } from "@lislestart/shared";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  formatDateRange,
  locationLabel,
  participantsLabel,
  sourceLabel,
  tournamentAccessibilityLabel,
} from "../lib/tournaments";
import { colors, radius, space, type } from "../theme";
import { LiveBadge } from "./LiveBadge";

/**
 * Carte de tournoi de la maquette (comme sur le web) : pastille de jeu, statut écrit, nom, jeu et
 * inscrits, puis source, dates et chevron. En direct, la bordure passe au lime. La toucher ouvre
 * son arbre.
 */
export function TournamentCard({
  tournament,
  onPress,
}: {
  tournament: TournamentSummary;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={tournamentAccessibilityLabel(tournament)}
      accessibilityHint="Ouvre l'arbre et les matchs du tournoi"
      onPress={onPress}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <View style={styles.top}>
        <View style={styles.icon}>
          <MaterialCommunityIcons
            name="gamepad-variant-outline"
            size={24}
            color={colors.craieSecondary}
            importantForAccessibility="no"
          />
        </View>
        <LiveBadge />
      </View>
      <View style={styles.titles}>
        <Text style={styles.name}>{tournament.name}</Text>
        <Text style={styles.game}>
          {tournament.game} · {participantsLabel(tournament.participantCount)}
        </Text>
      </View>
      <View style={styles.rule} />
      <View style={styles.footer}>
        <Text style={styles.source}>
          {`${sourceLabel(tournament.source)} · ${locationLabel(tournament.location)}`}
        </Text>
        <Text style={styles.dates}>{formatDateRange(tournament.startsAt, tournament.endsAt)}</Text>
        <MaterialCommunityIcons
          name="chevron-right"
          size={18}
          color={colors.craieSecondary}
          importantForAccessibility="no"
        />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.lime,
    borderWidth: 2,
    borderRadius: radius.card,
    paddingHorizontal: 20,
    paddingVertical: 18,
    gap: 14,
  },
  pressed: { backgroundColor: colors.surfaceRaised },
  top: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[3],
  },
  icon: {
    width: 44,
    height: 44,
    borderRadius: radius.control,
    backgroundColor: colors.surfaceRaised,
    alignItems: "center",
    justifyContent: "center",
  },
  titles: { gap: space[1] },
  name: { ...type.headline, color: colors.craie },
  game: { ...type.caption, color: colors.muted, fontSize: 13 },
  rule: { height: 1, backgroundColor: colors.line },
  footer: { flexDirection: "row", alignItems: "center", gap: space[2] },
  source: { ...type.caption, color: colors.muted, flex: 1 },
  dates: { ...type.caption, color: colors.craieSecondary },
});
