import { zodResolver } from '@hookform/resolvers/zod';
import type { ParkioApiError } from '@parkio/api-client';
import type { AppealStatus, CaseAboutMe, ModerationAppeal, ModerationReport } from '@parkio/types';
import {
  Button,
  Card,
  EmptyState,
  Icon,
  Input,
  LoadingState,
  PageShell,
  SoftBadge,
  type BadgeTone,
} from '@parkio/ui';
import { createAppealSchema, type CreateAppealFormValues } from '@parkio/validation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { Link, useSearchParams } from 'react-router-dom';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { ProductCard } from '@/components/product/ProductCard';
import { SettingsSectionCard } from '@/components/product/SettingsSectionCard';
import { reportsKeys } from '@/data/keys';
import { useCasesAboutMeQuery, useMyReportsQuery } from '@/data/hooks/useReportsQueries';
import { enumLabel, formatRelativeAgo } from '@/lib/format';
import { fieldErrorMessage } from '@/lib/fieldErrorMessage';
import { showError, showSuccess } from '@/lib/toast';

const TEXTAREA_CLASS =
  'w-full rounded-lg border-0 bg-surface px-md py-sm text-body-md text-on-surface shadow-sm ring-1 ring-outline-variant/40 placeholder:text-outline focus:outline-none focus:ring-2 focus:ring-primary';

// moderation-service stores at most 1000 characters of an appeal note; a longer one is refused.
const APPEAL_NOTE_MAX_CHARS = 1000;
// The shared schema allows 2000; the form refuses what the server would, so its message names the real limit.
const appealFormSchema = createAppealSchema.extend({
  note: z.string().trim().max(APPEAL_NOTE_MAX_CHARS),
});

const APPEAL_STATUS_TONE: Record<AppealStatus, BadgeTone> = {
  OPEN: 'primary',
  ACCEPTED: 'success',
  REJECTED: 'neutral',
};

export function ReportsPage() {
  const { t } = useTranslation('parking');
  const [searchParams] = useSearchParams();
  const cases = useCasesAboutMeQuery();
  // `null` until the user picks a case; a notification's `?caseId=` preselects it while it
  // can still be appealed.
  const [picked, setPicked] = useState<{ caseId: string | null } | null>(null);
  const requestedCaseId = searchParams.get('caseId');
  const requestedAppealable = cases.data?.some(
    (item) => item.id === requestedCaseId && item.appealable,
  )
    ? requestedCaseId
    : null;
  const selectedCaseId = picked ? picked.caseId : requestedAppealable;
  const [submittedAppeal, setSubmittedAppeal] = useState<ModerationAppeal | null>(null);

  return (
    <PageShell title={t('reports.title')}>
      <div className="grid grid-cols-1 gap-lg lg:grid-cols-3 lg:items-start">
        <div className="flex flex-col gap-lg lg:col-span-2">
          <CasesAboutMeCard
            query={cases}
            selectedCaseId={selectedCaseId}
            onAppeal={(caseId) => {
              setPicked({ caseId });
              setSubmittedAppeal(null);
            }}
          />
          <MyReportsCard />
        </div>
        <div className="lg:col-span-1">
          <AppealCard
            caseId={selectedCaseId}
            submittedAppeal={submittedAppeal}
            onSubmitted={(appeal) => {
              setPicked({ caseId: null });
              setSubmittedAppeal(appeal);
            }}
          />
        </div>
      </div>
    </PageShell>
  );
}

/** The decisions about the user (#667): an appeal button only where an appeal is possible. */
function CasesAboutMeCard({
  query,
  selectedCaseId,
  onAppeal,
}: {
  query: ReturnType<typeof useCasesAboutMeQuery>;
  selectedCaseId: string | null;
  onAppeal: (caseId: string) => void;
}) {
  const { t } = useTranslation('parking');

  return (
    <Card title={t('reports.casesTitle')}>
      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : query.data === undefined ? (
        <FriendlyApiErrorMessage error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : query.data.length === 0 ? (
        <EmptyState
          icon="verified_user"
          title={t('reports.casesEmptyTitle')}
          description={t('reports.casesEmptyDescription')}
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-sm p-0">
          {query.data.map((item) => (
            <CaseItem
              key={item.id}
              item={item}
              selected={item.id === selectedCaseId}
              onAppeal={() => onAppeal(item.id)}
            />
          ))}
        </ul>
      )}
    </Card>
  );
}

