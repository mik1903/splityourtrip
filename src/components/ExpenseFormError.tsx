import React from 'react';
import { Text, View } from 'react-native';
import { useResponsive } from '../theme/responsive';
import { useTheme } from '../theme/useThemeStore';

// Keep validation visible even when the participant list fills the screen.
export default function ExpenseFormError({ message }: { message: string | null }) {
  const { colors } = useTheme();
  const { isSmall, scaleFont } = useResponsive();
  if (!message) return null;
  return (
    <View style={{
      alignSelf: 'center', width: '100%', maxWidth: 840,
      paddingHorizontal: isSmall ? 10 : 16, paddingTop: 6,
    }}>
      <Text
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        style={{
          backgroundColor: colors.dangerBg, color: colors.text,
          borderLeftWidth: 3, borderLeftColor: colors.danger,
          fontSize: scaleFont(13), fontWeight: '600', padding: isSmall ? 8 : 10,
        }}
      >
        {message}
      </Text>
    </View>
  );
}
