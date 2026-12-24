import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Glass } from '@/components/ui/Glass';
import { PulseMotif } from '@/components/ui/PulseMotif';
import { Spoken } from '@/components/ui/Spoken';
import { sentences } from '@/components/ui/announce';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { formatDistance } from '@/lib/time';
import { useTheme } from '@/theme/ThemeProvider';

/**
 * Inline location-permission card over the map (pen `x6vdz`). While the system can still ask,
 * its question is the only way on (App Store rule for a view shown before it).
 */
export function LocationPermissionCard({
  canAskAgain,
  onAllow,
  onOpenSettings,
  onDismiss,
}: {
  canAskAgain: boolean;
  onAllow: () => void;
  onOpenSettings: () => void;
  onDismiss: () => void;
}) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;
  return (
    <Glass radius={20} contentStyle={styles.cardContent}>
      <View style={styles.iconWrap}>
        <PulseMotif size={72} rings={2} animated={false} style={styles.pulse} />
        <View style={[styles.iconBubble, { backgroundColor: colors.primaryFixed }]}>
          <MaterialCommunityIcons name="map-marker-off-outline" size={22} color={colors.primaryInk} />
        </View>
      </View>
      <AppText variant="titleMd" align="center">
        {t('map.permission.title')}
      </AppText>
      <AppText variant="bodySm" align="center" color={colors.onSurfaceVariant}>
        {t('map.permission.body')}
      </AppText>
      <Button
        label={canAskAgain ? t('common.next') : t('map.permission.openSettings')}
        size="md"
        style={styles.centerCta}
        onPress={canAskAgain ? onAllow : onOpenSettings}
      />
      {canAskAgain ? null : (
        <Button
          label={t('common.notNow')}
          variant="ghost"
          size="sm"
          style={styles.centerCta}
          onPress={onDismiss}
        />
      )}
    </Glass>
  );
}

/** Daily view-limit reached (gentle wall, brief §9.1). */
export function ViewLimitCard({
  level,
  limit,
  onLevelUp,
}: {
  level: number;
  limit: number;
  onLevelUp: () => void;
}) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;
  const title = t('map.viewLimit.title');
  const body = t('map.viewLimit.body', { level, limit });
  return (
    <Glass radius={20} contentStyle={styles.cardContent}>
      <View style={[styles.iconBubble, { backgroundColor: colors.surfaceContainer2 }]}>
        <MaterialCommunityIcons name="eye-off-outline" size={22} color={colors.tertiary} />
      </View>
      <Spoken message={sentences(title, body)} style={styles.cardText}>
        <AppText variant="titleMd" align="center">
          {title}
        </AppText>
        <AppText variant="bodySm" align="center" color={colors.onSurfaceVariant}>
          {body}
        </AppText>
      </Spoken>
      <Button
        label={t('map.viewLimit.cta')}
        size="md"
        variant="tonal"
        style={styles.centerCta}
        onPress={onLevelUp}
      />
    </Glass>
  );
}

/**
 * No position (#683): permission refused or no fix. Says so, points to area search, and
 * offers the settings when the OS will not ask again. `approximate`: only a rough position is
 * allowed, so nearby results around it can be wrong.
 */
export function LocationUnavailableCard({
  reason,
  onOpenSettings,
  onDismiss,
}: {
  reason: 'denied' | 'unavailable' | 'approximate';
  onOpenSettings?: () => void;
  onDismiss: () => void;
}) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;
  const message = t(
    reason === 'denied'
      ? 'map.location.denied'
      : reason === 'approximate'
        ? 'map.location.approximate'
        : 'map.location.unavailable',
  );
  return (
    <Glass radius={16} contentStyle={styles.noticeContent}>
      <Spoken message={message} accessibilityRole="alert" style={styles.noticeText}>
        <MaterialCommunityIcons name="map-marker-off-outline" size={20} color={colors.tertiary} />
        <AppText variant="bodySm" style={styles.noticeBody}>
          {message}
        </AppText>
      </Spoken>
      <View style={styles.noticeActions}>
        {onOpenSettings ? (
          <Button
            label={t('map.permission.openSettings')}
            size="sm"
            variant="tonal"
            onPress={onOpenSettings}
          />
        ) : null}
        <Button label={t('common.close')} size="sm" variant="ghost" onPress={onDismiss} />
      </View>
    </Glass>
  );
}

