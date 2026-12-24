import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeInUp, FadeOutUp, LinearTransition } from 'react-native-reanimated';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { SpokenText } from '@/components/ui/Spoken';
import { useT } from '@/i18n/LocaleProvider';
import { darkColors, lightColors, radius, shadows, type ThemeColors } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';

/**
 * Lightweight snackbar system (inverse-surface pills per brief §7.13).
 * `useToast().show('…')` — goes by itself once it could be read, or on a press; stacks up to 3.
 */
export type ToastTone = 'neutral' | 'success' | 'error';

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

interface ToastContextValue {
  show: (message: string, tone?: ToastTone) => void;
}

const ToastContext = createContext<ToastContextValue>({ show: () => undefined });

const TONE_ICON: Record<ToastTone, keyof typeof MaterialCommunityIcons.glyphMap> = {
  neutral: 'information-outline',
  success: 'check-circle-outline',
  error: 'alert-circle-outline',
};

/**
 * Tone icon colours. The pill uses the inverse surface, so the icons take the opposite theme's
 * error and success inks, which are made for that surface.
 */
export function toastIconColor(tone: ToastTone, mode: 'light' | 'dark', colors: ThemeColors): string {
  const inverse = mode === 'dark' ? lightColors : darkColors;
  return tone === 'error' ? inverse.error : tone === 'success' ? inverse.secondary : colors.onInverseSurface;
}

/** Time to notice a message and to read it at the pace of subtitles: the rule of the web (`lib/toast.ts`). */
const readingTime = (message: string) => Math.max(4_000, 2_000 + 60 * message.length);

/** The least for an error: often nothing else on the screen says that something did not happen. */
const ERROR_TIME = 10_000;

export function toastTime(message: string, tone: ToastTone): number {
  return tone === 'error' ? Math.max(ERROR_TIME, readingTime(message)) : readingTime(message);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const counter = useRef(0);
  const insets = useSafeAreaInsets();

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const show = useCallback(
    (message: string, tone: ToastTone = 'neutral') => {
      counter.current += 1;
      const id = counter.current;
      setToasts((current) => [
        // The same message again takes the place of the one that is still there.
        ...current.filter((toast) => toast.message !== message || toast.tone !== tone).slice(-2),
        { id, message, tone },
      ]);
    },
    [],
  );

  const value = useMemo(() => ({ show }), [show]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <View pointerEvents="box-none" style={[styles.host, { top: insets.top + 8 }]}>
        {toasts.map((toast) => (
          <Toast key={toast.id} toast={toast} onDismiss={dismiss} />
        ))}
      </View>
    </ToastContext.Provider>
  );
}

function Toast({ toast, onDismiss }: { toast: ToastItem; onDismiss: (id: number) => void }) {
  const theme = useTheme();
  const t = useT();
  const { id, message, tone } = toast;
  useEffect(() => {
    const timer = setTimeout(() => onDismiss(id), toastTime(message, tone));
    return () => clearTimeout(timer);
  }, [id, message, tone, onDismiss]);
  return (
    <Animated.View
      entering={FadeInUp.duration(250)}
      exiting={FadeOutUp.duration(200)}
      layout={LinearTransition.duration(200)}
      style={[styles.toast, { backgroundColor: theme.colors.inverseSurface }, shadows.ambientDeep]}
    >
      <Pressable
        onPress={() => onDismiss(id)}
        accessibilityRole="button"
        accessibilityLabel={message}
        accessibilityHint={t('common.toastHint')}
        style={styles.inner}
      >
        <MaterialCommunityIcons
          name={TONE_ICON[tone]}
          size={18}
          color={toastIconColor(tone, theme.mode, theme.colors)}
        />
        {/* Each message is a live region of its own: with one around all of them a new one read the old ones again. */}
        <SpokenText variant="bodyMd" color={theme.colors.onInverseSurface} style={styles.message}>
          {message}
        </SpokenText>
        <MaterialCommunityIcons name="close" size={18} color={theme.colors.onInverseSurface} />
      </Pressable>
    </Animated.View>
  );
}

export function useToast(): ToastContextValue {
  return useContext(ToastContext);
}

const styles = StyleSheet.create({
  host: {
    position: 'absolute',
    left: 16,
    right: 16,
    alignItems: 'center',
    gap: 8,
    zIndex: 100,
  },
  toast: {
    borderRadius: radius.card,
    maxWidth: 480,
    width: '100%',
  },
  inner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 48,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  message: { flex: 1 },
});
