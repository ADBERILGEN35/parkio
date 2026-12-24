import type { GeocodeResult } from '@parkio/types';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { PlaceSearch } from './PlaceSearch';

const BUSY = 'Search is busy right now. Try again in a moment.';

function place(id: string, primary: string): GeocodeResult {
  return { id, primary, secondary: 'İzmir', displayName: `${primary}, İzmir`, lat: 38.42, lng: 27.14 };
}

const konakMatches = [place('1', 'Konak'), place('2', 'Konak Mahallesi')];

/** Serves each answer in turn, then repeats the last one, and counts the requests. */
function serveSearch(...answers: object[]) {
  const calls = { count: 0 };
  server.use(
    http.get(`${API_BASE}/geocoding/search`, () => {
      const answer = answers[Math.min(calls.count, answers.length - 1)];
      calls.count += 1;
      return HttpResponse.json(answer);
    }),
  );
  return calls;
}

async function typeKonak() {
  const input = screen.getByLabelText('Search location');
  await userEvent.setup().type(input, 'Konak');
  return input;
}

describe('PlaceSearch', () => {
  it('keeps several matches listed, without asking again, when the search button is pressed', async () => {
    const calls = serveSearch({ results: konakMatches });
    const onSelect = vi.fn();
    renderWithProviders(<PlaceSearch onSelect={onSelect} />);
    const input = await typeKonak();
    await screen.findByRole('option', { name: /Konak Mahallesi/ });

    await userEvent.setup().click(screen.getByRole('button', { name: 'Search' }));
    // Longer than the delay after which a blurred field closes its list.
    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(input).toHaveFocus();
    expect(calls.count).toBe(1);
    expect(onSelect).not.toHaveBeenCalled();
    expect(input).toHaveAttribute('maxlength', '256');
  });

  it('asks again on submit once the area to prefer has changed', async () => {
    const calls = serveSearch({ results: konakMatches });
    function Page() {
      const [near, setNear] = useState({ lat: 38.4, lng: 27.1 });
      return (
        <>
          <PlaceSearch onSelect={() => undefined} near={near} />
          <button type="button" onClick={() => setNear({ lat: 39.9, lng: 32.9 })}>
            Move
          </button>
        </>
      );
    }
    renderWithProviders(<Page />);
    await typeKonak();
    await screen.findByRole('option', { name: /Konak Mahallesi/ });

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Move' }));
    await user.click(screen.getByRole('button', { name: 'Search' }));

    await waitFor(() => expect(calls.count).toBe(2));
  });

  it('says that nothing was found after the search button is pressed', async () => {
    serveSearch({ results: [] });
    renderWithProviders(<PlaceSearch onSelect={() => undefined} />);
    await typeKonak();
    await screen.findByText('No places found');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Search' }));
    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(screen.getByText('No places found')).toBeInTheDocument();
  });

  it.each([
    ['en', 'Search location', 'No places found', 'Check the spelling.'],
    ['tr', 'Konum ara', 'Yer bulunamadı', 'Yazımı kontrol edin.'],
  ] as const)('says with an empty answer to check the spelling, %s (DQ-9)', async (locale, label, empty, hint) => {
    await withLocale(locale);
    serveSearch({ results: [] });
    renderWithProviders(<PlaceSearch onSelect={() => undefined} />);
    await userEvent.setup().type(screen.getByLabelText(label), 'Alsncak');

    const answer = (await screen.findByText(empty)).closest('[aria-live="polite"]');
    expect(answer).toHaveTextContent(hint);
  });

  it('shows that the search failed when the search button is pressed while it is failing', async () => {
    server.use(http.get(`${API_BASE}/geocoding/search`, () => HttpResponse.json({}, { status: 500 })));
    renderWithProviders(<PlaceSearch onSelect={() => undefined} />);
    await typeKonak();
    await screen.findByText('Could not load suggestions');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Search' }));
    await new Promise((resolve) => setTimeout(resolve, 600));

    expect(screen.getByText('Could not load suggestions')).toBeInTheDocument();
  });

  it('says the search is busy, not that nothing was found, and asks once more by itself', async () => {
    const calls = serveSearch({ results: [], degraded: true }, { results: konakMatches });
    renderWithProviders(<PlaceSearch onSelect={() => undefined} />);
    await typeKonak();

    expect(await screen.findByText(BUSY)).toBeInTheDocument();
    expect(screen.queryByText('No places found')).not.toBeInTheDocument();
    expect(
      await screen.findByRole('option', { name: /Konak Mahallesi/ }, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(calls.count).toBe(2);
  });

  it('keeps saying the search is busy when the second answer is degraded too', async () => {
    const calls = serveSearch({ results: [], degraded: true });
    renderWithProviders(<PlaceSearch onSelect={() => undefined} />);
    await typeKonak();

    await waitFor(() => expect(calls.count).toBe(2), { timeout: 4000 });
    expect(await screen.findByText(BUSY)).toBeInTheDocument();
    expect(screen.queryByText('No places found')).not.toBeInTheDocument();
  });

  it.each([
    ['en', 'Search location', "Address search isn't responding right now. Only known car parks are shown."],
    ['tr', 'Konum ara', 'Adres araması şu an yanıt vermiyor. Yalnızca bilinen otoparklar gösteriliyor.'],
  ] as const)('says that only car parks were searched, chooses none, and asks again with Enter, %s', async (locale, label, says) => {
    await withLocale(locale);
    const carPark = { ...place('car-park:1', 'Konak'), kind: 'CAR_PARK', facilityId: '5b0c2f0e-0000-4000-8000-000000000001' };
    const calls = serveSearch({ results: [carPark], degraded: true }, { results: [carPark], degraded: true }, { results: konakMatches });
    const onSelect = vi.fn();
    renderWithProviders(<PlaceSearch onSelect={onSelect} />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(label), 'Konak');

    expect((await screen.findByText(says)).closest('[aria-live="polite"]')).not.toBeNull();
    expect(screen.getAllByRole('option')).toHaveLength(1);

    // Its whole name was typed, but the street or the district of that name may be what is meant.
    await user.keyboard('{Enter}');
    await waitFor(() => expect(calls.count).toBe(2));
    expect(await screen.findByText(says)).toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();

    await user.keyboard('{Enter}');
    expect(await screen.findByRole('option', { name: /Konak Mahallesi/ })).toBeInTheDocument();
    expect(calls.count).toBe(3);
    expect(screen.queryByText(says)).not.toBeInTheDocument();
  });

  it.each([
    ['en', 'Search location', 'Type at least 3 characters', 'Could not load suggestions'],
    ['tr', 'Konum ara', 'En az 3 karakter yazın', 'Öneriler yüklenemedi'],
  ] as const)(
    'asks for three characters instead of sending two and reporting a failure, %s (CT-4)',
    async (locale, label, hint, failure) => {
      await withLocale(locale);
      let requests = 0;
      server.use(
        http.get(`${API_BASE}/geocoding/search`, () => {
          requests += 1;
          return HttpResponse.json({ message: 'Query must be between 3 and 256 characters.' }, { status: 400 });
        }),
      );
      renderWithProviders(<PlaceSearch onSelect={() => undefined} />);
      const input = screen.getByLabelText(label);
      const user = userEvent.setup();
      await user.type(input, 'Of{Enter}');
      // Longer than the wait before a failed lookup is sent again.
      await new Promise((resolve) => setTimeout(resolve, 400));

      expect(requests).toBe(0);
      expect(screen.queryByText(failure)).not.toBeInTheDocument();
      // The list opens with this text in it: only an alert is spoken when it arrives that way.
      expect(screen.getByRole('alert')).toHaveTextContent(hint);
      expect(input).toHaveFocus();
      expect(input).toHaveAttribute('aria-expanded', 'false');

      await user.type(input, '{Backspace}');
      expect(screen.queryByText(hint)).not.toBeInTheDocument();
    },
  );

  describe('pressed before the suggestions arrive', () => {
    /** Types and presses the button at once, while the typed lookup is still on its way. */
    async function typeAndSearchAtOnce(onSelect: (result: GeocodeResult) => void) {
      server.use(
        http.get(`${API_BASE}/geocoding/search`, async () => {
          await delay(200);
          return HttpResponse.json({ results: konakMatches });
        }),
      );
      renderWithProviders(<PlaceSearch onSelect={onSelect} />);
      const user = userEvent.setup();
      const input = screen.getByLabelText('Search location');
      await user.type(input, 'Konak');
      await user.click(screen.getByRole('button', { name: 'Search' }));
      return { user, input };
    }

    it('lists the matches, which a mouse can choose', async () => {
      const onSelect = vi.fn();
      const { user, input } = await typeAndSearchAtOnce(onSelect);

      const option = await screen.findByRole('option', { name: /Konak Mahallesi/ });
      await user.click(within(option).getByText('Konak Mahallesi'));

      expect(onSelect).toHaveBeenCalledWith(konakMatches[1], false);
      expect(input).toHaveValue('Konak Mahallesi');
    });

    it('lists the matches, which the keyboard can choose', async () => {
      const onSelect = vi.fn();
      const { user, input } = await typeAndSearchAtOnce(onSelect);
      await screen.findByRole('option', { name: /Konak Mahallesi/ });

      expect(input).toHaveFocus();
      await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');

      expect(onSelect).toHaveBeenCalledWith(konakMatches[1], true);
    });
  });

  it('names the province of places that share a name (E2E-WC-27)', async () => {
    serveSearch({
      results: [
        { ...place('1', 'Konak'), secondary: 'Konak', province: 'İzmir' },
        { ...place('2', 'Konak'), secondary: 'Derik', province: 'Mardin' },
        { ...place('3', 'Konak'), secondary: 'Banaz, Uşak', province: 'Uşak' },
        { ...place('4', 'Konak'), secondary: 'Ulus' },
      ],
    });
    renderWithProviders(<PlaceSearch onSelect={() => undefined} />);
    await typeKonak();
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.lastElementChild?.textContent)).toEqual([
      'Konak, İzmir',
      'Derik, Mardin',
      'Banaz, Uşak',
      'Ulus',
    ]);
  });

  it('gives answers that would read the same their full address (DQ-7)', async () => {
    const karsiyaka = { ...place('1', 'Karşıyaka'), secondary: 'Karşıyaka', province: 'İzmir' };
    serveSearch({
      results: [
        { ...karsiyaka, displayName: 'Karşıyaka, Örnekköy, Karşıyaka, İzmir', lat: 38.5 },
        place('2', 'Karşıyaka İskelesi'),
        { ...karsiyaka, id: '3', displayName: 'Karşıyaka, Tersane, Karşıyaka, İzmir', lat: 38.45 },
      ],
    });
    renderWithProviders(<PlaceSearch onSelect={() => undefined} />);
    await typeKonak();

    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.lastElementChild?.textContent)).toEqual([
      'Örnekköy, Karşıyaka, İzmir',
      'İzmir',
      'Tersane, Karşıyaka, İzmir',
    ]);
  });

  describe('a submitted search with one answer (DQ-7)', () => {
    const carPark = {
      ...place('car-park:1', 'Bostanlı Katlı Otopark'),
      kind: 'CAR_PARK',
      facilityId: '5b0c2f0e-0000-4000-8000-000000000001',
    };

    async function submit(text: string, answer: object) {
      serveSearch({ results: [answer] });
      const onSelect = vi.fn();
      renderWithProviders(<PlaceSearch onSelect={onSelect} />);
      const user = userEvent.setup();
      await user.type(screen.getByLabelText('Search location'), text);
      const option = await screen.findByRole('option');
      await user.keyboard('{Enter}');
      await act(() => new Promise((resolve) => setTimeout(resolve, 80)));
      return { user, option, onSelect };
    }

    it.each([
      ['a railway line', 'Taksim metro', place('1', 'M Taksim - Okmeydanı Metro Hattı')],
      ['a car park, when only its first word was typed', 'Bostanlı', carPark],
    ])('is listed, not chosen, when it is %s', async (_, text, answer) => {
      const { user, option, onSelect } = await submit(text, answer);

      expect(onSelect).not.toHaveBeenCalled();
      expect(option).toBeInTheDocument();

      await user.keyboard('{ArrowDown}{Enter}');
      expect(onSelect).toHaveBeenCalledWith(answer, true);
    });

    it.each([
      ['has the typed name, without its Turkish letters', 'cesme', place('1', 'Çeşme')],
      ['is the one place found for a slip of the finger', 'Alsncak', place('1', 'Alsancak')],
      ['is a car park whose whole name was typed', 'bostanli  katli otopark', carPark],
    ])('is chosen when it %s', async (_, text, answer) => {
      const { onSelect } = await submit(text, answer);

      expect(onSelect).toHaveBeenCalledWith(answer, true);
    });
  });

  it.each([
    ['en', 'Search location', 'Car park · İzmir'],
    ['tr', 'Konum ara', 'Otopark · İzmir'],
  ] as const)('says that an answer is a car park, %s (DQ-7)', async (locale, label, line) => {
    await withLocale(locale);
    serveSearch({ results: [{ ...place('car-park:1', 'Bostanlı Katlı Otopark'), kind: 'CAR_PARK' }] });
    renderWithProviders(<PlaceSearch onSelect={() => undefined} />);
    await userEvent.setup().type(screen.getByLabelText(label), 'Bostanlı');

    expect((await screen.findByRole('option')).lastElementChild).toHaveTextContent(line);
  });

  describe('a submitted search whose single answer comes late (WM-17)', () => {
    /** Types and submits "Konak", and returns what lets the held answer go. */
    async function submitAndHold(props: { questionRef?: { current: number } } = {}) {
      let answer: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      server.use(
        http.get(`${API_BASE}/geocoding/search`, async () => {
          await held;
          return HttpResponse.json({ results: [place('1', 'Konak')] });
        }),
      );
      const onSelect = vi.fn();
      renderWithProviders(<PlaceSearch onSelect={onSelect} {...props} />);
      const input = await typeKonak();
      fireEvent.submit(input);
      await screen.findByRole('status', { name: 'Searching places' });
      return {
        input,
        onSelect,
        answer: async () => {
          answer();
          await act(() => new Promise((resolve) => setTimeout(resolve, 80)));
        },
      };
    }

    it('takes it when nothing else happened', async () => {
      const { onSelect, answer } = await submitAndHold({ questionRef: { current: 4 } });
      await answer();
      expect(onSelect).toHaveBeenCalledTimes(1);
    });

    it('does not take it after Escape', async () => {
      const { input, onSelect, answer } = await submitAndHold();
      fireEvent.keyDown(input, { key: 'Escape' });
      await answer();
      expect(onSelect).not.toHaveBeenCalled();
      expect(input).toHaveValue('Konak');
    });

    it('does not take it after another choice on the page', async () => {
      const questionRef = { current: 4 };
      const { onSelect, answer } = await submitAndHold({ questionRef });
      questionRef.current += 1;
      await answer();
      expect(onSelect).not.toHaveBeenCalled();
    });
  });

  it('opens the list again after Escape without asking again', async () => {
    const calls = serveSearch({ results: konakMatches });
    renderWithProviders(<PlaceSearch onSelect={() => undefined} />);
    const input = await typeKonak();
    await screen.findByRole('option', { name: /Konak Mahallesi/ });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    fireEvent.keyDown(input, { key: 'ArrowDown' });

    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(calls.count).toBe(1);
  });

  describe('as a combobox', () => {
    it('owns a named listbox of options, says how many there are, and passes axe', async () => {
      serveSearch({ results: [place('1', 'Konak'), { ...place('2', 'Alsancak'), secondary: 'Alsancak' }] });
      const { container } = renderWithProviders(<PlaceSearch onSelect={() => undefined} />);
      const input = await typeKonak();

      const listbox = await screen.findByRole('listbox', { name: 'Search location' });
      expect(input).toHaveAttribute('aria-expanded', 'true');
      expect(input).toHaveAttribute('aria-controls', listbox.id);
      const options = within(listbox).getAllByRole('option');
      expect(options).toHaveLength(2);
      // A second line equal to the first is not read twice.
      expect(options[1]).toHaveAccessibleName('Alsancak');
      expect(within(options[1]).queryByRole('button')).not.toBeInTheDocument();
      expect(screen.getByText('2 places found').closest('[aria-live="polite"]')).not.toBeNull();

      fireEvent.keyDown(input, { key: 'ArrowDown' });
      expect(options[0]).toHaveAttribute('aria-selected', 'true');
      expect(input).toHaveAttribute('aria-activedescendant', options[0].id);
      expect(await axe(container)).toHaveNoViolations();

      fireEvent.keyDown(input, { key: 'Escape' });
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      expect(input).toHaveAttribute('aria-expanded', 'false');
      expect(input).not.toHaveAttribute('aria-activedescendant');
    });

    it('points at no list, and says it is collapsed, while there is none', async () => {
      server.use(
        http.get(`${API_BASE}/geocoding/search`, async () => {
          await delay(150);
          return HttpResponse.json({ results: [] });
        }),
      );
      renderWithProviders(<PlaceSearch onSelect={() => undefined} />);
      const input = await typeKonak();

      // Loading: the region that will speak the answer is already there, and empty.
      await screen.findByRole('status', { name: 'Searching places' });
      expect(input).toHaveAttribute('aria-expanded', 'false');
      const region = document.querySelector('[aria-live="polite"]');
      expect(region).toBeEmptyDOMElement();

      await screen.findByText('No places found');
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      expect(input).not.toHaveAttribute('aria-controls');
      expect(input).toHaveAttribute('aria-expanded', 'false');
      expect(region).toHaveTextContent('No places found');
    });

    it('says a failed lookup in the same polite region', async () => {
      server.use(http.get(`${API_BASE}/geocoding/search`, () => HttpResponse.json({}, { status: 500 })));
      renderWithProviders(<PlaceSearch onSelect={() => undefined} retry={false} />);
      const input = await typeKonak();

      const failure = await screen.findByText('Could not load suggestions');
      expect(failure.closest('[aria-live="polite"]')).not.toBeNull();
      expect(input).toHaveAttribute('aria-expanded', 'false');
    });
  });
});
