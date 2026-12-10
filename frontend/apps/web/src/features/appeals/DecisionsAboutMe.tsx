import type { CaseAboutMe } from '@parkio/types';
import { Button, Icon, SoftBadge } from '@parkio/ui';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { ProductCard } from '@/components/product/ProductCard';
import { formatRelativeAgo } from '@/lib/format';
import {
  APPEAL_STATUS_TONE,
  appealDeadlineNote,
  caseReasonLabel,
  decisionTarget,
  decisionTitle,
  formatAppealDeadline,
} from './decisionLabels';

export interface DecisionsAboutMeProps {
  readonly cases: readonly CaseAboutMe[];
  readonly selectedCaseId: string | null;
  readonly onAppeal: (caseId: string) => void;
  /** Links a decision on a shared spot to the spot's page; only where the app's pages can be opened. */
  readonly showSpotLink?: boolean;
}

/**
 * The decisions about the user (#667): about their account, and about the spots they shared. Each
 * offers an appeal while one is possible and says until when; afterwards it shows the appeal's state.
 * Used by "My reports" and by the suspended-account page, which reads the list with its own session.
 */
export function DecisionsAboutMe({ cases, selectedCaseId, onAppeal, showSpotLink = false }: DecisionsAboutMeProps) {
  const now = Date.now();
  return (
    <ul className="m-0 flex list-none flex-col gap-sm p-0">
      {cases.map((item) => (
        <DecisionItem
          key={item.id}
          item={item}
          now={now}
          selected={item.id === selectedCaseId}
          showSpotLink={showSpotLink}
          onAppeal={() => onAppeal(item.id)}
        />
      ))}
    </ul>
  );
}

function DecisionItem({
  item,
  now,
  selected,
  showSpotLink,
  onAppeal,
}: {
  item: CaseAboutMe;
  now: number;
  selected: boolean;
  showSpotLink: boolean;
  onAppeal: () => void;
}) {
  const { t, i18n } = useTranslation(['parking', 'common']);
  const deadline = appealDeadlineNote(item, now);
  const spotId = decisionTarget(item) === 'PARKING_SPOT' ? item.spotId : null;

  return (
    <ProductCard as="li" className="rounded-xl">
      <div className="flex flex-wrap items-center gap-xs">
        <span className="text-body-md font-semibold text-on-surface">{decisionTitle(item, t)}</span>
        <SoftBadge tone="neutral">{caseReasonLabel(item.reason, t)}</SoftBadge>
      </div>
      <p className="m-0 mt-xs text-label-sm text-on-surface-variant">
        {t('parking:reports.caseLabel')} <span className="break-all font-mono">{item.id}</span> ·{' '}
        {formatRelativeAgo(item.resolvedAt)}
      </p>
      {deadline ? (
        <p className="m-0 mt-xs text-label-sm text-on-surface-variant">
          {t(deadline.kind === 'until' ? 'parking:reports.appealDeadline' : 'parking:reports.appealPeriodEnded', {
            date: formatAppealDeadline(deadline.at, i18n.language),
          })}
        </p>
      ) : null}
      {showSpotLink && spotId ? (
        <Link
          to={`/spots/${spotId}`}
          className="mt-xs inline-block text-label-md font-semibold text-primary hover:underline"
        >
          {t('parking:reports.viewSpot')}
        </Link>
      ) : null}
      <div className="mt-sm">
        {item.appealable ? (
          <Button variant={selected ? 'primary' : 'outline'} aria-pressed={selected} onClick={onAppeal}>
            <Icon name="balance" className="text-[16px] leading-none" />
            {t('parking:reports.appealThisDecision')}
          </Button>
        ) : item.appealStatus ? (
          <SoftBadge tone={APPEAL_STATUS_TONE[item.appealStatus]} icon="balance">
            {t(`parking:reports.appealState.${item.appealStatus}`)}
          </SoftBadge>
        ) : null}
      </div>
    </ProductCard>
  );
}
