import type { ReactElement } from 'react';
import { StyleSheet } from 'react-native';
import { act, screen } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos, liveRegionOf } from '@/test/screenReader';
import { useShareDraftStore } from '../state/shareDraftStore';
import { DetailsStep } from '../steps/DetailsStep';
import { PhotoStep } from '../steps/PhotoStep';
import { ReviewStep } from '../steps/ReviewStep';

const draft = () => useShareDraftStore.getState();
const upload = (...state: Parameters<ReturnType<typeof draft>['setUpload']>) =>
  act(() => draft().setUpload(...state));

const STEPS: [string, () => ReactElement][] = [
  [
    'the photo step',
    () => (
      <PhotoStep onRetake={jest.fn()} onPickGallery={jest.fn()} onCancelUpload={jest.fn()} onRetryUpload={jest.fn()} />
    ),
  ],
  ['the last step', () => <ReviewStep onRetryUpload={jest.fn()} />],
];

afterEach(() => jest.restoreAllMocks());

/** AY-16: the check of the photo went on, failed or found a duplicate without a word. */
describe.each(STEPS)('the photo on its way, on %s', (_name, step) => {
  beforeEach(() => {
    act(() => {
      draft().reset();
      draft().setPhoto({ uri: '/doc/parkio-store/draft-photo-1.jpg', width: 100, height: 80 });
      draft().setUpload('uploading', 0);
    });
  });

  it('is said where it stands, and not with every percent', () => {
    const said = listenOnIos();
    renderWithProviders(step());
    upload('uploading', 0.3);
    upload('uploading', 0.7);
    expect(liveRegionOf(screen.getByText('Yükleniyor… %70'))).toBeNull();
    expect(said()).toEqual([]);

    upload('scanning', 1);
    expect(liveRegionOf(screen.getByText('Güvenlik taraması…'))).not.toBeNull();
    expect(said()).toEqual(['Güvenlik taraması…']);
  });

  it.each([
    ['offline', 'Bağlantı yok — bağlanınca otomatik yüklenecek.'],
    ['failed', 'Yükleme başarısız'],
    ['duplicate', 'Bu fotoğraf daha önce kullanıldı. Yeni bir fotoğraf çekin veya başka bir fotoğraf seçin.'],
    ['cancelled', 'Yükleme iptal edildi'],
  ] as const)('is said to be %s, once', (phase, words) => {
    const said = listenOnIos();
    const view = renderWithProviders(step());
    upload(phase);
    expect(liveRegionOf(screen.getByText(words))).not.toBeNull();
    view.rerender(step());
    expect(said()).toEqual([words]);
  });

  it('is said to be ready, once', () => {
    const said = listenOnIos();
    const view = renderWithProviders(step());
    upload('scanning', 1);
    act(() => draft().setMediaId('0b8f6c3a-0000-4000-8000-000000000011'));
    upload('ready', 1);
    expect(liveRegionOf(screen.getByText('Fotoğraf hazır'))).not.toBeNull();
    view.rerender(step());
    expect(said()).toEqual(['Güvenlik taraması…', 'Fotoğraf hazır']);
  });

  it('is said to have failed again after another try', () => {
    const said = listenOnIos();
    renderWithProviders(step());
    upload('failed');
    upload('uploading', 0);
    upload('failed');
    expect(said()).toEqual(['Yükleme başarısız', 'Yükleme başarısız']);
  });

  // At 320 dp and 200 % the words were left a strip a few letters wide beside the button.
  it('has the button below the words where one line has no room for both', () => {
    renderWithProviders(step());
    upload('failed');
    const words = screen.getByText('Yükleme başarısız');
    let row = words.parent;
    while (row && typeof row.type !== 'string') row = row.parent;
    expect(StyleSheet.flatten(row?.props.style)).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap' });
    expect(StyleSheet.flatten(words.props.style)).toMatchObject({ flexBasis: 130, flexGrow: 1, flexShrink: 1 });
  });
});

it('gives no line on the last step to a photo that was ready before', () => {
  act(() => {
    draft().reset();
    draft().setUpload('ready', 1);
  });
  const said = listenOnIos();
  renderWithProviders(<ReviewStep onRetryUpload={jest.fn()} />);
  expect(screen.queryByText('Fotoğraf hazır')).toBeNull();
  expect(said()).toEqual([]);
});

it('says that a risky place cannot be shared', () => {
  act(() => draft().reset());
  const said = listenOnIos();
  renderWithProviders(<DetailsStep onEditLocation={jest.fn()} />);
  expect(said()).toEqual([]);
  act(() => draft().setLegalStatus('ILLEGAL_OR_RISKY'));
  expect(liveRegionOf(screen.getByText('Riskli yerler paylaşılamaz'))).not.toBeNull();
  expect(said()).toEqual([expect.stringMatching(/^Riskli yerler paylaşılamaz\. \S/)]);
});
