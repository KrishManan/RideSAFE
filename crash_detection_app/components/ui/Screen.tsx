import { useBottomTabBarHeight } from "@react-navigation/bottom-tabs";
import React from "react";
import {
  ScrollView,
  ScrollViewProps,
  StyleProp,
  View,
  ViewProps,
  ViewStyle,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { uiTokens } from "../../lib/uiTokens";

type BaseProps = {
  children: React.ReactNode;
  withTabBarPadding?: boolean;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
};

export function Screen({
  children,
  withTabBarPadding = true,
  style,
  contentStyle,
  ...props
}: BaseProps & ViewProps) {
  const insets = useSafeAreaInsets();
  const tabBarHeight = useBottomTabBarHeight();

  const bottomPadding = withTabBarPadding
    ? tabBarHeight + Math.max(insets.bottom, 12) + uiTokens.screenBottomSpacing
    : Math.max(insets.bottom, uiTokens.screenBottomSpacing);

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      style={[{ flex: 1, backgroundColor: "#020617" }, style]}
    >
      <View
        style={[
          {
            flex: 1,
            paddingHorizontal: uiTokens.screenPaddingHorizontal,
            paddingTop: uiTokens.screenTopSpacing,
            paddingBottom: bottomPadding,
          },
          contentStyle,
        ]}
        {...props}
      >
        {children}
      </View>
    </SafeAreaView>
  );
}

export function ScrollScreen({
  children,
  withTabBarPadding = true,
  style,
  contentStyle,
  ...props
}: BaseProps & ScrollViewProps) {
  const insets = useSafeAreaInsets();
  const tabBarHeight = useBottomTabBarHeight();

  const bottomPadding = withTabBarPadding
    ? tabBarHeight + Math.max(insets.bottom, 12) + uiTokens.screenBottomSpacing
    : Math.max(insets.bottom, uiTokens.screenBottomSpacing);

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      style={[{ flex: 1, backgroundColor: "#020617" }, style]}
    >
      <ScrollView
        contentInsetAdjustmentBehavior="never"
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1 }}
        contentContainerStyle={[
          {
            paddingHorizontal: uiTokens.screenPaddingHorizontal,
            paddingTop: uiTokens.screenTopSpacing,
            paddingBottom: bottomPadding,
          },
          contentStyle,
        ]}
        {...props}
      >
        {children}
      </ScrollView>
    </SafeAreaView>
  );
}