/**
 * A discovery read that loaded nothing failed (#683): says why — offline, rate limited or
 * an error — instead of an empty map, and offers a retry.
 */
export function DiscoveryErrorCard({
  message,
  retryAccessibilityLabel,
  onRetry,
}: {
  message: string;
  /** Names the search that is asked again when the visible words do not. */
  retryAccessibilityLabel?: string;
  onRetry: () => void;
}) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;
  return (
    <Glass radius={16} contentStyle={styles.noticeContent}>
      <Spoken message={message} accessibilityRole="alert" style={styles.noticeText}>
        <MaterialCommunityIcons name="alert-circle-outline" size={20} color={colors.error} />
        <AppText variant="bodySm" style={styles.noticeBody}>
          {message}
        </AppText>
      </Spoken>
      <Button
        label={t('map.state.retry')}
        size="sm"
        variant="tonal"
        onPress={onRetry}
        accessibilityLabel={retryAccessibilityLabel}
      />
    </Glass>
  );
}

/**
 * A background refetch failed (#669): the cached results stay on the map, and the user
 * learns they may be out of date and can retry.
 */
export function MapRefreshFailedCard({
  onRetry,
}: {
  /** Asks again; resolves to whether that failed too. */
  onRetry: () => Promise<boolean>;
}) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;
  const message = t('map.refreshFailed.body');
  const [trying, setTrying] = useState(false);
  // A press that brings no more is a new message; a search that fails once more by itself is none.
  const [failedTries, setFailedTries] = useState(0);
  const retry = async () => {
    setTrying(true);
    const failed = await onRetry();
    setTrying(false);
    if (failed) setFailedTries((count) => count + 1);
  };
  return (
    <Glass radius={16} contentStyle={styles.noticeContent}>
      <Spoken key={failedTries} message={message} accessibilityRole="alert" style={styles.noticeText}>
        <MaterialCommunityIcons name="sync-alert" size={20} color={colors.tertiary} />
        <AppText variant="bodySm" style={styles.noticeBody}>
          {message}
        </AppText>
      </Spoken>
      <Button
        label={t('map.refreshFailed.retry')}
        size="sm"
        variant="tonal"
        loading={trying}
        onPress={() => void retry()}
      />
    </Glass>
  );
}

/**
 * The spot whose sheet was open left the results by itself: somebody took it, or its time ran out.
 * It stays until it is closed: a driver on the way there looks at the phone only now and then.
 */
export function SpotGoneCard({
  nearestMeters,
  onOpenNearest,
  onDismiss,
}: {
  /** How far the nearest other spot is; null without one. */
  nearestMeters: number | null;
  onOpenNearest: () => void;
  onDismiss: () => void;
}) {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const { colors } = theme;
  const message = t('map.spotGone');
  return (
    <Glass radius={16} contentStyle={styles.noticeContent}>
      <Spoken message={message} accessibilityRole="alert" style={styles.noticeText}>
        <MaterialCommunityIcons name="map-marker-remove-outline" size={20} color={colors.tertiary} />
        <AppText variant="bodySm" style={styles.noticeBody}>
          {message}
        </AppText>
      </Spoken>
      <View style={[styles.noticeActions, styles.wrap]}>
        {nearestMeters !== null ? (
          <Button
            label={t('map.spotGone.nearest', { distance: formatDistance(nearestMeters, locale) })}
            size="sm"
            variant="tonal"
            wrapLabel
            onPress={onOpenNearest}
          />
        ) : null}
        <Button label={t('common.close')} size="sm" variant="ghost" onPress={onDismiss} />
      </View>
    </Glass>
  );
}

const styles = StyleSheet.create({
  cardContent: { padding: 18, gap: 8, alignItems: 'center' },
  cardText: { gap: 8 },
  noticeContent: { paddingVertical: 10, paddingHorizontal: 14, gap: 8 },
  noticeText: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  noticeBody: { flex: 1 },
  noticeActions: { flexDirection: 'row', gap: 8 },
  wrap: { flexWrap: 'wrap' },
  // Non-block buttons self-align flex-start; recenter inside the card column.
  centerCta: { alignSelf: 'center' },
  iconWrap: { width: 76, height: 76, alignItems: 'center', justifyContent: 'center' },
  pulse: { position: 'absolute' },
  iconBubble: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
