import React, { useEffect, useRef } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { moderateScale } from '../theme/responsive';

interface RequestListSkeletonProps {
  colors: {
    card: string;
    border: string;
    cardSecondary?: string;
    primary: string;
    primaryLight: string;
    success?: string;
    danger?: string;
  };
  isDark?: boolean;
  count?: number;
}

export default function RequestListSkeleton({
  colors,
  isDark = true,
  count = 5,
}: RequestListSkeletonProps) {
  const pulseAnim = useRef(new Animated.Value(0.35)).current;

  useEffect(() => {
    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 0.88,
          duration: 750,
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 0.35,
          duration: 750,
          useNativeDriver: true,
        }),
      ])
    );
    pulse.start();
    return () => pulse.stop();
  }, [pulseAnim]);

  const blockColor = isDark ? '#2A3649' : '#E2E8F0';
  const blockSecondary = isDark ? '#1F2937' : '#EDF2F7';

  return (
    <View style={styles.container}>
      {Array.from({ length: count }).map((_, index) => (
        <View
          key={`req_skel_${index}`}
          style={[
            styles.card,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          <Animated.View
            style={[
              styles.avatar,
              { backgroundColor: blockColor, opacity: pulseAnim },
            ]}
          />
          <View style={styles.center}>
            <View style={styles.topRow}>
              <Animated.View
                style={[
                  styles.line,
                  {
                    backgroundColor: blockColor,
                    opacity: pulseAnim,
                    width: index % 2 === 0 ? '54%' : '42%',
                    height: 14,
                  },
                ]}
              />
              <Animated.View
                style={[
                  styles.line,
                  {
                    backgroundColor:
                      index % 3 === 0
                        ? colors.danger || blockColor
                        : blockColor,
                    opacity: pulseAnim,
                    width: 62,
                    height: 14,
                  },
                ]}
              />
            </View>
            <Animated.View
              style={[
                styles.line,
                {
                  backgroundColor: blockSecondary,
                  opacity: pulseAnim,
                  width: index % 2 === 0 ? '74%' : '62%',
                  height: 11,
                },
              ]}
            />
            <View style={styles.bottomRow}>
              <Animated.View
                style={[
                  styles.pill,
                  { backgroundColor: colors.primaryLight, opacity: pulseAnim, width: 66 },
                ]}
              />
              <Animated.View
                style={[
                  styles.pill,
                  { backgroundColor: blockSecondary, opacity: pulseAnim, width: 54 },
                ]}
              />
            </View>
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
    gap: 8,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 13,
    borderWidth: 1,
    paddingHorizontal: moderateScale(11),
    paddingVertical: moderateScale(10),
    gap: 10,
  },
  avatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
  },
  center: {
    flex: 1,
    gap: 6,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  bottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  line: {
    borderRadius: 5,
  },
  pill: {
    height: 18,
    borderRadius: 6,
  },
});
