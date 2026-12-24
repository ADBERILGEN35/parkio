import { appElements, appSources } from '@/test/jsx';

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;

/**
 * What a screen reader gets wrong, or does not get at all, without any test of the screen noticing:
 * those find a text by its words or its test id, whether anybody can hear it or not.
 */
describe('what the sources give a screen reader', () => {
  const elements = appElements();
  const sources = appSources();

  it('reads the whole app', () => {
    expect(elements.length).toBeGreaterThan(1500);
    expect(sources.some(({ file }) => file === 'app/(main)/(tabs)/map.tsx')).toBe(true);
  });

  // AY-15: the library calls every sheet "Bottom Sheet" and makes it one element, which hides all in it on an iPhone.
  it('opens the library of the dragged sheets in one place, and shows the title of each sheet', () => {
    expect(
      sources.filter(({ text }) => /["'`]@gorhom\/bottom-sheet\b/.test(text)).map(({ file }) => file),
    ).toEqual(['src/components/ui/DragSheet.tsx', 'src/providers/AppProviders.tsx']);

    const filesWith = (tag: string) =>
      new Set(elements.filter((element) => element.tag === tag).map(({ file }) => file));
    expect(filesWith('DragSheet').size).toBe(3);
    expect(filesWith('DragSheetTitle')).toEqual(filesWith('DragSheet'));
  });

  // AY-16: the role alone says nothing, on either platform.
  it('gives every alert a live region', () => {
    const silent = elements.filter(
      ({ tag, attributes }) =>
        attributes.accessibilityRole === '"alert"' &&
        !['Spoken', 'SpokenText'].includes(tag) &&
        attributes.accessibilityLiveRegion === undefined,
    );
    expect(silent.map(({ at }) => at)).toEqual([]);
  });

  // AY-16: iOS has no live regions.
  it('says on iOS what a live region says on Android', () => {
    const half = sources
      .filter(({ file }) => file !== 'src/components/ui/Spoken.tsx')
      .filter(
        ({ text }) =>
          count(text, /\baccessibilityLiveRegion=/g) >
          count(text, /\b(?:useAnnounceOnIos|announceForAccessibility(?:WithOptions)?)\(/g),
      );
    expect(half.map(({ file }) => file)).toEqual([]);
  });

  // AY-19: such a name takes the place of the texts in the box on Android, or is read besides them; iOS never says it.
  it('puts no name on a box whose texts are read by themselves', () => {
    const named = elements.filter(
      ({ tag, attributes, hasChildren }) =>
        /(?:^|\.|[a-z])View$/.test(tag) &&
        hasChildren &&
        attributes.accessibilityLabel !== undefined &&
        attributes.accessible === undefined &&
        attributes.accessibilityRole !== '"progressbar"',
    );
    expect(named.map(({ at }) => at)).toEqual([]);
  });
});