function CaseItem({
  item,
  selected,
  onAppeal,
}: {
  item: CaseAboutMe;
  selected: boolean;
  onAppeal: () => void;
}) {
  const { t } = useTranslation(['parking', 'common']);
  return (
    <ProductCard as="li" className="rounded-xl">
      <div className="flex flex-wrap items-center gap-xs">
        <span className="text-body-md font-semibold text-on-surface">
          {t(`reports.decision.${item.resolutionAction}`)}
        </span>
        <SoftBadge tone="neutral">{enumLabel(item.reason, t, ['reportReason', 'enums'])}</SoftBadge>
      </div>
      <p className="m-0 mt-xs text-label-sm text-on-surface-variant">
        {t('reports.caseLabel')} <span className="break-all font-mono">{item.id}</span> ·{' '}
        {formatRelativeAgo(item.resolvedAt)}
      </p>
      <div className="mt-sm">
        {item.appealable ? (
          <Button
            variant={selected ? 'primary' : 'outline'}
            aria-pressed={selected}
            onClick={onAppeal}
          >
            <Icon name="balance" className="text-[16px] leading-none" />
            {t('reports.appealThisDecision')}
          </Button>
        ) : item.appealStatus ? (
          <SoftBadge tone={APPEAL_STATUS_TONE[item.appealStatus]} icon="balance">
            {t(`reports.appealState.${item.appealStatus}`)}
          </SoftBadge>
        ) : null}
      </div>
    </ProductCard>
  );
}

function MyReportsCard() {
  const { t } = useTranslation('parking');
  const query = useMyReportsQuery();

  return (
    <Card title={t('reports.cardTitle')}>
      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : query.data === undefined ? (
        <FriendlyApiErrorMessage error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : query.data.length === 0 ? (
        <EmptyState
          icon="flag"
          title={t('reports.emptyTitle')}
          description={t('reports.emptyDescription')}
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-sm p-0">
          {query.data.map((report) => (
            <ReportItem key={report.id} report={report} />
          ))}
        </ul>
      )}
      <p className="m-0 mt-md flex items-start gap-xs text-label-sm text-on-surface-variant">
        <Icon name="info" className="text-[14px] leading-none" />
        {t('reports.footnote')}
      </p>
    </Card>
  );
}

function ReportItem({ report }: { report: ModerationReport }) {
  const { t } = useTranslation(['parking', 'common']);
  return (
    <ProductCard as="li" className="rounded-xl">
      <div className="flex flex-wrap items-center gap-xs">
        <span className="text-body-md font-semibold text-on-surface">
          {enumLabel(report.reason, t, ['reportReason', 'enums'])}
        </span>
        <SoftBadge tone="neutral">
          {enumLabel(report.targetType, t, ['reportTarget', 'enums'])}
        </SoftBadge>
      </div>

      <p className="m-0 mt-sm text-label-sm text-on-surface-variant">
        {t('reports.target')}{' '}
        {report.targetType === 'PARKING_SPOT' ? (
          // Named in words, not by its raw id (#810). The address is not shown: the report
          // carries only the spot id, a spot is short-lived (its public view answers 404 once it
          // expires), and fetching each one here would record a spot view for every row.
          <Link to={`/spots/${report.targetId}`} className="text-primary hover:underline">
            {t('reports.reportedSpot')}
          </Link>
        ) : (
          <span className="break-all font-mono">{report.targetId}</span>
        )}
      </p>

      {report.description ? (
        <p className="m-0 mt-xs text-body-md text-on-surface">{report.description}</p>
      ) : null}

      <div className="mt-sm flex flex-wrap items-center gap-xs">
        {report.caseId ? (
          <SoftBadge tone="primary" icon="gavel">
            {t('reports.caseOpened')}
          </SoftBadge>
        ) : (
          <SoftBadge tone="neutral" icon="check_circle">
            {t('reports.recorded')}
          </SoftBadge>
        )}
        <span className="text-label-sm text-on-surface-variant">
          {formatRelativeAgo(report.createdAt)}
        </span>
      </div>
      {report.caseId ? (
        <p className="m-0 mt-xs text-label-sm text-on-surface-variant">
          {t('reports.caseLabel')} <span className="break-all font-mono">{report.caseId}</span>
        </p>
      ) : null}
    </ProductCard>
  );
}

/**
 * Appeals apply to a RESOLVED moderation case that targets *your own account* —
 * not to the cases opened by your reports (those target the reported spot/user).
 * The form opens for the decision picked in "Decisions about you", with its case filled in.
 */
function AppealCard({
  caseId,
  submittedAppeal,
  onSubmitted,
}: {
  caseId: string | null;
  submittedAppeal: ModerationAppeal | null;
  onSubmitted: (appeal: ModerationAppeal) => void;
}) {
  const { t } = useTranslation(['parking', 'common']);

  return (
    <SettingsSectionCard
      title={t('reports.appealTitle')}
      icon="balance"
      description={t('reports.appealDescription')}
    >
      <p className="m-0 mb-sm flex items-start gap-xs text-label-sm text-on-surface-variant">
        <Icon name="info" className="text-[14px] leading-none" />
        {caseId ? t('reports.appealHelp') : t('reports.appealPickCase')}
      </p>
      {caseId ? <AppealForm key={caseId} caseId={caseId} onSubmitted={onSubmitted} /> : null}
      {submittedAppeal ? (
        <div className="mt-sm flex items-center gap-xs">
          <Icon name="check_circle" className="text-[16px] leading-none text-secondary" />
          <span className="text-label-sm text-on-surface-variant">
            {t('reports.appealSubmittedPrefix')}
          </span>
          <SoftBadge tone={APPEAL_STATUS_TONE[submittedAppeal.status]}>
            {enumLabel(submittedAppeal.status, t, ['appealStatus', 'enums'])}
          </SoftBadge>
        </div>
      ) : null}
    </SettingsSectionCard>
  );
}

