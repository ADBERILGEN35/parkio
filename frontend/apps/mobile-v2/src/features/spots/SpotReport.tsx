import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { isParkioApiError } from '@parkio/api-client';
import { MODERATION_REASONS, type ModerationReason } from '@parkio/types';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { OptionSheet } from '@/components/ui/OptionSheet';
import { Sheet } from '@/components/ui/Sheet';
import { SpokenText } from '@/components/ui/Spoken';
import { TextArea } from '@/components/ui/TextArea';
import { parkingKeys, reportsKeys } from '@/data/keys';
import { useSessionMutation } from '@/data/useSessionMutation';
import { useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { useToast } from '@/providers/ToastProvider';
import { moderationApi } from '@/services/api';
import { useTheme } from '@/theme/ThemeProvider';

/** The moderation service refuses a longer report description. */
const REPORT_NOTE_MAX_LENGTH = 1000;

/**
 * The report of one spot: reason, optional note and the request. A screen that shows the spot holds
 * it above the parts that go when the spot ends, so that a note that is being written stays.
 */
export function useSpotReport(spotId: string, onRefused?: (sentence: string) => void) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<ModerationReason | null>(null);
  const [note, setNote] = useState('');

  const mutation = useSessionMutation({
    mutationFn: (input: { reason: ModerationReason; description?: string }) =>
      moderationApi.createReport({
        targetType: 'PARKING_SPOT',
        targetId: spotId,
        reason: input.reason,
        ...(input.description ? { description: input.description } : {}),
      }),
    onSuccess: () => {
      toast.show(t('spot.report.success'), 'success');
      void queryClient.invalidateQueries({ queryKey: reportsKeys.all });
      close();
    },
    onError: (error) => {
      // A spot that is gone, or a report the server will not take from this user, gets the same
      // answer on every try: say why and close instead of keeping a submit that cannot succeed.
      if (!isParkioApiError(error) || (error.status !== 403 && error.status !== 404)) return;
      // The catalogue's 403 sentence is about permissions in general; say it about this report.
      const sentence =
        error.status === 403 ? t('spot.report.forbidden') : describeApiError(error, t).message;
      toast.show(sentence, 'error');
      onRefused?.(sentence);
      close();
      if (error.status === 404) {
        void queryClient.invalidateQueries({ queryKey: parkingKeys.spot(spotId) });
      }
    },
  });

  const close = () => {
    setOpen(false);
    setReason(null);
    setNote('');
    mutation.reset();
  };

  return {
    open,
    reason,
    note,
    sending: mutation.isPending,
    error: mutation.error,
    start: () => setOpen(true),
    chooseReason: setReason,
    write: setNote,
    close,
    send: () => {
      if (reason) mutation.mutate({ reason, description: note.trim() || undefined });
    },
  };
}

export type SpotReport = ReturnType<typeof useSpotReport>;

/** Reason list, then the optional note. */
export function SpotReportSheets({ report }: { report: SpotReport }) {
  const t = useT();
  const theme = useTheme();
  return (
    <>
      <OptionSheet
        visible={report.open && report.reason === null}
        onClose={report.close}
        title={t('spot.report.title')}
        options={MODERATION_REASONS.map((reason) => ({
          value: reason,
          label: t(`report.${reason}`),
          tone:
            reason === 'ILLEGAL_OR_RISKY' || reason === 'ABUSE_REPORT'
              ? ('danger' as const)
              : ('default' as const),
        }))}
        onSelect={report.chooseReason}
      />
      <Sheet
        visible={report.open && report.reason !== null}
        onClose={report.close}
        title={report.reason ? t(`report.${report.reason}`) : t('spot.report.title')}
      >
        <TextArea
          label={t('spot.report.descriptionLabel')}
          placeholder={t('spot.report.descriptionPlaceholder')}
          value={report.note}
          onChangeText={report.write}
          maxLength={REPORT_NOTE_MAX_LENGTH}
          minHeight={88}
        />
        {report.error ? (
          <SpokenText variant="bodySm" color={theme.colors.error}>
            {describeApiError(report.error, t).message}
          </SpokenText>
        ) : null}
        <Button
          label={t('spot.report.submit')}
          variant="destructive"
          loading={report.sending}
          onPress={report.send}
        />
      </Sheet>
    </>
  );
}

/** The server takes a report for 24 hours after a spot has ended, and answers a later one itself. */
export function EndedSpotReport({ report }: { report: SpotReport }) {
  const t = useT();
  const theme = useTheme();
  return (
    <View style={styles.ended}>
      <AppText variant="bodySm" align="center" color={theme.colors.onSurfaceVariant}>
        {t('spot.report.ended')}
      </AppText>
      <Button label={t('spot.report')} icon="flag-outline" variant="ghost" size="md" onPress={report.start} />
    </View>
  );
}

const styles = StyleSheet.create({
  ended: { gap: 4, paddingHorizontal: 24 },
});
