import React, { useEffect, useMemo, useRef } from 'react';
import {
  Animated,
  Easing,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/useThemeStore';
import { useResponsive } from '../theme/responsive';
import { APP_TOUR_STEPS, TourAccentKey, TourHighlightZone } from '../features/onboarding/tourSteps';
import { useAppTourStore } from '../features/onboarding/useAppTourStore';

const TAB_BAR_POSITIONS: Partial<Record<TourHighlightZone, number>> = {
  // 5 slots in bottom tab bar: Expense (0), Requests (1), Center + (2), Analyser (3), Profile (4)
  tab_expense: 0.1,
  tab_requests: 0.3,
  tab_center: 0.5,
  tab_analyser: 0.7,
  tab_profile: 0.9,
};

export default function AppTourStepper() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useTheme();
  const { width, height, isSmall, isTablet, scaleFont: sf } = useResponsive();

  const visible = useAppTourStore(s => s.visible);
  const currentStep = useAppTourStore(s => s.currentStep);
  const nextStep = useAppTourStore(s => s.nextStep);
  const prevStep = useAppTourStore(s => s.prevStep);
  const goToStep = useAppTourStore(s => s.goToStep);
  const skipTour = useAppTourStore(s => s.skipTour);

  const step = APP_TOUR_STEPS[currentStep] || APP_TOUR_STEPS[0];
  const totalSteps = APP_TOUR_STEPS.length;
  const isFirst = currentStep === 0;
  const isLast = currentStep === totalSteps - 1;

  const contentAnim = useRef(new Animated.Value(1)).current;
  const pulseAnim = useRef(new Animated.Value(0)).current;
  const progressAnim = useRef(new Animated.Value((currentStep + 1) / totalSteps)).current;

  // Navigate underlying tab so the user sees the real feature screen behind the stepper
  useEffect(() => {
    if (!visible) return;
    if (step.route) {
      try {
        router.navigate(step.route);
      } catch {
        // Safe fallback if navigator isn't ready yet
      }
    }
  }, [visible, step.route, router]);

  // Smooth step transition + progress bar animation
  useEffect(() => {
    if (!visible) return;
    contentAnim.setValue(0);
    Animated.timing(contentAnim, {
      toValue: 1,
      duration: 240,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();

    Animated.timing(progressAnim, {
      toValue: (currentStep + 1) / totalSteps,
      duration: 280,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [visible, currentStep, totalSteps, contentAnim, progressAnim]);

  // Subtle pulsing beacon for highlighted tab / header zone
  useEffect(() => {
    if (!visible) {
      pulseAnim.stopAnimation();
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 900,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 0,
          duration: 900,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [visible, pulseAnim]);

  const accentPalette = useMemo(() => {
    const map: Record<TourAccentKey, { color: string; bg: string }> = {
      primary: {
        color: colors.primary,
        bg: isDark ? 'rgba(232, 236, 242, 0.14)' : 'rgba(43, 47, 54, 0.09)',
      },
      success: {
        color: colors.success,
        bg: colors.successBg,
      },
      warning: {
        color: colors.warning,
        bg: colors.warningBg,
      },
      danger: {
        color: colors.danger,
        bg: colors.dangerBg,
      },
    };
    return map[step.accent];
  }, [step.accent, colors, isDark]);

  const cardWidth = Math.min(width - (isSmall ? 20 : 32), isTablet ? 520 : 440);
  const tabSlotRatio = TAB_BAR_POSITIONS[step.highlightZone];
  const isHeaderHighlight = step.highlightZone === 'header_tools';
  const bottomSafe = Math.max(insets.bottom, 8);
  const tabBarHeight = 60 + bottomSafe;

  // Keep card cleanly above bottom tab bar when highlighting a tab, and below header when highlighting header tools
  const containerPaddingTop = Math.max(insets.top + (isHeaderHighlight ? 66 : 16), 24);
  const containerPaddingBottom = tabSlotRatio !== undefined ? tabBarHeight + 22 : Math.max(bottomSafe + 20, 28);
  const maxCardHeight = Math.max(320, height - containerPaddingTop - containerPaddingBottom);

  const primaryButtonFg = isDark ? (colors.textOnSilver || '#B5504F') : '#FFFFFF';
  const progressWidth = progressAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0%', '100%'],
  });
  const beaconScale = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.92, 1.18],
  });
  const beaconOpacity = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.55, 1],
  });

  if (!visible) return null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => {
        void skipTour();
      }}
    >
      <View
        style={[
          styles.overlay,
          {
            paddingTop: containerPaddingTop,
            paddingBottom: containerPaddingBottom,
            justifyContent:
              tabSlotRatio !== undefined
                ? 'flex-end'
                : isHeaderHighlight
                ? 'flex-start'
                : 'center',
          },
        ]}
      >
        {/* Dim Backdrop */}
        <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: isDark ? 'rgba(10, 13, 18, 0.72)' : 'rgba(15, 23, 42, 0.56)' },
          ]}
        />

        {/* Animated Header Tools Spotlight Beacon */}
        {isHeaderHighlight && (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.headerBeacon,
              {
                top: Math.max(insets.top + 8, 18),
                right: 10,
                borderColor: accentPalette.color,
                backgroundColor: accentPalette.bg,
                transform: [{ scale: beaconScale }],
                opacity: beaconOpacity,
              },
            ]}
          />
        )}

        {/* Stepper Card */}
        <View
          style={[
            styles.card,
            {
              width: cardWidth,
              maxHeight: maxCardHeight,
              backgroundColor: colors.card,
              borderColor: colors.border,
            },
          ]}
        >
          {/* Top Header: Badge + Counter + Skip */}
          <View style={styles.topRow}>
            <View style={styles.badgeWrap}>
              <View style={[styles.badgePill, { backgroundColor: accentPalette.bg }]}>
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.72}
                  style={[styles.badgeText, { color: accentPalette.color, fontSize: sf(10.5) }]}
                >
                  {step.badge}
                </Text>
              </View>
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.72}
                style={[styles.counterText, { color: colors.textMuted, fontSize: sf(11.5) }]}
              >
                {currentStep + 1} / {totalSteps}
              </Text>
            </View>

            {!isLast ? (
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Skip app tour"
                onPress={() => void skipTour()}
                style={[styles.skipBtn, { backgroundColor: colors.cardSecondary }]}
                activeOpacity={0.75}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Text
                  numberOfLines={1}
                  style={[styles.skipBtnText, { color: colors.textSecondary, fontSize: sf(12) }]}
                >
                  Skip
                </Text>
              </TouchableOpacity>
            ) : (
              <View style={styles.skipPlaceholder} />
            )}
          </View>

          {/* Progress Bar */}
          <View style={[styles.progressTrack, { backgroundColor: colors.cardSecondary }]}>
            <Animated.View
              style={[
                styles.progressFill,
                {
                  width: progressWidth,
                  backgroundColor: accentPalette.color,
                },
              ]}
            />
          </View>

          {/* Scrollable Step Content */}
          <ScrollView
            style={styles.bodyScroll}
            contentContainerStyle={styles.bodyContent}
            showsVerticalScrollIndicator={false}
            bounces={false}
          >
            <Animated.View
              style={{
                opacity: contentAnim,
                transform: [
                  {
                    translateY: contentAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [10, 0],
                    }),
                  },
                ],
              }}
            >
              {/* Hero Icon + Title */}
              <View style={styles.heroRow}>
                <View
                  style={[
                    styles.heroIconBox,
                    {
                      width: isSmall ? 46 : 52,
                      height: isSmall ? 46 : 52,
                      borderRadius: isSmall ? 14 : 16,
                      backgroundColor: accentPalette.bg,
                      borderColor: accentPalette.color,
                    },
                  ]}
                >
                  <Ionicons
                    name={step.icon}
                    size={isSmall ? 24 : 27}
                    color={accentPalette.color}
                  />
                </View>

                <View style={styles.heroTitleCol}>
                  <Text
                    style={[
                      styles.title,
                      { color: colors.text, fontSize: sf(isSmall ? 17.5 : 19.5) },
                    ]}
                  >
                    {step.title}
                  </Text>
                  <Text
                    style={[
                      styles.subtitle,
                      { color: colors.textSecondary, fontSize: sf(12.5) },
                    ]}
                  >
                    {step.subtitle}
                  </Text>
                </View>
              </View>

              {/* Main Description */}
              <Text
                style={[
                  styles.description,
                  { color: colors.text, fontSize: sf(13.5), lineHeight: Math.round(sf(13.5) * 1.48) },
                ]}
              >
                {step.description}
              </Text>

              {/* Key Features List */}
              <View style={styles.highlightsList}>
                {step.highlights.map((item, idx) => (
                  <View
                    key={`${step.id}-${idx}`}
                    style={[
                      styles.highlightCard,
                      {
                        backgroundColor: isDark ? colors.inputBackground : colors.background,
                        borderColor: colors.borderLight,
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.highlightIcon,
                        { backgroundColor: accentPalette.bg },
                      ]}
                    >
                      <Ionicons name={item.icon} size={17} color={accentPalette.color} />
                    </View>
                    <View style={styles.highlightTextCol}>
                      <Text
                        style={[
                          styles.highlightTitle,
                          { color: colors.text, fontSize: sf(13) },
                        ]}
                      >
                        {item.title}
                      </Text>
                      <Text
                        style={[
                          styles.highlightDetail,
                          { color: colors.textSecondary, fontSize: sf(12) },
                        ]}
                      >
                        {item.detail}
                      </Text>
                    </View>
                  </View>
                ))}
              </View>

              {/* Pro Tip Pill */}
              <View
                style={[
                  styles.tipBox,
                  {
                    backgroundColor: accentPalette.bg,
                    borderColor: isDark ? 'rgba(232,236,242,0.12)' : 'rgba(15,23,42,0.08)',
                  },
                ]}
              >
                <Ionicons name="bulb-outline" size={16} color={accentPalette.color} />
                <Text
                  style={[
                    styles.tipText,
                    { color: colors.textSecondary, fontSize: sf(11.8) },
                  ]}
                >
                  <Text style={{ fontWeight: '700', color: colors.text }}>Tip: </Text>
                  {step.tip}
                </Text>
              </View>
            </Animated.View>
          </ScrollView>

          {/* Clickable Stepper Dots */}
          <View style={styles.dotsRow}>
            {APP_TOUR_STEPS.map((s, idx) => {
              const active = idx === currentStep;
              const visited = idx < currentStep;
              return (
                <Pressable
                  key={s.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Go to step ${idx + 1}: ${s.title}`}
                  onPress={() => goToStep(idx)}
                  hitSlop={6}
                  style={[
                    styles.dot,
                    {
                      width: active ? 20 : 7,
                      backgroundColor: active
                        ? accentPalette.color
                        : visited
                        ? colors.textMuted
                        : colors.border,
                    },
                  ]}
                />
              );
            })}
          </View>

          {/* Footer Controls: Back / Skip + Next / Done */}
          <View style={[styles.footerRow, { borderTopColor: colors.borderLight }]}>
            {isFirst ? (
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Skip tour"
                onPress={() => void skipTour()}
                style={[
                  styles.secondaryBtn,
                  { backgroundColor: colors.cardSecondary, borderColor: colors.border },
                ]}
                activeOpacity={0.78}
              >
                <Text
                  numberOfLines={1}
                  style={[styles.secondaryBtnText, { color: colors.textSecondary, fontSize: sf(13.5) }]}
                >
                  Skip Tour
                </Text>
              </TouchableOpacity>
            ) : (
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Previous step"
                onPress={prevStep}
                style={[
                  styles.secondaryBtn,
                  { backgroundColor: colors.cardSecondary, borderColor: colors.border },
                ]}
                activeOpacity={0.78}
              >
                <Ionicons name="arrow-back" size={16} color={colors.text} />
                <Text
                  numberOfLines={1}
                  style={[styles.secondaryBtnText, { color: colors.text, fontSize: sf(13.5) }]}
                >
                  Back
                </Text>
              </TouchableOpacity>
            )}

            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={isLast ? 'Finish tour' : 'Next step'}
              onPress={() => void nextStep()}
              style={[
                styles.primaryBtn,
                { backgroundColor: colors.primary },
              ]}
              activeOpacity={0.85}
            >
              <Text
                numberOfLines={1}
                style={[styles.primaryBtnText, { color: primaryButtonFg, fontSize: sf(13.5) }]}
              >
                {isLast ? 'Done' : 'Next'}
              </Text>
              <Ionicons
                name={isLast ? 'checkmark' : 'arrow-forward'}
                size={16}
                color={primaryButtonFg}
              />
            </TouchableOpacity>
          </View>
        </View>

        {/* Pointer Arrow + Pulsing Beacon over Active Bottom Tab */}
        {tabSlotRatio !== undefined && (
          <>
            <View
              pointerEvents="none"
              style={[
                styles.pointerChevronWrap,
                {
                  bottom: tabBarHeight + 1,
                  left: Math.max(8, Math.min(width - 36, width * tabSlotRatio - 14)),
                },
              ]}
            >
              <Ionicons name="caret-down" size={28} color={accentPalette.color} />
            </View>
            <Animated.View
              pointerEvents="none"
              style={[
                styles.tabBeacon,
                {
                  bottom: bottomSafe + (step.highlightZone === 'tab_center' ? 14 : 6),
                  left: Math.max(
                    4,
                    Math.min(
                      width - (step.highlightZone === 'tab_center' ? 68 : 60),
                      width * tabSlotRatio - (step.highlightZone === 'tab_center' ? 32 : 28)
                    )
                  ),
                  width: step.highlightZone === 'tab_center' ? 64 : 56,
                  height: step.highlightZone === 'tab_center' ? 64 : 52,
                  borderRadius: step.highlightZone === 'tab_center' ? 32 : 16,
                  borderColor: accentPalette.color,
                  backgroundColor: accentPalette.bg,
                  transform: [{ scale: beaconScale }],
                  opacity: beaconOpacity,
                },
              ]}
            />
          </>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    alignItems: 'center',
    paddingHorizontal: 12,
  },
  card: {
    borderRadius: 22,
    borderWidth: 1,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.34,
    shadowRadius: 24,
    elevation: 22,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 10,
    gap: 8,
  },
  badgeWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    flex: 1,
  },
  badgePill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
  },
  badgeText: {
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  counterText: {
    fontWeight: '700',
  },
  skipBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
  },
  skipBtnText: {
    fontWeight: '700',
  },
  skipPlaceholder: {
    width: 48,
  },
  progressTrack: {
    height: 3,
    width: '100%',
  },
  progressFill: {
    height: '100%',
    borderTopRightRadius: 3,
    borderBottomRightRadius: 3,
  },
  bodyScroll: {
    flexShrink: 1,
  },
  bodyContent: {
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 10,
  },
  heroRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 12,
  },
  heroIconBox: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  heroTitleCol: {
    flex: 1,
  },
  title: {
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  subtitle: {
    marginTop: 2,
    fontWeight: '500',
  },
  description: {
    marginBottom: 14,
    fontWeight: '400',
  },
  highlightsList: {
    gap: 8,
    marginBottom: 12,
  },
  highlightCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 10,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  highlightIcon: {
    width: 30,
    height: 30,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  highlightTextCol: {
    flex: 1,
  },
  highlightTitle: {
    fontWeight: '700',
  },
  highlightDetail: {
    marginTop: 2,
    lineHeight: 16,
  },
  tipBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 4,
  },
  tipText: {
    flex: 1,
    lineHeight: 16,
  },
  dotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    flexWrap: 'wrap',
    gap: 6,
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 12,
  },
  dot: {
    height: 7,
    borderRadius: 4,
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  secondaryBtn: {
    flex: 1,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  secondaryBtnText: {
    fontWeight: '700',
  },
  primaryBtn: {
    flex: 1.35,
    height: 44,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  primaryBtnText: {
    fontWeight: '800',
  },
  pointerChevronWrap: {
    position: 'absolute',
    width: 28,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabBeacon: {
    position: 'absolute',
    borderWidth: 2,
  },
  headerBeacon: {
    position: 'absolute',
    width: 88,
    height: 44,
    borderRadius: 22,
    borderWidth: 2,
  },
});
