import { useState, type ReactNode } from 'react';
import { View, type ViewProps } from 'react-native';
import { useAnnounceOnIos } from './announce';
import { AppText, type AppTextProps } from './AppText';

export interface SpokenTextProps extends Omit<AppTextProps, 'children' | 'accessibilityLiveRegion'> {
  children: string;
  /** For a value that stands on the page from the start: only what it becomes later is said. */
  onlyChanges?: boolean;
  /** False while the text is no news. */
  spoken?: boolean;
}

/**
 * A text that is said when it appears or changes: Android reads the live region, iOS, which has
 * none, gets an announcement. The text is the region itself, so nothing beside it (a button, a
 * running number) says it again.
 */
export function SpokenText({ children, onlyChanges = false, spoken = true, ...text }: SpokenTextProps) {
  const message = text.accessibilityLabel ?? children;
  const changed = useChangedSinceFirst(message);
  const news = spoken && (changed || !onlyChanges);
  useAnnounceOnIos(news ? message : null, !onlyChanges);
  return (
    <AppText {...text} accessibilityLiveRegion={news ? 'polite' : undefined}>
      {children}
    </AppText>
  );
}

export interface SpokenProps extends Omit<
  ViewProps,
  'accessible' | 'accessibilityLabel' | 'accessibilityLiveRegion'
> {
  /** Everything the texts in the box say, in their order: what iOS announces. */
  message: string;
  /** The box shows no words (dots, a picture): the message is its name. */
  wordless?: boolean;
  /** For a box that stands on the page from the start: only what it becomes later is said. */
  onlyChanges?: boolean;
  /** False when the person has heard it already. */
  spoken?: boolean;
  children: ReactNode;
}

/**
 * Several texts that are one piece of news, read as one. Buttons and running numbers stay outside:
 * whatever changes in the box makes Android read all of it again.
 */
export function Spoken({
  message,
  wordless = false,
  onlyChanges = false,
  spoken = true,
  children,
  ...box
}: SpokenProps) {
  const changed = useChangedSinceFirst(message);
  const news = spoken && (changed || !onlyChanges);
  useAnnounceOnIos(news ? message : null, !onlyChanges);
  return (
    <View
      {...box}
      accessible
      accessibilityLabel={wordless ? message : undefined}
      accessibilityLiveRegion={news ? 'polite' : undefined}
    >
      {children}
    </View>
  );
}

function useChangedSinceFirst(message: string): boolean {
  const [first] = useState(message);
  const [changed, setChanged] = useState(false);
  if (!changed && message !== first) setChanged(true);
  return changed || message !== first;
}
