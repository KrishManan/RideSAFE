import { Platform, TextStyle } from "react-native";

import type { UILanguage } from "./uiLanguage";

export const uiTokens = {
  screenPaddingHorizontal: 16,
  screenTopSpacing: 12,
  screenBottomSpacing: 20,
  sectionGap: 16,
  cardPadding: 16,
  cardRadius: 20,
  innerCardPadding: 12,
  innerCardRadius: 16,
  inputRadius: 16,
  chipRadius: 999,
  buttonHorizontalPadding: 16,
  buttonVerticalPadding: 12,
  chipHorizontalPadding: 10,
  chipVerticalPadding: 6,
  controlMinHeight: 48,
  compactControlMinHeight: 40,
  tabBarMinHeight: 64,
  spacing: {
    cardPadding: 16,
    innerCardPadding: 12,
    buttonHorizontal: 16,
    buttonVertical: 12,
    chipHorizontal: 10,
    chipVertical: 6,
  },
  radius: {
    card: 20,
    innerCard: 16,
    input: 16,
    pill: 999,
  },
};

export type TextVariant =
  | "screenTitle"
  | "sectionTitle"
  | "body"
  | "bodyStrong"
  | "caption"
  | "meta"
  | "metaLabel"
  | "button"
  | "metric"
  | "mono";

const baseAndroidText: TextStyle = {
  includeFontPadding: false,
  textAlignVertical: "center",
};

function getFontFamily(language: UILanguage, variant: TextVariant) {
  if (variant === "mono") {
    return Platform.select({
      ios: "Menlo",
      android: "monospace",
      default: "monospace",
    });
  }

  if (Platform.OS === "ios") {
    return language === "zh" ? "PingFang SC" : "System";
  }

  if (Platform.OS === "android") {
    if (language === "zh") {
      return "sans-serif";
    }
    return "sans-serif";
  }

  return undefined;
}

export function getTextVariantStyle(
  variant: TextVariant,
  language: UILanguage
): TextStyle {
  const family = getFontFamily(language, variant);
  const androidFix = Platform.OS === "android" ? baseAndroidText : null;

  switch (variant) {
    case "screenTitle":
      return {
        ...androidFix,
        fontFamily: family,
        fontSize: language === "zh" ? 28 : 30,
        lineHeight: language === "zh" ? 34 : 36,
        fontWeight: "700",
      };
    case "sectionTitle":
      return {
        ...androidFix,
        fontFamily: family,
        fontSize: 17,
        lineHeight: 24,
        fontWeight: "600",
      };
    case "bodyStrong":
      return {
        ...androidFix,
        fontFamily: family,
        fontSize: 15,
        lineHeight: 22,
        fontWeight: "600",
      };
    case "caption":
      return {
        ...androidFix,
        fontFamily: family,
        fontSize: 12,
        lineHeight: 18,
        fontWeight: "400",
      };
    case "meta":
    case "metaLabel":
      return {
        ...androidFix,
        fontFamily: family,
        fontSize: language === "zh" ? 11 : 12,
        lineHeight: 16,
        fontWeight: language === "zh" ? "500" : "600",
        letterSpacing: language === "zh" ? 0 : 0.4,
      };
    case "button":
      return {
        ...androidFix,
        fontFamily: family,
        fontSize: 15,
        lineHeight: 20,
        fontWeight: "600",
      };
    case "metric":
      return {
        ...androidFix,
        fontFamily: family,
        fontSize: 22,
        lineHeight: 28,
        fontWeight: "700",
      };
    case "mono":
      return {
        ...androidFix,
        fontFamily: family,
        fontSize: 11,
        lineHeight: 16,
        fontWeight: "400",
      };
    case "body":
    default:
      return {
        ...androidFix,
        fontFamily: family,
        fontSize: 14,
        lineHeight: 21,
        fontWeight: "400",
      };
  }
}

export function getTabLabelStyle(language: UILanguage): TextStyle {
  return {
    fontFamily: getFontFamily(language, "caption"),
    fontSize: language === "zh" ? 11 : 12,
    fontWeight: "600",
    marginBottom: 2,
    ...(Platform.OS === "android" ? { includeFontPadding: false } : null),
  };
}
