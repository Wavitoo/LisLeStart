import type { TextStyle } from "react-native";

/**
 * Jetons de la maquette Figma « Seedline », identiques à ceux du web (apps/web/app/globals.css) :
 * mêmes valeurs, mêmes noms de rôle (fond, surface, bordure, texte, accents).
 */
export const colors = {
  nuit: "#0F1222",
  tabbar: "#12162A",
  surface: "#181C30",
  surfaceRaised: "#1F2440",
  line: "#2A3050",
  lineStrong: "#3A4168",
  /** Bordure d'un champ de saisie : 3:1 sur la surface (WCAG 1.4.11). */
  lineControl: "#646C94",
  craie: "#F2F4FA",
  craieSecondary: "#C9CEE0",
  muted: "#A3AAC2",
  /** Texte sur un aplat d'accent (bouton lime). */
  onAccent: "#0F1222",
  lime: "#C6F432",
  limeText: "#D9F78A",
  limeSoft: "#22301A",
  violet: "#8B7BFF",
  violetText: "#C9C1FF",
  violetSoft: "#2A2550",
  corail: "#FF8A65",
  corailText: "#FFB59E",
  corailSoft: "#3A2220",
  /** Point « En direct » des cartes de tournoi. */
  live: "#FF5D5D",
} as const;

/** Pas de 4 px. */
export const space = { 1: 4, 2: 8, 3: 12, 4: 16, 5: 24, 6: 32, 7: 48 } as const;

/** Rayons du web : nav 8, champ 10, contrôle 12, panneau 16, carte 22. */
export const radius = { sm: 8, md: 10, control: 12, lg: 16, card: 22, pill: 999 } as const;

/** Cible tactile minimale (dp). */
export const touchTarget = 48;

export const fonts = {
  title: "BarlowCondensed_700Bold",
  heading: "BarlowCondensed_700Bold",
  body: "Manrope_400Regular",
  bodyMedium: "Manrope_500Medium",
  bodyStrong: "Manrope_600SemiBold",
  bodyBold: "Manrope_700Bold",
  data: "JetBrainsMono_700Bold",
  dataSmall: "JetBrainsMono_500Medium",
} as const;

/**
 * Échelle typographique du web (classes `type-*`) : titres d'affichage en Barlow Condensed
 * capitales, titres de section en Manrope, chiffres en JetBrains Mono.
 */
export const type = {
  /** Display/M : titre d'écran. */
  title: {
    fontFamily: fonts.title,
    fontSize: 30,
    lineHeight: 33,
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  /** Display/S : titre de carte ou de bloc. */
  display: {
    fontFamily: fonts.heading,
    fontSize: 24,
    lineHeight: 26,
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  /** Titre de section : Manrope SemiBold 20. */
  heading: { fontFamily: fonts.bodyStrong, fontSize: 20, lineHeight: 28 },
  /** Body/Headline : nom d'un tournoi dans une carte. */
  headline: { fontFamily: fonts.bodyBold, fontSize: 17, lineHeight: 23 },
  /** Overline : intitulé de groupe, en capitales espacées. */
  section: {
    fontFamily: fonts.bodyStrong,
    fontSize: 13,
    lineHeight: 18,
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  body: { fontFamily: fonts.body, fontSize: 15, lineHeight: 22 },
  bodyStrong: { fontFamily: fonts.bodyStrong, fontSize: 15, lineHeight: 22 },
  label: { fontFamily: fonts.bodyBold, fontSize: 14, lineHeight: 20 },
  caption: { fontFamily: fonts.bodyMedium, fontSize: 12, lineHeight: 17 },
  data: { fontFamily: fonts.dataSmall, fontSize: 15, lineHeight: 21 },
  /** Mono/L : score de la fiche d'un match. */
  score: { fontFamily: fonts.data, fontSize: 34, lineHeight: 37 },
} satisfies Record<string, TextStyle>;
