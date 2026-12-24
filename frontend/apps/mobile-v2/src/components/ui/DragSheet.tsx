import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import BottomSheet, {
  useBottomSheet,
  type BottomSheetBackgroundProps,
  type BottomSheetProps,
} from '@gorhom/bottom-sheet';
import { useT } from '@/i18n/LocaleProvider';
import { radius, shadows } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';
import { SpokenText } from './Spoken';

// The only door to the library: a sheet made without this file has its English names again.
export {
  BottomSheetFlatList as DragSheetFlatList,
  BottomSheetScrollView as DragSheetScrollView,
} from '@gorhom/bottom-sheet';

export type DragSheetMethods = BottomSheet;

export interface DragSheetProps extends Pick<BottomSheetProps, 'index' | 'onChange' | 'style'> {
  ref?: Ref<DragSheetMethods>;
  /** What the sheet is about: said when it opens or shows another thing. Shown by `DragSheetTitle`. */
  title: string;
  /** From the lowest to the highest position. */
  snapPoints: (string | number)[];
  /** Dragging it down closes the sheet; `onChange` then gets -1. */
  enablePanDownToClose?: boolean;
  children: ReactNode;
}

const SheetContext = createContext({ title: '', raised: false, closable: false });

/**
 * A sheet that is dragged up over the map. The library makes the whole sheet one element called
 * "Bottom Sheet": on an iPhone nothing inside such an element can be reached, and Android reads the
 * English names of the sheet, its background and its grip. Here the content speaks for itself.
 */
export function DragSheet({
  ref,
  title,
  snapPoints,
  index = 0,
  enablePanDownToClose = false,
  onChange,
  style,
  children,
}: DragSheetProps) {
  const { colors } = useTheme();
  const [raised, setRaised] = useState(index > 0);
  const state = useMemo(
    () => ({ title, raised, closable: enablePanDownToClose }),
    [title, raised, enablePanDownToClose],
  );
  const handleChange = useCallback<NonNullable<BottomSheetProps['onChange']>>(
    (next, ...rest) => {
      setRaised(next > 0);
      onChange?.(next, ...rest);
    },
    [onChange],
  );
  return (
    <SheetContext.Provider value={state}>
      <BottomSheet
        ref={ref}
        // `null` switches the library's own name and role off; `undefined` would bring them back.
        accessible={false}
        accessibilityLabel={null}
        accessibilityRole={null}
        index={index}
        snapPoints={snapPoints}
        enablePanDownToClose={enablePanDownToClose}
        onChange={handleChange}
        style={style}
        backgroundComponent={SheetBackground}
        backgroundStyle={[
          { backgroundColor: colors.surface, borderRadius: radius.sheet },
          shadows.ambientDeep,
        ]}
        handleComponent={SheetGrip}
      >
        {children}
      </BottomSheet>
    </SheetContext.Provider>
  );
}

/** The heading of the sheet; every sheet shows it, so that opening it is heard. */
export function DragSheetTitle({ testID }: { testID?: string }) {
  const { title } = useContext(SheetContext);
  return (
    <SpokenText variant="titleMd" numberOfLines={2} accessibilityRole="header" testID={testID}>
      {title}
    </SpokenText>
  );
}

function SheetBackground({ style, pointerEvents }: BottomSheetBackgroundProps) {
  return (
    <View
      style={style}
      pointerEvents={pointerEvents}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}

/** Dragging is no gesture of a screen reader, and not everybody can do it: a press does the same. */
function SheetGrip() {
  const { colors } = useTheme();
  const t = useT();
  const { raised, closable } = useContext(SheetContext);
  const { expand, collapse, close } = useBottomSheet();
  return (
    <Pressable
      onPress={() => (raised ? collapse() : expand())}
      accessibilityRole="button"
      accessibilityLabel={t(raised ? 'sheet.collapse' : 'sheet.expand')}
      accessibilityActions={closable ? [{ name: 'close', label: t('common.close') }] : undefined}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === 'close') close();
      }}
      style={styles.grip}
    >
      <View style={[styles.bar, { backgroundColor: colors.outlineVariant }]} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  grip: { alignItems: 'center', padding: 10 },
  bar: { width: 36, height: 4, borderRadius: 4 },
});
