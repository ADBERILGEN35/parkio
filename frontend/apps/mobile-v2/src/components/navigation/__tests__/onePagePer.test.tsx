import { useState } from 'react';
import { Text, TextInput } from 'react-native';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import * as nativeIntent from '../../../../app/+native-intent';
import { onePagePer } from '../onePagePer';

function Spot() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [note, setNote] = useState('');
  return (
    <>
      <Text>{`spot ${id}`}</Text>
      <TextInput accessibilityLabel="note" value={note} onChangeText={setNote} />
    </>
  );
}

// The object that the router itself reads: an import of this file would get a copy.
const linking = jest.requireMock('expo-linking') as { addEventListener: (...args: unknown[]) => unknown };

/** The router, its listener and the rules for web links are the real ones. */
describe('a web link to another spot while the page of a spot is open', () => {
  let arrive: (event: { url: string }) => unknown;
  beforeEach(() => {
    jest.spyOn(linking, 'addEventListener').mockImplementation((...args: unknown[]) => {
      if (args[0] === 'url') arrive = args[1] as typeof arrive;
      return { remove: () => undefined };
    });
  });
  afterEach(() => jest.restoreAllMocks());

  it('comes to the page that is open, which starts afresh', async () => {
    renderRouter(
      {
        _layout: () => <Stack />,
        '(main)/_layout': () => <Stack />,
        '(main)/index': () => <Text>map</Text>,
        '(main)/spots/[id]': onePagePer('id', Spot),
        '+native-intent': nativeIntent as never,
      },
      { initialUrl: '/' },
    );
    act(() => router.push('/spots/a'));
    fireEvent.changeText(screen.getByLabelText('note'), 'about a');

    await act(async () => {
      await arrive({ url: 'https://parkio.example/spots/b' });
    });
    expect(screen.getByText('spot b')).toBeOnTheScreen();
    expect(screen.getByLabelText('note').props.value).toBe('');
    // No second page: the way back leads to the map.
    act(() => router.back());
    expect(screen.getByText('map')).toBeOnTheScreen();
    expect(screen.queryByText(/^spot /)).toBeNull();
  });
});
