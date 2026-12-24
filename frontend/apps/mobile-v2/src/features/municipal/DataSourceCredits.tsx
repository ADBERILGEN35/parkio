import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { useT } from '@/i18n/LocaleProvider';
import { openLink } from '@/lib/openLink';
import { useToast } from '@/providers/ToastProvider';
import { useTheme } from '@/theme/ThemeProvider';

/** The three sources of the car park data, with the page of the licence that each one is published under. */
const LICENCES = [
  ['izmir', 'https://acikveri.bizizmir.com/tr/license'],
  ['istanbul', 'https://data.ibb.gov.tr/license'],
  ['openStreetMap', 'https://www.openstreetmap.org/copyright'],
] as const;

/** The credits that these licences ask for, behind the source line of a car park. */
export function DataSourceCredits() {
  const t = useT();
  const toast = useToast();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);

  const openLicence = async (url: string) => {
    if (!(await openLink(url))) {
      toast.show(t('legal.openFailed'), 'error');
    }
  };

  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={({ pressed }) => [styles.target, pressed && styles.pressed]}
      >
        <AppText variant="bodySm" color={colors.primaryInk} style={styles.label}>
          {t('map.municipal.credits.title')}
        </AppText>
        <MaterialCommunityIcons
          name={open ? 'chevron-up' : 'chevron-down'}
          size={18}
          color={colors.primaryInk}
        />
      </Pressable>
      {open ? (
        <>
          {LICENCES.map(([source, url]) => (
            <Pressable
              key={source}
              accessibilityRole="link"
              accessibilityHint={t('legal.opensInBrowser')}
              onPress={() => void openLicence(url)}
              style={({ pressed }) => [styles.target, pressed && styles.pressed]}
            >
              <AppText variant="bodySm" color={colors.primaryInk} style={styles.label}>
                {t(`map.municipal.credits.${source}`)}
              </AppText>
            </Pressable>
          ))}
          <AppText variant="bodySm" color={colors.onSurfaceVariant}>
            {t('map.municipal.credits.note')}
          </AppText>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  target: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 4 },
  pressed: { opacity: 0.6 },
  label: { flexShrink: 1 },
});
