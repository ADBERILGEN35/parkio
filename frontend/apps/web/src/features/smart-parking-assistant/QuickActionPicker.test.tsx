import type { FavouriteDestination } from '@parkio/types';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/utils';
import { QuickActionsBar } from './QuickActionsBar';

const favourite = (id: string, label: string) =>
  ({ id, label, subtitle: 'İzmir', latitude: 38.42, longitude: 27.13 }) as unknown as FavouriteDestination;
const favourites = [favourite('fav-1', 'Kordon'), favourite('fav-2', 'Kemeraltı')];

vi.mock('@/data/hooks/useAssistantDestinationSources', () => {
  const none = { data: [], isSuccess: true };
  return { useAssistantDestinationSources: () => ({ saved: none, favourites: none, recents: none }) };
});

vi.mock('@/data/hooks/useQuickActionSources', () => ({
  useQuickActionSources: () => ({
    snapshot: { savedPlaces: [] },
    descriptors: [
      { kind: 'WORK', availability: 'UNCONFIGURED' },
      { kind: 'FAVOURITE_DESTINATIONS', availability: 'AVAILABLE', count: 2 },
    ],
    saved: { data: [] },
    favouriteDestinations: { data: favourites },
    favouriteParking: { data: [] },
    recentDestinations: { data: [] },
  }),
}));

function renderBar(onSelectDestination = vi.fn()) {
  const view = renderWithProviders(
    <QuickActionsBar
      enabled
      authenticated
      onSelectDestination={onSelectDestination}
      onParkedCar={vi.fn()}
      onSelectFavouriteParking={vi.fn()}
    />,
  );
  return { ...view, onSelectDestination, user: userEvent.setup() };
}
const trigger = () => screen.getByTestId('qa-favourite_destinations');

/** The picker is a part of the page under its button, not a dialog over it. */
describe('QuickActionsBar picker', () => {
  it('opens as a named group that takes the focus, and says so on its button', async () => {
    const { container, user } = renderBar();
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');

    await user.click(trigger());

    const picker = screen.getByRole('group', { name: 'Favourite places' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(picker).toHaveFocus();
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    expect(trigger()).toHaveAttribute('aria-controls', picker.id);
    expect((await axe(container)).violations).toEqual([]);
  });

  it('closes on Escape from anywhere inside, and gives the focus back to its button', async () => {
    const { user } = renderBar();
    await user.click(trigger());
    await user.tab();
    await user.tab();
    expect(screen.getByRole('button', { name: /Kordon/ })).toHaveFocus();

    await user.keyboard('{Escape}');

    expect(screen.queryByTestId('assistant-quick-action-picker')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes with its close button or its own button, focus back on the button', async () => {
    const { user } = renderBar();
    await user.click(trigger());
    const picker = screen.getByTestId('assistant-quick-action-picker');
    await user.click(within(picker).getByRole('button', { name: 'Close Favourite places' }));
    expect(screen.queryByTestId('assistant-quick-action-picker')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();

    await user.click(trigger());
    await user.click(trigger());
    expect(screen.queryByTestId('assistant-quick-action-picker')).not.toBeInTheDocument();
  });

  it('chooses a place with the keyboard', async () => {
    const { user, onSelectDestination } = renderBar();
    await user.click(trigger());
    await user.tab();
    await user.tab();
    await user.keyboard('{Enter}');
    expect(onSelectDestination).toHaveBeenCalledTimes(1);
    expect(onSelectDestination.mock.calls[0]![0]).toMatchObject({ label: 'Kordon' });
    expect(trigger()).toHaveFocus();
  });

  it('gives the focus back when the search for a work address closes', async () => {
    const { user } = renderBar();
    await user.click(screen.getByTestId('qa-work'));
    await waitFor(() => expect(screen.getByRole('combobox')).toHaveFocus());
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByTestId('qa-work')).toHaveFocus();
  });
});
