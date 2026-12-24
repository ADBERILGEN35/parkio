import { fireEvent, screen } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { LocationPermissionCard } from '../MapCards';

const onAllow = jest.fn();
const onOpenSettings = jest.fn();
const onDismiss = jest.fn();

function renderCard(canAskAgain: boolean) {
  renderWithProviders(
    <LocationPermissionCard
      canAskAgain={canAskAgain}
      onAllow={onAllow}
      onOpenSettings={onOpenSettings}
      onDismiss={onDismiss}
    />,
  );
}

describe('location card over the map', () => {
  beforeEach(() => jest.clearAllMocks());

  // App Store: a view shown before the system's question has one button, which leads to it.
  it('has one button while the system can still ask, and pressing it asks', () => {
    renderCard(true);
    const buttons = screen.getAllByRole('button');

    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName(tr['common.next']);
    fireEvent.press(buttons[0]);
    expect(onAllow).toHaveBeenCalledTimes(1);
    expect(onOpenSettings).not.toHaveBeenCalled();
  });

  it('offers Settings, or to leave it, once only Settings can give the permission', () => {
    renderCard(false);

    fireEvent.press(screen.getByRole('button', { name: tr['map.permission.openSettings'] }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    fireEvent.press(screen.getByRole('button', { name: tr['common.notNow'] }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onAllow).not.toHaveBeenCalled();
  });
});
