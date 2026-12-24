import { useCallback, useState } from 'react';
import {
  LayoutAnimation,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  UIManager,
  useWindowDimensions,
  View,
} from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PAGE_MAX_WIDTH } from '@/components/layout/pageColumn';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Glass } from '@/components/ui/Glass';
import { IconButton } from '@/components/ui/IconButton';
import { useAnnounceOnIos, useNews } from '@/components/ui/announce';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { formatClock, formatRadius } from '@/lib/time';
import { useTheme } from '@/theme/ThemeProvider';
import { WIDER_SEARCH_RADIUS_METERS } from './searchLimits';
import { useCloseOnBack } from './useCloseOnBack';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

export interface MapAreaStatusSheetProps {
  visible: boolean;
  radiusLabel: string | null;
  lastRefreshedAt: Date | null;
  onShare: () => void;
  /**
   * The wider search around the same place: on offer, on its way, or answered with nothing either.
   * Absent where the usual search already reaches that far.
   */
  wider?: 'offered' | 'searching' | 'empty';
  onSearchWider?: () => void;
  /** Set far from the cities whose car parks the app knows: they are named, with the way to one. */
  onShowCity?: () => void;
  /** How far the sheet reaches up from the lower edge of the map, for the controls above it. */
  onReach?: (height: number) => void;
  /** Android Back collapses the expanded sheet; false while the map is not on screen. */
  closeOnBack?: boolean;
  /** Closed by the user for this area (MMAP-18); see useAreaStatusDismissal. Own state when absent. */
  dismissed?: boolean;
  onDismiss?: () => void;
}

/**
 * MMAP-18: closing the sheet hides it for the area it explained, not for the rest of the session.
 * A new search centre brings it back, collapsed. The screen reads `dismissed` too, so the locate
 * button only sits above the sheet while the sheet is there.
 */
export function useAreaStatusDismissal(areaKey: string | null) {
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);
  const dismissed = areaKey !== null && dismissedFor === areaKey;
  const dismiss = useCallback(() => setDismissedFor(areaKey), [areaKey]);
  return { dismissed, dismiss };
}

/** The search centre as the key a dismissal is kept for (about a metre apart). */
export function areaStatusKey(center: { lat: number; lng: number } | null): string | null {
  return center ? `${center.lat.toFixed(5)},${center.lng.toFixed(5)}` : null;
}

/**
 * Collapsible bottom empty-area status (replaces the large centered MapEmptyCard).
 * Session-dismissible; starts collapsed so the map stays mostly visible.
 */
