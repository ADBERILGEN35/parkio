import type { SpotRejection } from '@parkio/types';
import { act, fireEvent, screen, within } from '@testing-library/react-native';
import { DecisionBadge, DecisionCard } from '@/features/moderation/decision';
import { renderWithProviders } from '@/test/renderWithProviders';
import { writeJson } from '@/services/jsonStore';
import { useAuthStore } from '@/state/authStore';

const AI: SpotRejection = {
  code: 'CLEARLY_UNRELATED_CONTENT',
  message: 'Server snapshot',
  source: 'AI_POLICY',
  rejectedAt: '2026-07-29T12:00:00Z',
  rejectedBy: null,
  policyVersion: '2026-07-photo-policy-v3-recall',
};

const MODERATOR: SpotRejection = {
  code: 'MANUAL_MODERATOR_REJECTION',
  message: 'User uploaded a screenshot.',
  source: 'MODERATOR',
  rejectedAt: '2026-07-29T12:00:00Z',
  rejectedBy: '0b8f6c3a-1111-0000-0000-000000000099',
  policyVersion: null,
  moderatorNote: 'User uploaded a screenshot.',
};

const MIGRATION: SpotRejection = {
  code: 'LEGACY_POLICY_RESET',
  message: 'Old snapshot',
  source: 'SYSTEM_MIGRATION',
  rejectedAt: '2026-07-29T12:00:00Z',
  rejectedBy: null,
  policyVersion: '2026-07-photo-policy-v3-recall',
};

function signInAs(roles: string[]) {
  useAuthStore.getState().setSession({
    id: '0b8f6c3a-1111-0000-0000-000000000001',
    email: 'viewer@parkio.test',
    roles,
    status: 'ACTIVE',
    emailVerified: true,
  } as never);
}

