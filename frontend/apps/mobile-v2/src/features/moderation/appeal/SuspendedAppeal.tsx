import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { CreateAppealRequest } from '@parkio/types';
import { loginSchema } from '@parkio/validation';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { TextField } from '@/components/ui/TextField';
import { useNowTick } from '@/components/spots/FreshnessRing';
import { knownAuthEmail } from '@/features/auth/knownEmail';
import { useT } from '@/i18n/LocaleProvider';
import { describeApiError, type FriendlyApiError } from '@/lib/apiErrors';
import { appealApi } from '@/services/api';
import { useAuthStore } from '@/state/authStore';
import { useTheme } from '@/theme/ThemeProvider';
import { AppealSheet } from './AppealSheet';
import { describeAppealError, isFinalAppealError } from './appealErrors';
import {
  describeAppealSessionRefusal,
  useAppealDecisions,
  useAppealSession,
  type AppealSessionControls,
  type OpenAppealSession,
} from './appealSession';
import { DecisionList } from './DecisionList';

export interface SuspendedAppealProps {
  /** Leaves the suspended screen for sign-in: signs this device out first. */
  readonly onSignIn: () => void;
}

/**
 * The suspended account's way to the decision and its appeal (D-A1): the password opens a short
 * appeal session, which lists the decisions about the account and files the appeal.
 */
export function SuspendedAppeal({ onSignIn }: SuspendedAppealProps) {
  const theme = useTheme();
  const t = useT();
  const controls = useAppealSession();
  // Kept when the session must be opened again: the user finds the decision and the note as they left them.
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});

  if (controls.end === 'notSuspended' || controls.end === 'statusChanged') {
    return (
      <View style={styles.section}>
        <AppText variant="bodyMd" accessibilityRole="alert" accessibilityLiveRegion="polite">
          {controls.end === 'notSuspended'
            ? // The shared catalogue's text for 409 ACCOUNT_NOT_SUSPENDED (#988).
              t('apiError.ACCOUNT_NOT_SUSPENDED')
            : t('auth.suspended.appeal.statusChanged')}
        </AppText>
        <Button label={t('auth.login.cta')} onPress={onSignIn} />
      </View>
    );
  }

  return (
    <View style={styles.section}>
      <AppText variant="titleMd" accessibilityRole="header" color={theme.colors.onSurface}>
        {t('auth.suspended.appeal.title')}
      </AppText>
      {controls.session ? (
        <SessionDecisions
          session={controls.session}
          controls={controls}
          selectedCaseId={selectedCaseId}
          onSelect={setSelectedCaseId}
          drafts={drafts}
          onDraft={(caseId, note) => setDrafts((previous) => ({ ...previous, [caseId]: note }))}
          onSent={(caseId) =>
            setDrafts((previous) => {
              const next = { ...previous };
              delete next[caseId];
              return next;
            })
          }
        />
      ) : (
        <AppealSessionForm controls={controls} />
      )}
    </View>
  );
}

function AppealSessionForm({ controls }: { controls: AppealSessionControls }) {
  const theme = useTheme();
  const t = useT();
  const accountEmail = useAuthStore((state) => state.user?.email ?? null);
  // A suspension found at sign-in has no user in the store: the address typed there is known.
  const [email, setEmail] = useState(() => controls.email ?? accountEmail ?? knownAuthEmail());
  const [password, setPassword] = useState('');
  const [emailError, setEmailError] = useState<string | null>(null);
  const notice =
    controls.end === 'ended'
      ? t('auth.suspended.appeal.ended')
      : controls.end === 'unavailable'
        ? t('auth.suspended.appeal.unavailable')
        : null;
  const refusal = controls.openError ? describeAppealSessionRefusal(controls.openError, t) : null;

  const submit = () => {
    if (controls.opening || password.length === 0) return;
    const parsed = loginSchema.safeParse({ email: email.trim(), password });
    if (!parsed.success) {
      setEmailError(t('auth.invalidEmail'));
      return;
    }
    setEmailError(null);
    controls.open(parsed.data);
  };

  return (
    <View style={styles.form}>
      <AppText variant="bodyMd" color={theme.colors.onSurfaceVariant}>
        {t('auth.suspended.appeal.prompt')}
      </AppText>
      {notice ? (
        <AppText variant="bodyMd" accessibilityRole="alert" accessibilityLiveRegion="polite">
          {notice}
        </AppText>
      ) : null}
      <TextField
        label={t('auth.email')}
        placeholder={t('auth.emailPlaceholder')}
        autoCapitalize="none"
        autoComplete="email"
        keyboardType="email-address"
        value={email}
        onChangeText={(value) => {
          setEmail(value);
          setEmailError(null);
        }}
        error={emailError}
      />
      <TextField
        label={t('auth.password')}
        password
        autoComplete="current-password"
        value={password}
        onChangeText={setPassword}
        error={refusal?.message ?? null}
        traceId={refusal?.traceId ?? null}
        onSubmitEditing={submit}
        returnKeyType="go"
      />
      <Button
        label={t('auth.suspended.appeal.open')}
        onPress={submit}
        loading={controls.opening}
        disabled={password.length === 0}
      />
    </View>
  );
}