export function MapAreaStatusSheet({
  visible,
  radiusLabel,
  lastRefreshedAt,
  onShare,
  wider,
  onSearchWider,
  onShowCity,
  onReach,
  closeOnBack = true,
  dismissed: dismissedProp,
  onDismiss,
}: MapAreaStatusSheetProps) {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const [expanded, setExpanded] = useState(false);
  const [dismissedHere, setDismissedHere] = useState(false);
  const dismissed = dismissedProp ?? dismissedHere;
  useCloseOnBack(visible && !dismissed && expanded && closeOnBack, () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setExpanded(false);
  });

  const maxExpanded = Math.round(windowHeight * 0.42);
  const refreshedLabel = lastRefreshedAt ? formatClock(lastRefreshedAt) : null;
  const lowerEdge = Math.max(insets.bottom, 8) + 8;
  const widerRadius = formatRadius(WIDER_SEARCH_RADIUS_METERS, locale);
  const widerFoundNothing =
    wider === 'empty' ? t('map.empty.widerNone', { radius: widerRadius }) : null;
  // The answer to the driver's press: said on both platforms, like every answer to an action.
  const shown = visible && !dismissed;
  const news = useNews(widerFoundNothing, !shown);
  useAnnounceOnIos(shown && news ? widerFoundNothing : null);

  if (!shown) {
    return null;
  }

  const animate = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
  };

  const toggle = () => {
    animate();
    setExpanded((value) => !value);
  };

  const dismiss = () => {
    animate();
    setExpanded(false);
    if (onDismiss) onDismiss();
    else setDismissedHere(true);
  };

  const size = expanded ? 'md' : 'sm';
  const actions = (
    <View style={styles.actions}>
      {wider === 'offered' || wider === 'searching' ? (
        <Button
          label={t('map.empty.wider', { radius: widerRadius })}
          size={size}
          variant="tonal"
          wrapLabel
          loading={wider === 'searching'}
          onPress={onSearchWider}
        />
      ) : null}
      {onShowCity ? (
        <Button label={t('map.empty.showCity')} size={size} variant="tonal" onPress={onShowCity} />
      ) : null}
      <Button label={t('map.empty.cta')} size={size} onPress={onShare} />
    </View>
  );

  return (
    <View
      style={[styles.host, { bottom: lowerEdge }]}
      pointerEvents="box-none"
      testID="map-area-status-sheet"
      onLayout={(event) => onReach?.(lowerEdge + event.nativeEvent.layout.height)}
    >
      <Glass
        radius={20}
        contentStyle={[
          styles.panel,
          expanded ? { maxHeight: maxExpanded } : styles.collapsed,
        ]}
      >
        {/* For a finger only: a screen reader has the arrow, which says and does the same. */}
        <Pressable
          onPress={toggle}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          testID="map-area-status-grip"
          style={styles.handleRow}
        >
          <View style={[styles.handle, { backgroundColor: theme.colors.outlineVariant }]} />
        </Pressable>

        <View style={styles.collapsedRow}>
          <View style={[styles.dot, { backgroundColor: theme.colors.tertiary }]} />
          <AppText
            variant="bodySm"
            numberOfLines={expanded ? 3 : 2}
            accessibilityLiveRegion={widerFoundNothing && news ? 'polite' : 'none'}
            style={styles.message}
          >
            {widerFoundNothing ?? t('map.empty.title')}
          </AppText>
          <IconButton
            icon={expanded ? 'chevron-down' : 'chevron-up'}
            size={36}
            variant="glassless"
            accessibilityLabel={expanded ? t('map.empty.collapse') : t('map.empty.expand')}
            onPress={toggle}
          />
          <IconButton
            icon="close"
            size={36}
            variant="glassless"
            accessibilityLabel={t('common.close')}
            onPress={dismiss}
          />
        </View>

        {!expanded ? (
          <>
            {onShowCity ? (
              <AppText variant="bodySm" color={theme.colors.onSurfaceVariant}>
                {t('map.empty.cities')}
              </AppText>
            ) : null}
            {actions}
          </>
        ) : (
          <View style={styles.expandedBody}>
            {/* The sheet takes less than half of the window: on a small phone its text scrolls. */}
            <ScrollView
              testID="map-area-status-scroll"
              style={styles.expandedText}
              contentContainerStyle={styles.expandedTextContent}
              alwaysBounceVertical={false}
            >
              <AppText variant="titleMd">{t('map.empty.sectionTitle')}</AppText>
              <AppText variant="bodySm" color={theme.colors.onSurfaceVariant}>
                {t(onShowCity ? 'map.empty.cities' : 'map.empty.body')}
              </AppText>
              {radiusLabel ? (
                <MetaRow icon="radar" label={t('map.empty.radius')} value={radiusLabel} />
              ) : null}
              {refreshedLabel ? (
                <MetaRow icon="clock-outline" label={t('map.empty.refreshed')} value={refreshedLabel} />
              ) : null}
            </ScrollView>
            {actions}
          </View>
        )}
      </Glass>
    </View>
  );
}

function MetaRow({
  icon,
  label,
  value,
}: {
  icon: keyof typeof MaterialCommunityIcons.glyphMap;
  label: string;
  value: string;
}) {
  const theme = useTheme();
  return (
    <View style={styles.metaRow}>
      <MaterialCommunityIcons name={icon} size={16} color={theme.colors.onSurfaceVariant} />
      <AppText variant="labelSm" color={theme.colors.onSurfaceVariant} style={styles.metaLabel}>
        {label}
      </AppText>
      <AppText variant="bodySm" tabular>
        {value}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  host: {
    position: 'absolute',
    left: 12,
    right: 12,
    maxWidth: PAGE_MAX_WIDTH,
    zIndex: 4,
  },
  panel: {
    paddingHorizontal: 14,
    paddingTop: 6,
    paddingBottom: 12,
    gap: 8,
  },
  // No largest height: with large text the lines and the buttons need more room.
  collapsed: {
    minHeight: 88,
  },
  handleRow: {
    alignItems: 'center',
    paddingVertical: 2,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
  },
  collapsedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  message: { flex: 1 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  expandedBody: { gap: 10, paddingTop: 4, flexShrink: 1 },
  expandedText: { flexGrow: 0, flexShrink: 1 },
  expandedTextContent: { gap: 10 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  metaLabel: { flex: 1 },
});