describe('DecisionCard', () => {
  afterEach(async () => {
    act(() => useAuthStore.getState().clearSession());
    await writeJson('locale', 'tr');
  });

  it('hides when rejection is absent', () => {
    renderWithProviders(<DecisionCard rejection={null} />);
    expect(screen.queryByTestId('moderation-decision-card')).toBeNull();
  });

  it('renders AI decision with localized reason', () => {
    renderWithProviders(<DecisionCard rejection={AI} status="REJECTED" />);

    expect(screen.getByText('Otomatik kontrol sonucu')).toBeTruthy();
    expect(screen.getByTestId('spot-rejection-message')).toHaveTextContent(
      'Fotoğraf bir park yeriyle ya da yolla ilgili görünmüyor.',
    );
    expect(screen.getByTestId('decision-metadata')).toBeTruthy();
  });

  describe("the deciding moderator's id", () => {
    it('is not shown to the owner of the spot', () => {
      signInAs(['USER']);
      renderWithProviders(<DecisionCard rejection={MODERATOR} status="REJECTED" />);
      expect(screen.queryByText(MODERATOR.rejectedBy!)).toBeNull();
      expect(screen.queryByText('Reddeden')).toBeNull();
    });

    it('is shown to staff', () => {
      signInAs(['MODERATOR']);
      renderWithProviders(<DecisionCard rejection={MODERATOR} status="REJECTED" />);
      expect(screen.getByText(MODERATOR.rejectedBy!)).toBeTruthy();
    });
  });

  it('renders moderator decision with separate note section', () => {
    renderWithProviders(<DecisionCard rejection={MODERATOR} status="REJECTED" />);

    expect(screen.getByText('Moderatör kararı')).toBeTruthy();
    expect(screen.getByTestId('moderator-note')).toHaveTextContent(/User uploaded a screenshot/);
  });

  it('shows no note in English when the moderator wrote none', async () => {
    await writeJson('locale', 'en');
    renderWithProviders(
      <DecisionCard
        rejection={{ ...MODERATOR, message: 'Kayıt bir moderatör tarafından reddedildi.', moderatorNote: null }}
        status="REJECTED"
      />,
    );

    expect(await screen.findByText('The submission was rejected by a moderator.')).toBeTruthy();
    expect(screen.queryByTestId('moderator-note')).toBeNull();
  });

  it('renders migration as non-AI system policy close', () => {
    renderWithProviders(<DecisionCard rejection={MIGRATION} status="REJECTED" />);

    expect(screen.getByText('Sistem politika geçişi')).toBeTruthy();
    expect(screen.getByTestId('decision-subtitle')).toHaveTextContent(
      /Görüntü kalitesi nedeniyle reddedilmedi/i,
    );
    expect(screen.queryByText('Otomatik kontrol sonucu')).toBeNull();
  });

  const UNKNOWN: SpotRejection = {
    code: 'FUTURE_UNKNOWN_CODE',
    message: 'Compat fallback',
    source: 'AI_POLICY',
    rejectedAt: '2026-07-29T12:00:00Z',
    rejectedBy: null,
    policyVersion: null,
  };

  it.each(['FUTURE_UNKNOWN_CODE', 'UNKNOWN'])(
    'gives the owner the neutral sentence for the code %s, not the server text',
    (code) => {
      signInAs(['USER']);
      renderWithProviders(<DecisionCard rejection={{ ...UNKNOWN, code }} />);

    expect(screen.getByTestId('spot-rejection-message')).toHaveTextContent(
      'Paylaşımınız kontrolden geçmedi.',
    );
      expect(screen.queryByText(/Compat fallback|FUTURE_UNKNOWN_CODE/)).toBeNull();
    },
  );

  it('shows staff the server text for an unknown code', () => {
    signInAs(['MODERATOR']);
    renderWithProviders(<DecisionCard rejection={UNKNOWN} />);

    expect(screen.getByTestId('spot-rejection-message')).toHaveTextContent('Compat fallback');
  });

  it('shows the owner sentences only: no account id, raw code, policy version or technical block', () => {
    signInAs(['USER']);
    renderWithProviders(<DecisionCard rejection={{ ...MODERATOR, policyVersion: 'policy-v3' }} status="REJECTED" />);

    expect(screen.getByText('Moderatör kararı')).toBeTruthy();
    for (const raw of [/MANUAL_MODERATOR_REJECTION/, /^MODERATOR$/, /policy-v3/, /0b8f6c3a/]) {
      expect(screen.queryByText(raw)).toBeNull();
    }
    expect(screen.queryByText('Kod')).toBeNull();
    expect(screen.queryByTestId('technical-details')).toBeNull();
  });

  it('keeps technical details collapsed until toggled', () => {
    signInAs(['MODERATOR']);
    renderWithProviders(
      <DecisionCard
        rejection={AI}
        technical={{ provider: 'gemini', providerReason: 'UNRELATED_SUBJECT' }}
      />,
    );

    expect(screen.getByTestId('technical-details')).toBeTruthy();
    expect(screen.queryByText('gemini')).toBeNull();

    fireEvent.press(screen.getByLabelText('Teknik ayrıntılar'));
    expect(screen.getByText('gemini')).toBeTruthy();
    expect(screen.getByText('UNRELATED_SUBJECT')).toBeTruthy();
  });
});

describe('DecisionBadge', () => {
  it('says each kind of decision in words, with no name on the box that would hide them', () => {
    renderWithProviders(
      <>
        <DecisionBadge kind="AI_POLICY" />
        <DecisionBadge kind="MODERATOR" />
        <DecisionBadge kind="SYSTEM_MIGRATION" />
        <DecisionBadge kind="ACCEPTED" />
        <DecisionBadge kind="REVIEW" />
      </>,
    );

    for (const [kind, words] of [
      ['AI_POLICY', 'AI'],
      ['MODERATOR', 'Moderatör'],
      ['SYSTEM_MIGRATION', 'Sistem geçişi'],
    ] as const) {
      const badge = screen.getByTestId(`decision-badge-${kind}`);
      expect(within(badge).getByText(words)).toBeOnTheScreen();
      expect(badge.props.accessibilityLabel).toBeUndefined();
    }
  });
});