interface AppealFailure {
  readonly caseId: string;
  readonly error: FriendlyApiError;
  /** The decision cannot be appealed any more. */
  readonly final: boolean;
}

function SessionDecisions({
  session,
  controls,
  selectedCaseId,
  onSelect,
  drafts,
  onDraft,
  onSent,
}: {
  session: OpenAppealSession;
  controls: AppealSessionControls;
  selectedCaseId: string | null;
  onSelect: (caseId: string | null) => void;
  drafts: Readonly<Record<string, string>>;
  onDraft: (caseId: string, note: string) => void;
  onSent: (caseId: string) => void;
}) {
  const theme = useTheme();
  const t = useT();
  const now = useNowTick(60_000);
  const decisions = useAppealDecisions(session, controls);
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState<AppealFailure | null>(null);
  const [filing, setFiling] = useState(false);
  // False once the list is gone (the session ended or the screen closed): a late answer changes nothing.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const { colors } = theme;

  // The chosen decision while it can be appealed; after a final refusal it stays open to say why.
  const selected =
    decisions.data?.find(
      (item) => item.id === selectedCaseId && (item.appealable || failure?.caseId === item.id),
    ) ?? null;
  const note = selected ? (drafts[selected.id] ?? '') : '';
  const shownFailure = selected && failure?.caseId === selected.id ? failure : null;

  // A plain call, not a query-client mutation, whose error would keep the request with the token in
  // its headers: a failure is kept only as the words it is shown with.
  const fileAppeal = (request: CreateAppealRequest) => {
    setFiling(true);
    appealApi.createAppeal(session.token, request).then(
      (filed) => {
        if (!mounted.current) return;
        setFiling(false);
        onSent(filed.caseId);
        onSelect(null);
        setFailure(null);
        setSubmitted(true);
        decisions.reload();
      },
      (error: unknown) => {
        if (!mounted.current) return;
        setFiling(false);
        // A session that ended is said by the form that replaces this list.
        if (controls.endAfter(error)) return;
        const final = isFinalAppealError(error);
        setFailure({ caseId: request.caseId, error: describeAppealError(error, t), final });
        // The list offered an appeal it no longer has: read it again.
        if (final) decisions.reload();
      },
    );
  };

  const failedRead = decisions.error ? (
    <View style={styles.readFailure} accessibilityRole="alert" accessibilityLiveRegion="polite">
      <AppText variant="bodyMd">{describeApiError(decisions.error, t).message}</AppText>
      <Button
        label={t('common.retry')}
        variant="tonal"
        size="sm"
        block={false}
        loading={decisions.loading}
        onPress={decisions.reload}
      />
    </View>
  ) : null;

  return (
    <View style={styles.form}>
      {decisions.data === undefined ? (
        (failedRead ?? (
          <View style={styles.form}>
            <Skeleton height={96} radius={16} />
          </View>
        ))
      ) : (
        <>
          {failedRead}
          {decisions.data.length === 0 ? (
            <AppText variant="bodyMd" color={colors.onSurfaceVariant}>
              {t('auth.suspended.appeal.empty')}
            </AppText>
          ) : (
            <DecisionList
              cases={decisions.data}
              now={now}
              onAppeal={(caseId) => {
                setSubmitted(false);
                setFailure(null);
                onSelect(caseId);
              }}
            />
          )}
        </>
      )}
      {submitted ? (
        <View style={styles.submitted} accessibilityLiveRegion="polite">
          <MaterialCommunityIcons name="check-circle-outline" size={16} color={colors.secondary} />
          <AppText variant="labelMd" color={colors.onSurfaceVariant}>
            {t('reports.appeal.submitted')}
          </AppText>
        </View>
      ) : null}
      <AppealSheet
        caseId={selected?.id ?? null}
        note={note}
        onNoteChange={(value) => {
          if (!selected) return;
          onDraft(selected.id, value);
          if (failure && !failure.final) setFailure(null);
        }}
        onClose={() => {
          setFailure(null);
          onSelect(null);
        }}
        onSubmit={() => {
          if (!selected || filing) return;
          const trimmed = note.trim();
          setFailure(null);
          fileAppeal({ caseId: selected.id, ...(trimmed ? { note: trimmed } : {}) });
        }}
        submitting={filing}
        error={shownFailure?.error ?? null}
        closed={shownFailure?.final ?? false}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 12 },
  form: { gap: 12 },
  readFailure: { gap: 8, alignItems: 'flex-start' },
  submitted: { flexDirection: 'row', alignItems: 'center', gap: 6 },
});
