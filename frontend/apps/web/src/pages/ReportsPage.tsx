import { isReportCaseClosed, type ModerationAppeal, type ModerationReport } from '@parkio/types';
import { Card, EmptyState, Icon, LoadingState, PageShell, SoftBadge } from '@parkio/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { ProductCard } from '@/components/product/ProductCard';
import { SettingsSectionCard } from '@/components/product/SettingsSectionCard';
import { reportsKeys } from '@/data/keys';
import { useCasesAboutMeQuery, useMyReportsQuery } from '@/data/hooks/useReportsQueries';
import { AppealForm } from '@/features/appeals/AppealForm';
import { DecisionsAboutMe } from '@/features/appeals/DecisionsAboutMe';
import { APPEAL_STATUS_TONE } from '@/features/appeals/decisionLabels';
import { enumLabel, formatRelativeAgo } from '@/lib/format';

export function ReportsPage() {
  const { t } = useTranslation('parking');
  const [searchParams] = useSearchParams();
  const cases = useCasesAboutMeQuery();
  // `null` until a case is picked: by the user, or by a notification's `?caseId=` once it is known
  // that the decision can be appealed. From then on the form stays, whatever a later read says: it
  // holds the typed note, and the reason when the appeal is refused.
  const [picked, setPicked] = useState<{ caseId: string | null } | null>(null);
  const requestedCaseId = searchParams.get('caseId');
  if (!picked && cases.data?.some((item) => item.id === requestedCaseId && item.appealable)) {
    setPicked({ caseId: requestedCaseId });
  }
  const selectedCaseId = picked?.caseId ?? null;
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

/** The decisions about the user and their spots (#667): an appeal button only where one is possible. */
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
        <DecisionsAboutMe
          cases={query.data}
          selectedCaseId={selectedCaseId}
          onAppeal={onAppeal}
          showSpotLink
        />
      )}
    </Card>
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

      {/* A target is named in words, never by its raw id (#810); the badge above says what it is. */}
      {report.targetType === 'PARKING_SPOT' ? (
        <p className="m-0 mt-sm text-label-sm text-on-surface-variant">
          {t('reports.target')}{' '}
          {/* The address is not shown: the report carries only the spot id, a spot is short-lived
              (its public view answers 404 once it expires), and fetching each one here would record
              a spot view for every row. */}
          <Link to={`/spots/${report.targetId}`} className="text-primary hover:underline">
            {t('reports.reportedSpot')}
          </Link>
        </p>
      ) : null}

      {report.description ? (
        <p className="m-0 mt-xs text-body-md text-on-surface">{report.description}</p>
      ) : null}

      <div className="mt-sm flex flex-wrap items-center gap-xs">
        {!report.caseId ? (
          <SoftBadge tone="neutral" icon="check_circle">
            {t('reports.recorded')}
          </SoftBadge>
        ) : isReportCaseClosed(report) ? (
          <SoftBadge tone="neutral" icon="gavel">
            {t('reports.caseClosed')}
          </SoftBadge>
        ) : (
          <SoftBadge tone="primary" icon="gavel">
            {t('reports.caseOpened')}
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
 * Appeals apply to a decision about *you*: on your account, or on a spot you shared — not to the
 * cases opened by your reports (those are about the reported spot or user). The form opens for the
 * decision picked in "Decisions about you", with its case filled in.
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
  const { moderationApi } = useParkioSdk();
  const queryClient = useQueryClient();
  const refreshDecisions = () => {
    void queryClient.invalidateQueries({ queryKey: reportsKeys.casesAboutMe() });
  };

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
      {caseId ? (
        <AppealForm
          key={caseId}
          caseId={caseId}
          submit={(request) => moderationApi.createAppeal(request)}
          onSubmitted={(appeal) => {
            refreshDecisions();
            onSubmitted(appeal);
          }}
          onClosed={refreshDecisions}
        />
      ) : null}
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
