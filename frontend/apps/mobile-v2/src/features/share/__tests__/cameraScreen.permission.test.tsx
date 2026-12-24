import { act, fireEvent, screen, within } from '@testing-library/react-native';
import { AppState, ScrollView, type AppStateStatus } from 'react-native';
import { tr } from '@/i18n/translations';
import { ToastProvider } from '@/providers/ToastProvider';
import { renderWithProviders } from '@/test/renderWithProviders';
import { PhotoTooSmallError } from '../photoTooSmall';
import ShareCameraScreen from '../../../../app/(main)/share/camera';

interface MockPermission {
  granted: boolean;
  canAskAgain: boolean;
  status: 'undetermined' | 'denied' | 'granted';
}

const REFUSED_FOR_GOOD: MockPermission = { granted: false, canAskAgain: false, status: 'denied' };
const mockPermission: { current: MockPermission } = { current: REFUSED_FOR_GOOD };
const mockRequestPermission = jest.fn();
const mockGetPermission = jest.fn();
const mockTakePicture = jest.fn();
const mockBack = jest.fn();
const mockOpenSettings = jest.fn(async () => undefined);
const mockPickImage = jest.fn();

jest.mock('expo-camera', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  const CameraView = React.forwardRef(function CameraView(_props: unknown, ref: unknown) {
    React.useImperativeHandle(ref, () => ({ takePictureAsync: mockTakePicture }));
    return <View testID="camera-view" />;
  });
  return {
    CameraView,
    PermissionStatus: { UNDETERMINED: 'undetermined', DENIED: 'denied', GRANTED: 'granted' },
    useCameraPermissions: () => [mockPermission.current, mockRequestPermission, mockGetPermission],
  };
});

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: mockBack, push: jest.fn(), replace: jest.fn() }),
}));

jest.mock('@/features/share/pickMedia', () => ({
  openAppSettings: () => mockOpenSettings(),
  pickImageFromGallery: () => mockPickImage(),
}));

const mockPrepareImage = jest.fn();
const mockDeleteDraftPhoto = jest.fn();

jest.mock('@/features/share/prepareImage', () => ({
  prepareImage: (...args: unknown[]) => mockPrepareImage(...args),
  deleteAppOwnedDraftPhoto: (uri: string) => mockDeleteDraftPhoto(uri),
}));

