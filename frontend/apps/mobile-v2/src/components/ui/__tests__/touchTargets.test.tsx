import { StyleSheet, View, type Insets, type ViewStyle } from 'react-native';
import { fireEvent, screen } from '@testing-library/react-native';
import type { ReactTestInstance } from 'react-test-renderer';
import type { CaseAboutMe } from '@parkio/types';
import { SearchAreaChip } from '@/features/map/SearchAreaChip';
import { DecisionList } from '@/features/moderation/appeal/DecisionList';
import { ReportsWithoutCaseList } from '@/features/moderation/StaffReports';
import { MunicipalFilterEntry } from '@/features/municipal/MunicipalFilterSheet';
import { MunicipalSummaryBanner } from '@/features/municipal/MunicipalSummaryBanner';
import { DEFAULT_MUNICIPAL_MAP_FILTERS } from '@/features/municipal/municipalFilterModel';
import { MorningPromptModal } from '@/features/smart-return/MorningPromptModal';
import { tr } from '@/i18n/translations';
import { moderationApi } from '@/services/api';
import { renderWithProviders } from '@/test/renderWithProviders';
import { Button } from '../Button';
import { Chip } from '../Chip';
import { IconButton } from '../IconButton';
import { SegmentedControl } from '../SegmentedControl';
import { TextField } from '../TextField';

jest.mock('@/config/env', () => ({
  appConfig: { appEnv: 'development', isProductionLike: false, apiBaseUrl: 'http://localhost', features: {} },
}));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/services/api', () => ({ moderationApi: { getReportsWithoutCase: jest.fn() } }));

/** A finger needs 44 dp (Apple HIG; WCAG 2.5.5), whatever size the control is drawn at. */
const FINGER = 44;

const px = (value: unknown): number => (typeof value === 'number' ? value : 0);

/** The smallest height a control is drawn at: its own, or its content with the padding around it. */
function drawnHeight(node: ReactTestInstance): number {
  const inside = Math.max(
    0,
    ...node.children
      .filter((child): child is ReactTestInstance => typeof child !== 'string')
      .map(drawnHeight),
  );
  // A component passes its style on to the view it renders: only the view itself has a size.
  if (typeof node.type !== 'string') return inside;
  const style = (StyleSheet.flatten(node.props.style) ?? {}) as ViewStyle & { lineHeight?: number };
  const own = Math.max(px(style.height), px(style.minHeight), px(style.lineHeight));
  return Math.max(own, 2 * px(style.paddingVertical ?? style.padding) + inside);
}

function slopOf(node: ReactTestInstance): Required<Insets> {
  const slop = node.props.hitSlop as number | Insets | undefined;
  const all = typeof slop === 'number' ? { top: slop, bottom: slop, left: slop, right: slop } : slop;
  return { top: 0, bottom: 0, left: 0, right: 0, ...all };
}

function touchHeight(node: ReactTestInstance): number {
  const { top, bottom } = slopOf(node);
  return drawnHeight(node) + top + bottom;
}