function AppealForm({
  caseId,
  onSubmitted,
}: {
  caseId: string;
  onSubmitted: (appeal: ModerationAppeal) => void;
}) {
  const { moderationApi } = useParkioSdk();
  const { t } = useTranslation(['parking', 'common']);
  const queryClient = useQueryClient();

  const noteCounterId = useId();
  const noteErrorId = useId();
  const {
    register,
    handleSubmit,
    watch,
    formState: { errors },
  } = useForm<CreateAppealFormValues>({
    resolver: zodResolver(appealFormSchema),
    defaultValues: { caseId, note: '' },
  });

  const appealMutation = useMutation({
    mutationFn: (values: CreateAppealFormValues) =>
      moderationApi.createAppeal({
        caseId: values.caseId,
        note: values.note === '' ? null : values.note,
      }),
    onSuccess: (appeal) => {
      showSuccess(t('reports.appealSuccess'));
      void queryClient.invalidateQueries({ queryKey: reportsKeys.casesAboutMe() });
      onSubmitted(appeal);
    },
    onError: (error) => {
      if (isFinalAppealError(error)) {
        // The list was stale: refresh it so the decision no longer offers an appeal. The inline
        // message below explains why, so no second, generic toast.
        void queryClient.invalidateQueries({ queryKey: reportsKeys.casesAboutMe() });
        return;
      }
      showError(t('reports.appealError'));
    },
  });

  const onSubmit = handleSubmit((values) => appealMutation.mutate(values));
  const appealClosed = appealMutation.isError && isFinalAppealError(appealMutation.error);
  const noteLength = watch('note')?.length ?? 0;

  return (
    <>
      <form onSubmit={onSubmit}>
        <fieldset
          disabled={appealMutation.isPending || appealClosed}
          className="m-0 flex flex-col gap-sm border-0 p-0"
        >
          <Input
            label={t('reports.caseId')}
            readOnly
            className="font-mono"
            error={fieldErrorMessage(t, errors.caseId, { label: t('reports.caseId') })}
            {...register('caseId')}
          />

          <label className="flex flex-col gap-xs text-label-sm text-on-surface-variant">
            {t('reports.noteLabel')}
            <textarea
              rows={3}
              maxLength={APPEAL_NOTE_MAX_CHARS}
              aria-describedby={errors.note ? `${noteCounterId} ${noteErrorId}` : noteCounterId}
              aria-invalid={errors.note ? true : undefined}
              className={TEXTAREA_CLASS}
              {...register('note')}
            />
          </label>
          <p id={noteCounterId} className="m-0 self-end text-label-sm text-on-surface-variant">
            {t('reports.noteCounter', { count: noteLength, max: APPEAL_NOTE_MAX_CHARS })}
          </p>
          {errors.note ? (
            <p id={noteErrorId} role="alert" className="m-0 text-label-sm text-error">
              {fieldErrorMessage(t, errors.note, {
                label: t('reports.noteName'),
                max: APPEAL_NOTE_MAX_CHARS,
              })}
            </p>
          ) : null}

          <Button type="submit" disabled={appealMutation.isPending} className="self-start">
            {appealMutation.isPending ? t('reports.submitting') : t('reports.submitAppeal')}
          </Button>
        </fieldset>
      </form>
      {appealMutation.isError ? (
        <div className="mt-sm">
          <FriendlyApiErrorMessage
            error={appealMutation.error}
            mapper={(error) => mapAppealError(error, t)}
          />
        </div>
      ) : null}
    </>
  );
}

/** Friendly wording for expected appeal failures; null falls back to the raw ApiError. */
function mapAppealError(
  error: ParkioApiError,
  t: (key: string) => string,
): string | null {
  if (error.status === 404) {
    return t('reports.caseNotFound');
  }
  if (error.code === 'DUPLICATE_APPEAL') return t('reports.duplicateAppeal');
  if (error.code === 'CASE_NOT_APPEALABLE') return t('reports.caseNotAppealable');
  if (error.code === 'CASE_NOT_RESOLVED') return t('reports.caseNotResolved');
  return null;
}

/** Errors after which this decision cannot be appealed from this form any more. */
function isFinalAppealError(error: unknown): boolean {
  const code = (error as Partial<ParkioApiError> | null)?.code;
  return code === 'DUPLICATE_APPEAL' || code === 'CASE_NOT_APPEALABLE';
}
