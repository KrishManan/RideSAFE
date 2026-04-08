import React from "react";
import { StyleProp, Text, TextProps, TextStyle } from "react-native";

import { useUiLanguage } from "../../lib/uiLanguage";
import { getTextVariantStyle, TextVariant } from "../../lib/uiTokens";

type Props = TextProps & {
  variant?: TextVariant;
  style?: StyleProp<TextStyle>;
};

export function AppText({
  variant = "body",
  style,
  children,
  ...props
}: Props) {
  const { uiLanguage } = useUiLanguage();

  return (
    <Text style={[getTextVariantStyle(variant, uiLanguage), style]} {...props}>
      {children}
    </Text>
  );
}