describe('share camera screen without the camera permission', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPermission.current = REFUSED_FOR_GOOD;
    mockPrepareImage.mockResolvedValue({ uri: 'file:///prepared.jpg', width: 800, height: 600 });
  });

  // App Store: a page shown before the system's question has one button, which leads to it.
  it('has one button before the first question, and pressing it asks the system', () => {
    mockPermission.current = { granted: false, canAskAgain: true, status: 'undetermined' };
    renderWithProviders(<ShareCameraScreen />);
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName(tr['common.next']);
    fireEvent.press(buttons[0]);
    expect(mockRequestPermission).toHaveBeenCalledTimes(1);
    expect(mockOpenSettings).not.toHaveBeenCalled();
  });

  it('keeps its buttons within reach at a large text size: the page scrolls', () => {
    renderWithProviders(<ShareCameraScreen />);
    const page = within(screen.UNSAFE_getByType(ScrollView));
    expect(page.getByText(tr['share.camera.permissionTitle'])).toBeOnTheScreen();
    expect(page.getByRole('button', { name: tr['common.back'] })).toBeOnTheScreen();
  });

  it('opens Settings when the system will not ask again', () => {
    renderWithProviders(<ShareCameraScreen />);
    fireEvent.press(screen.getByRole('button', { name: tr['map.permission.openSettings'] }));
    expect(mockOpenSettings).toHaveBeenCalledTimes(1);
    expect(mockRequestPermission).not.toHaveBeenCalled();
  });

  it('asks the system again while it still can, and names the other ways to a photo', () => {
    mockPermission.current = { granted: false, canAskAgain: true, status: 'denied' };
    renderWithProviders(<ShareCameraScreen />);
    expect(screen.getByRole('button', { name: tr['share.source.gallery'] })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: tr['common.back'] })).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('button', { name: tr['common.next'] }));
    expect(mockRequestPermission).toHaveBeenCalledTimes(1);
    expect(mockOpenSettings).not.toHaveBeenCalled();
  });

  it('shows a photo picked from the gallery instead of dropping it', async () => {
    mockPickImage.mockResolvedValue({
      status: 'picked',
      asset: { uri: 'file:///gallery.jpg', width: 1200, height: 900 },
    });
    renderWithProviders(<ShareCameraScreen />);
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['share.source.gallery'] }));
    });
    expect(screen.getByRole('button', { name: tr['share.camera.use'] })).toBeOnTheScreen();
    expect(screen.queryByText(tr['share.camera.permissionTitle'])).toBeNull();
  });

  it('reads the permission again when the app comes back from Settings', () => {
    const listeners: ((state: AppStateStatus) => void)[] = [];
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      listeners.push(listener as (state: AppStateStatus) => void);
      return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>;
    });
    try {
      renderWithProviders(<ShareCameraScreen />);
      act(() => listeners.forEach((listener) => listener('active')));
      expect(mockGetPermission).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('share camera screen shutter', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPermission.current = { granted: true, canAskAgain: true, status: 'granted' };
    mockPrepareImage.mockResolvedValue({ uri: 'file:///prepared.jpg', width: 800, height: 600 });
  });

  it('takes one picture for a double tap', async () => {
    let finish: (value: unknown) => void = () => undefined;
    mockTakePicture.mockImplementation(
      () => new Promise((resolve) => {
        finish = resolve;
      }),
    );
    renderWithProviders(<ShareCameraScreen />);
    const shutter = screen.getByRole('button', { name: tr['share.source.camera'] });
    fireEvent.press(shutter);
    fireEvent.press(shutter);
    await act(async () => {
      finish({ uri: 'file:///shot.jpg', width: 4000, height: 3000 });
    });
    expect(mockTakePicture).toHaveBeenCalledTimes(1);
  });

  it('says why a too small photo cannot be used and goes back to the camera', async () => {
    mockTakePicture.mockResolvedValue({ uri: 'file:///shot.jpg', width: 400, height: 300 });
    mockPrepareImage.mockRejectedValue(new PhotoTooSmallError(400, 300));
    renderWithProviders(
      <ToastProvider>
        <ShareCameraScreen />
      </ToastProvider>,
    );
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['share.source.camera'] }));
    });
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['share.camera.use'] }));
    });
    expect(screen.getByText(tr['apiError.IMAGE_TOO_SMALL'])).toBeOnTheScreen();
    expect(screen.queryByText(tr['common.error.generic'])).toBeNull();
    expect(screen.queryByRole('button', { name: tr['share.camera.use'] })).toBeNull();
    expect(screen.getByRole('button', { name: tr['share.source.camera'] })).toBeOnTheScreen();
  });

  it('deletes the prepared copy when the screen closed while it was being prepared', async () => {
    mockTakePicture.mockResolvedValue({ uri: 'file:///shot.jpg', width: 4000, height: 3000 });
    let finish: (value: unknown) => void = () => undefined;
    mockPrepareImage.mockImplementation(
      () => new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const view = renderWithProviders(<ShareCameraScreen />);
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['share.source.camera'] }));
    });
    fireEvent.press(screen.getByRole('button', { name: tr['share.camera.use'] }));
    // Android Back closes the screen while the photo is prepared.
    view.unmount();
    await act(async () => {
      finish({ uri: 'file:///draft/prepared.jpg', width: 800, height: 600 });
    });
    expect(mockDeleteDraftPhoto).toHaveBeenCalledWith('file:///draft/prepared.jpg');
    expect(mockBack).not.toHaveBeenCalled();
  });
});
