import { fireEvent, screen, within } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import ShareCameraScreen from '../../../../app/(main)/share/camera';

interface MockPermission {
  granted: boolean;
  canAskAgain: boolean;
}

const mockPermission: { current: MockPermission } = { current: { granted: false, canAskAgain: false } };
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

describe('share camera screen controls', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPermission.current = { granted: true, canAskAgain: true };
  });

  it('names the flash button by what it will do', () => {
    renderWithProviders(<ShareCameraScreen />);
    fireEvent.press(screen.getByRole('button', { name: tr['share.camera.flashOn'] }));
    expect(screen.getByRole('button', { name: tr['share.camera.flashOff'] })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: tr['share.camera.flashOn'] })).not.toBeOnTheScreen();
  });

  // Over the camera image the icons stay light whatever the theme, or they vanish on a dark scene.
  it.each([
    ['close', tr['common.close']],
    ['flash', tr['share.camera.flashOn']],
    ['gallery', tr['share.source.gallery']],
  ])('draws the %s icon light on the camera image', (_name, label) => {
    renderWithProviders(<ShareCameraScreen />);
    const button = screen.getByRole('button', { name: label });
    const icons = within(button)
      .UNSAFE_queryAllByProps({})
      .filter((node) => typeof (node.props as { name?: unknown }).name === 'string');
    expect(icons.length).toBeGreaterThan(0);
    expect(icons.map((icon) => (icon.props as { color?: unknown }).color)).toEqual(icons.map(() => '#FFFFFF'));
  });
});