describe('touch areas', () => {
  it.each([30, 32, 36, 38, 40, 44])('an icon button drawn at %i dp takes a finger', (size) => {
    renderWithProviders(<IconButton icon="close" size={size} accessibilityLabel="Kapat" onPress={jest.fn()} />);
    const button = screen.getByRole('button');
    const { top, bottom, left, right } = slopOf(button);
    expect([size + left + right, size + top + bottom]).toEqual([FINGER, FINGER]);
  });

  it('a larger icon button keeps its own size', () => {
    renderWithProviders(<IconButton icon="close" size={56} accessibilityLabel="Kapat" onPress={jest.fn()} />);
    expect(slopOf(screen.getByRole('button'))).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
  });

  it.each(['sm', 'md', 'lg'] as const)('a button of size %s takes a finger', (size) => {
    renderWithProviders(<Button label="Kaydet" size={size} onPress={jest.fn()} />);
    expect(touchHeight(screen.getByRole('button'))).toBeGreaterThanOrEqual(FINGER);
  });

  it.each(['sm', 'md'] as const)('a chip of size %s that can be chosen takes a finger', (size) => {
    renderWithProviders(<Chip label="5 dk" size={size} onPress={jest.fn()} />);
    const chip = screen.getByRole('button');
    expect(touchHeight(chip)).toBeGreaterThanOrEqual(FINGER);
    // Rows of chips are 8 dp apart: a larger area would take presses on the chip of the row above.
    expect(slopOf(chip).top).toBeLessThanOrEqual(8);
    expect(slopOf(chip).left).toBeLessThanOrEqual(4);
  });

  it('a chip that only says something stays as small as it was', () => {
    renderWithProviders(
      <View testID="row">
        <Chip label="Sokak" size="sm" />
      </View>,
    );
    expect(drawnHeight(screen.getByTestId('row'))).toBe(24);
  });

  it('a segment takes a finger', () => {
    renderWithProviders(
      <SegmentedControl options={[{ value: 'a', label: 'Uygun' }]} value="a" onChange={jest.fn()} />,
    );
    expect(touchHeight(screen.getByRole('button'))).toBeGreaterThanOrEqual(FINGER);
  });

  it('the eye of a password field takes a finger, and still shows the password', () => {
    renderWithProviders(<TextField label="Şifre" password value="secret" onChangeText={jest.fn()} />);
    const eye = screen.getByRole('button', { name: tr['auth.passwordShow'] });
    const { top, bottom, left, right } = slopOf(eye);
    expect(Math.min(20 + top + bottom, 20 + left + right)).toBeGreaterThanOrEqual(FINGER);
    fireEvent.press(eye);
    expect(screen.getByRole('button', { name: tr['auth.passwordHide'] })).toBeOnTheScreen();
  });

  it('the time in the morning question takes a finger', () => {
    renderWithProviders(
      <MorningPromptModal
        visible
        defaultTime="18:30:00"
        onYes={jest.fn()}
        onNo={jest.fn()}
        onDismiss={jest.fn()}
      />,
    );
    const time = screen.getByRole('button', { name: tr['smartReturn.today.editTime'] });
    expect(touchHeight(time)).toBeGreaterThanOrEqual(FINGER);
  });

  it('the link to the spot of a decision or a report takes a finger', async () => {
    const decision: CaseAboutMe = {
      id: 'case-1',
      reason: 'WRONG_LOCATION',
      resolutionAction: 'REJECT',
      resolvedAt: '2026-12-20T09:00:00Z',
      appealable: false,
      appealStatus: null,
      targetType: 'PARKING_SPOT',
      spotId: 'spot-1',
    };
    (moderationApi.getReportsWithoutCase as jest.Mock).mockResolvedValue([
      {
        id: 'report-1',
        reporterUserId: null,
        targetType: 'PARKING_SPOT',
        targetId: 'spot-1',
        reason: 'WRONG_LOCATION',
        description: null,
        caseId: null,
        createdAt: '2026-12-20T09:00:00Z',
      },
    ]);
    renderWithProviders(
      <>
        <DecisionList cases={[decision]} now={0} onAppeal={jest.fn()} onOpenSpot={jest.fn()} />
        <ReportsWithoutCaseList />
      </>,
    );
    await screen.findByTestId('staff-report-report-1');
    const links = screen.getAllByRole('link', { name: tr['reports.viewSpot'] });
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(touchHeight(link)).toBeGreaterThanOrEqual(FINGER);
    }
  });

  it('the small actions over the map take a finger', () => {
    const summary = { total: 0, live: 0, staticOnly: 0, staleLive: 0 } as never;
    renderWithProviders(
      <>
        <SearchAreaChip onPress={jest.fn()} />
        <MunicipalFilterEntry filters={DEFAULT_MUNICIPAL_MAP_FILTERS} onPress={jest.fn()} />
        <MunicipalSummaryBanner
          visible
          summary={summary}
          emptyReason={null}
          resultLimitReached={false}
          resultLimit={50}
          state="error"
          onRetry={jest.fn()}
        />
        <MunicipalSummaryBanner
          visible
          summary={summary}
          emptyReason="filtered"
          resultLimitReached={false}
          resultLimit={50}
          showReset
          onResetFilters={jest.fn()}
        />
      </>,
    );
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(4);
    for (const button of buttons) {
      expect(touchHeight(button)).toBeGreaterThanOrEqual(FINGER);
    }
  });
});
