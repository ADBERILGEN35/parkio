import { zodResolver } from '@hookform/resolvers/zod';
import { effectiveMediaVariant, isParkioApiError, type ParkioApiError } from '@parkio/api-client';
import {
  ADMIN_MODERATION_ACTIONS,
  APPEAL_STATUSES,
  MODERATION_STATUSES,
  SPOT_REVIEW_NOTE_MAX_LENGTH,
  hasAdminRole,
  isClosedModerationStatus,
  isModerationAction,
  isModerationCaseReason,
  type AppealStatus,
  type LegalStatus,
  type ModerationAppeal,
  type ModerationCase,
  type ModerationSeverity,
  type ModerationStatus,
  type SpotReviewDecision,
  type SpotReviewQueueItem,
} from '@parkio/types';
import {
  Button,
  Card,
  EmptyState,
  Icon,
  LoadingState,
  PageShell,
  SoftBadge,
  cn,
  type BadgeTone,
} from '@parkio/ui';
import {
  resolveAppealSchema,
  resolveCaseSchema,
  type ResolveAppealFormValues,
  type ResolveCaseFormValues,
} from '@parkio/validation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { useAuthStore } from '@/auth/store';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { focusPageContent, isFocusLost, moveLostFocus } from '@/components/routeFocus';
import { ProductCardButton } from '@/components/product/ProductCard';
import { SpotRejectionPanel } from '@/components/product/SpotRejectionPanel';
import { useAccountMutation } from '@/data/hooks/useAccountMutation';
import { useSpotMediaAccessUrlQuery } from '@/data/hooks/useParkingQueries';
import { moderationKeys, parkingKeys } from '@/data/keys';
import {
  SPOT_MEDIA_URL_FALLBACK_STALE_MS,
  spotMediaUrlStaleTime,
} from '@/data/query-options/parking';
import { fieldErrorMessage } from '@/lib/fieldErrorMessage';
import { enumLabel, formatInstant, formatRelativeAgo, formatRemaining } from '@/lib/format';
import { showError, showSuccess, showWarning } from '@/lib/toast';
import { useLateFailure } from '@/lib/useLateFailure';
import { useOnPage } from '@/lib/useOnPage';
import i18n from 'i18next';
import { RetryableErrorAlert } from '@/components/RetryableErrorAlert';
import {
  DECISION_NOTE_MAX_LENGTH,
  ERASED_USER_SENTINEL,
  accountText,
  caseActionsFor,
} from './ModerationPage.actions';
import { StaffListEnd } from './ModerationPage.listEnd';
import { useAnsweredRowFocus, useStaffPages } from './ModerationPage.paging';
import {
  AccountRef,
  CaseReportsSection,
  ReportsWithoutCaseCard,
  type OwnCase,
} from './ModerationPage.reports';
import { useScrollToNamedSection, useSectionHeading } from './ModerationPage.sections';
import { AdminConfirmDialog } from './admin/AdminConfirmDialog';
import {
  OpenSharerCaseButton,
  SharerCaseDialog,
  SharerCasesSection,
  type SharerCaseOrigin,
} from './ModerationPage.sharer';

const CASE_STATUS_TONE: Record<ModerationStatus, BadgeTone> = {
  OPEN: 'primary',
  IN_REVIEW: 'warning',
  RESOLVED: 'success',
  REJECTED: 'neutral',
  EXPIRED: 'neutral',
};

const SEVERITY_TONE: Record<ModerationSeverity, BadgeTone> = {
  LOW: 'neutral',
  MEDIUM: 'primary',
  HIGH: 'warning',
  CRITICAL: 'danger',
};

const APPEAL_STATUS_TONE: Record<AppealStatus, BadgeTone> = {
  OPEN: 'primary',
  ACCEPTED: 'success',
  REJECTED: 'neutral',
};

const LEGAL_STATUS_TONE: Record<LegalStatus, BadgeTone> = {
  LEGAL: 'success',
  UNCERTAIN: 'warning',
  ILLEGAL_OR_RISKY: 'danger',
};

/** How often the spot review queue refetches (#808). */
const SPOT_REVIEW_REFRESH_MS = 30_000;
/** A queued spot's countdown moves every 30 s, and every second in its last two minutes. */
const SPOT_REVIEW_TICK_MS = 30_000;
const SPOT_REVIEW_FINAL_TICK_MS = 1_000;
const SPOT_REVIEW_FINAL_STRETCH_MS = 2 * 60_000;
/** Below this, `formatRemaining` (whole minutes) would already say "expired". */
const MINUTE_MS = 60_000;

/** The heading of a list that a link can name: scrolled to, it stands clear of the fixed navigation. */
const SECTION_HEADING_CLASS =
  'm-0 scroll-mt-[calc(var(--parkio-desktop-nav-height)+1rem)] text-title-lg text-on-surface';

const SELECT_CLASS =
  'max-w-full rounded-lg border border-control-border bg-surface px-md py-sm text-body-md text-on-surface shadow-sm focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary';
const TEXTAREA_CLASS =
  'w-full rounded-lg border border-control-border bg-surface px-md py-sm text-body-md text-on-surface shadow-sm placeholder:text-outline focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary';

/** The step from a spot to the person who shared it, and what the page calls the spot or its case. */
type SharerStep = { from: SharerCaseOrigin; about: string };
type AskSharerCase = (from: SharerCaseOrigin, about: string) => void;

const namedCase = (t: TFunction<'moderation'>, caseId: string) => t('cases.name', { id: `${caseId.slice(0, 8)}…` });

function moderationLabel(t: TFunction<'moderation'>, group: string, value: string): string {
  const key = `${group}.${value}`;
  const translated = t(key);
  if (translated !== key) return translated;
  return i18n.t('common:unknownEnum');
}

/**
 * Moderator/admin dashboard. Access is enforced by the gateway and the service
 * (403 FORBIDDEN); RoutePolicyBoundary mirrors manifest role metadata for UX.
 * Queue-first layout: spots waiting for a review decision on top (they can only be
 * published for a limited time), then the case list on the left, selected-case detail
 * on the right, appeals below.
 */
export function ModerationPage() {
  const { t } = useTranslation('moderation');
  // An object, so that choosing the selected case again brings its detail back into view.
  const [selected, setSelected] = useState<{ caseId: string } | null>(null);
  const selectedCaseId = selected?.caseId ?? null;
  const selectCase = (caseId: string) => setSelected({ caseId });
  const detailRef = useRef<HTMLDivElement>(null);
  const detailLabelId = useId();
  useScrollToNamedSection();

  // The detail sits beside a long list on a wide screen and after it on a phone: bring it into
  // view and move focus there, so the selection visibly (and audibly) opens the case.
  useEffect(() => {
    const detail = detailRef.current;
    if (!selected || !detail) return;
    detail.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
    detail.focus({ preventScroll: true });
  }, [selected]);

  // Held by the page, not by the row it was asked from: a colleague's decision can take that row away.
  const [sharerStep, setSharerStep] = useState<SharerStep | null>(null);
  // Closed without a case, and the button that asked for it has gone: the keyboard starts at the top.
  useEffect(() => {
    if (!sharerStep) return undefined;
    return () => {
      if (isFocusLost()) focusPageContent();
    };
  }, [sharerStep]);

  return (
    <PageShell title={t('title')}>
      <div className="flex flex-col gap-lg">
        <SpotReviewQueueCard onAskSharerCase={(from, about) => setSharerStep({ from, about })} />
        <div className="grid grid-cols-1 gap-lg lg:grid-cols-3 lg:items-start">
          <div className="lg:col-span-1">
            <CasesCard selectedCaseId={selectedCaseId} onSelect={selectCase} />
          </div>
          <div
            ref={detailRef}
            tabIndex={-1}
            role="region"
            aria-labelledby={detailLabelId}
            className="scroll-mt-[calc(var(--parkio-desktop-nav-height)+1rem)] focus:outline-none lg:col-span-2"
          >
            <span id={detailLabelId} className="sr-only">
              {t('detail.title')}
            </span>
            {selectedCaseId ? (
              // Keyed by case: the form, a typed note and the last result belong to one case only.
              <CaseDetailCard
                key={selectedCaseId}
                caseId={selectedCaseId}
                onOpenCase={selectCase}
                onAskSharerCase={(from, about) => setSharerStep({ from, about })}
              />
            ) : (
              <Card title={t('detail.title')}>
                <EmptyState
                  icon="gavel"
                  title={t('detail.selectTitle')}
                  description={t('detail.selectDescription')}
                />
              </Card>
            )}
          </div>
        </div>
        <AppealsCard onOpenCase={selectCase} />
        <ReportsWithoutCaseCard />
      </div>
      {sharerStep ? (
        <SharerCaseDialog {...sharerStep} onClose={() => setSharerStep(null)} onOpenCase={selectCase} />
      ) : null}
    </PageShell>
  );
}

/** A row of the review queue, with the time on this page's own clock at which the answer came. */
interface QueuedReview {
  item: SpotReviewQueueItem;
  receivedAt: number;
}

/**
 * The time left before an approval no longer publishes a queued spot (#808). The server says how
 * long that is, by its own clock, and it is counted down on `performance.now()`: a wrong or changed
 * computer clock neither closes a row early nor keeps it open. Only an older server names no time
 * left, and then the deadline is compared with the computer's clock.
 *
 * `msLeft` moves every 30 s, every second in the last two minutes, and once more exactly at the
 * deadline, where it stops: a row closes on time. `refresh` reads the clock again for an action that
 * must not trust a lagging countdown (a background tab runs its timers late).
 */
function useReviewTimeLeft({ item, receivedAt }: QueuedReview): {
  msLeft: number;
  refresh: () => number;
} {
  const { approvalTooLate, reviewSecondsLeft, publishableUntil } = item;
  const readTimeLeft = useMemo(() => {
    if (approvalTooLate === undefined || reviewSecondsLeft === undefined) {
      const deadline = Date.parse(publishableUntil);
      return () => deadline - Date.now();
    }
    const deadline = receivedAt + (approvalTooLate ? 0 : reviewSecondsLeft * 1000);
    return () => deadline - performance.now();
  }, [approvalTooLate, reviewSecondsLeft, publishableUntil, receivedAt]);

  // A new object on every tick, so the next tick is scheduled even when the time read is unchanged.
  const [shown, setShown] = useState(() => ({ readTimeLeft, msLeft: readTimeLeft() }));
  // A newer answer of the queue replaces the countdown.
  if (shown.readTimeLeft !== readTimeLeft) setShown({ readTimeLeft, msLeft: readTimeLeft() });

  useEffect(() => {
    const { msLeft } = shown;
    if (!(msLeft > 0)) return undefined;
    const tick =
      msLeft <= SPOT_REVIEW_FINAL_STRETCH_MS ? SPOT_REVIEW_FINAL_TICK_MS : SPOT_REVIEW_TICK_MS;
    const id = window.setTimeout(
      () => setShown({ readTimeLeft: shown.readTimeLeft, msLeft: shown.readTimeLeft() }),
      Math.min(tick, msLeft),
    );
    return () => window.clearTimeout(id);
  }, [shown]);

  const refresh = useCallback(() => {
    const msLeft = readTimeLeft();
    setShown({ readTimeLeft, msLeft });
    return msLeft;
  }, [readTimeLeft]);

  return { msLeft: shown.msLeft, refresh };
}

/**
 * Spots the AI check could not decide on, waiting for a moderator (#808): oldest first, each
 * with its real age (time since it was submitted) and the time left before an approval stops
 * publishing it. A decision is recorded on a moderation case, so it is audited like any other.
 */
function SpotReviewQueueCard({ onAskSharerCase }: { onAskSharerCase: AskSharerCase }) {
  const { parkingApi } = useParkioSdk();
  const { t } = useTranslation('moderation');
  const heading = useSectionHeading('spot-reviews');
  // parking-service applies a decision asynchronously, so a decided spot can come back in the
  // next fetch for a moment: it stays hidden here instead of offering a second decision.
  const [decidedSpotIds, setDecidedSpotIds] = useState<ReadonlySet<string>>(() => new Set());
  // Spots whose review was over when this moderator decided them (someone else had decided, it had
  // ended, the spot was gone): they stay listed, with the refusal and the typed note, until the
  // moderator removes them.
  const [conflictedSpots, setConflictedSpots] = useState<ReadonlyMap<string, QueuedReview>>(
    () => new Map(),
  );

  const query = useQuery({
    queryKey: moderationKeys.spotReviewQueue(),
    queryFn: async ({ signal }) => {
      const items = await parkingApi.getSpotReviewQueue({ signal });
      return { items, receivedAt: performance.now() };
    },
    refetchInterval: SPOT_REVIEW_REFRESH_MS,
  });

  const receivedAt = query.data?.receivedAt ?? 0;
  const fetched: QueuedReview[] = (query.data?.items ?? [])
    .filter((item) => !decidedSpotIds.has(item.id))
    .map((item) => ({ item, receivedAt }));
  const fetchedIds = new Set(fetched.map(({ item }) => item.id));
  // Oldest first, as the server lists them: a kept spot stays where the moderator was looking.
  const waiting = [
    ...fetched,
    ...[...conflictedSpots.values()].filter(({ item }) => !fetchedIds.has(item.id)),
  ].sort((left, right) => Date.parse(left.item.createdAt) - Date.parse(right.item.createdAt));
  const headingRef = useRef<HTMLHeadingElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const waitingIds = waiting.map(({ item }) => item.id);
  const followDecided = useAnsweredRowFocus(waitingIds, waitingIds, listRef, headingRef);
  const hideDecided = (spotId: string) => {
    followDecided(spotId);
    setDecidedSpotIds((previous) => new Set(previous).add(spotId));
  };
  const updateConflicted = (update: (next: Map<string, QueuedReview>) => void) =>
    setConflictedSpots((previous) => {
      const next = new Map(previous);
      update(next);
      return next;
    });

  return (
    <Card>
      <div className="mb-md flex flex-col gap-xs">
        <h2 ref={headingRef} {...heading} className={SECTION_HEADING_CLASS}>
          {t('spotReviews.title')}
        </h2>
        <p className="m-0 text-body-md text-on-surface-variant">{t('spotReviews.description')}</p>
      </div>

      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : query.isError && query.data === undefined ? (
        <RetryableErrorAlert
          error={query.error}
          mapper={(error) => mapModerationError(t, error)}
          onRetry={query.refetch}
          retrying={query.isFetching}
        />
      ) : (
        <>
          {/* A failed background refresh keeps the last list, and the notes typed into it. */}
          {query.isError ? (
            <p role="status" className="m-0 mb-sm flex items-center gap-xs text-label-sm text-warning">
              <Icon name="sync_problem" className="text-[0.875rem] leading-none" />
              {t('spotReviews.refreshFailed')}
            </p>
          ) : null}
          {waiting.length === 0 ? (
            <EmptyState
              icon="task_alt"
              title={t('spotReviews.emptyTitle')}
              description={t('spotReviews.emptyDescription')}
            />
          ) : (
            <ul ref={listRef} aria-labelledby={heading.id} className="m-0 flex list-none flex-col gap-sm p-0">
              {waiting.map((queued) => (
                <SpotReviewItem
                  key={queued.item.id}
                  queued={queued}
                  onDecided={() => hideDecided(queued.item.id)}
                  onReviewOver={() => updateConflicted((next) => next.set(queued.item.id, queued))}
                  onAskSharerCase={() => onAskSharerCase({ spotId: queued.item.id }, queuedSpotName(queued.item))}
                  onDismiss={() => {
                    updateConflicted((next) => next.delete(queued.item.id));
                    hideDecided(queued.item.id);
                  }}
                />
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}

/** Whether an element is near the viewport; true at once where the browser cannot tell. */
function useNearViewport<T extends Element>(): [RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');

  useEffect(() => {
    const element = ref.current;
    if (near || !element) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: '400px 0px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [near]);

  return [ref, near];
}

function SpotReviewItem({
  queued,
  onDecided,
  onReviewOver,
  onAskSharerCase,
  onDismiss,
}: {
  queued: QueuedReview;
  onDecided: () => void;
  onReviewOver: () => void;
  onAskSharerCase: () => void;
  onDismiss: () => void;
}) {
  const { item } = queued;
  const { moderationApi } = useParkioSdk();
  const { t } = useTranslation('moderation');
  const queryClient = useQueryClient();
  const noteId = useId();
  const ownSpotId = useId();
  const photoRequiredId = useId();
  const [note, setNote] = useState('');
  // The photo link is asked for only when the row comes near the screen: a long queue asking
  // for every link at once runs into the gateway's rate limit.
  const [itemRef, nearViewport] = useNearViewport<HTMLLIElement>();
  const mediaQuery = useSmallSpotPhotoQuery(item.id, nearViewport);
  const [fullPhotoOpen, setFullPhotoOpen] = useState(false);
  // The image's own load result, per link: a new link starts unseen again.
  const [image, setImage] = useState<{ url: string; loaded: boolean } | null>(null);
  const accessUrl = mediaQuery.data?.accessUrl;
  const imageFailed = image !== null && image.url === accessUrl && !image.loaded;
  // A spot is published only after its photo has been displayed; rejecting needs no photo.
  const photoShown =
    mediaQuery.isSuccess && image !== null && image.url === accessUrl && image.loaded;
  const retryPhoto = () => {
    setImage(null);
    void mediaQuery.refetch();
  };
  const deadlineMs = Date.parse(item.publishableUntil);
  const { msLeft, refresh } = useReviewTimeLeft(queued);
  // The present as the countdown sees it, for the texts that name an age or the time left.
  const now = new Date(deadlineMs - msLeft);
  // From `publishableUntil` on an approval no longer publishes the spot, so neither decision
  // is offered; the next fetch leaves the spot out.
  const windowOpen = msLeft > 0;
  // Set on the click itself, before React re-renders: a second click sends no second decision.
  const inFlight = useRef(false);
  // A moderator may not decide on a spot they shared (#808); moderation-service refuses it too.
  const ownSpot = item.submittedByYou;
  const mapDecisionError = (error: ParkioApiError) =>
    decidedByOther(error) ? t('spotReviews.decidedByOther') : mapModerationError(t, error);
  const tellLate = useLateFailure();

  const decideMutation = useAccountMutation(moderationKeys.spotReviewQueue(), {
    mutationFn: (decision: SpotReviewDecision) =>
      moderationApi.decideSpotReview(item.id, {
        decision,
        note: note.trim() === '' ? null : note.trim(),
      }),
    onSuccess: (decided, decision) => {
      // parking-service applies the decision a moment later, with its own clock: an approval
      // publishes the spot only while it can still be published, so the message promises nothing.
      if (decision === 'REJECT') {
        showSuccess(t('spotReviews.rejected'));
      } else if (decided.resolvedAt && !(Date.parse(decided.resolvedAt) < deadlineMs)) {
        // Recorded at or after `publishableUntil`: the spot fails its review instead.
        showWarning(t('spotReviews.approvedTooLate'));
      } else {
        showSuccess(t('spotReviews.approved'));
      }
      onDecided();
      void queryClient.invalidateQueries({ queryKey: moderationKeys.casesRoot() });
    },
    onError: (error) => {
      // The next fetch leaves the spot out. The row stays, with the reason and the note, until the
      // moderator removes it.
      if (isReviewOver(error)) onReviewOver();
      tellLate(error, {
        about: queuedSpotName(item),
        failed: decidedByOther(error) ? '' : t('spotReviews.notRecorded'),
        mapper: mapDecisionError,
        check: [moderationKeys.casesRoot()],
      });
      void queryClient.invalidateQueries({ queryKey: moderationKeys.spotReviewQueue() });
    },
    onSettled: () => {
      inFlight.current = false;
    },
  });

  const reviewOver = decideMutation.isError && isReviewOver(decideMutation.error);
  // The pressed button is disabled from now on, and a browser takes the focus from it.
  const dismissRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (reviewOver && isFocusLost()) dismissRef.current?.focus();
  }, [reviewOver]);

  const decide = (decision: SpotReviewDecision) => {
    if (inFlight.current || ownSpot || reviewOver) return;
    if (decision === 'APPROVE' && !photoShown) return;
    // The countdown can lag behind the clock: check the time again before sending a decision.
    if (!(refresh() > 0)) return;
    inFlight.current = true;
    decideMutation.mutate(decision);
  };

  const closed = !windowOpen || ownSpot || reviewOver;
  const publishBlockedByPhoto = !closed && (mediaQuery.isError || imageFailed);
  const describedBy = ownSpot ? ownSpotId : undefined;

  return (
    <li ref={itemRef} className="rounded-xl border border-outline-variant/40 bg-surface-container-low p-md">
      <div className="flex flex-col gap-md sm:flex-row">
        <div className="flex shrink-0 flex-col items-start gap-xs">
          <SpotReviewPhoto
            query={mediaQuery}
            imageFailed={imageFailed}
            onImageLoad={(url) => setImage({ url, loaded: true })}
            onImageError={(url) => setImage({ url, loaded: false })}
            onRetry={retryPhoto}
          />
          {mediaQuery.isSuccess && !imageFailed ? (
            <Button
              variant="ghost"
              aria-expanded={fullPhotoOpen}
              onClick={() => setFullPhotoOpen((open) => !open)}
            >
              <Icon name={fullPhotoOpen ? 'close' : 'zoom_out_map'} className="text-[1rem] leading-none" />
              {fullPhotoOpen ? t('spotReviews.photoFullClose') : t('spotReviews.photoFullOpen')}
            </Button>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-xs">
          <p className="m-0 break-words text-body-md font-semibold text-on-surface">
            {queuedSpotName(item)}
          </p>
          <p className="m-0 flex items-center gap-xs text-label-sm text-on-surface-variant">
            <Icon name="schedule" className="text-[0.875rem] leading-none" />
            {t('spotReviews.submitted', {
              when: formatRelativeAgo(item.createdAt, undefined, now),
              time: formatInstant(item.createdAt),
            })}
          </p>
          <p
            className={cn(
              'm-0 flex items-center gap-xs text-label-sm font-semibold',
              windowOpen ? 'text-tertiary' : 'text-error',
            )}
          >
            <Icon name={windowOpen ? 'timer' : 'timer_off'} className="text-[0.875rem] leading-none" />
            {windowOpen
              ? t('spotReviews.windowOpen', {
                  time: formatInstant(item.publishableUntil),
                  remaining:
                    msLeft < MINUTE_MS
                      ? t('spotReviews.lessThanAMinute')
                      : formatRemaining(item.publishableUntil, undefined, now),
                })
              : t('spotReviews.windowClosed')}
          </p>
          {item.description ? (
            <p className="m-0 text-body-md text-on-surface-variant">{item.description}</p>
          ) : null}
          <div className="flex flex-wrap items-center gap-xs">
            <SoftBadge tone="neutral">{enumLabel(item.parkingContext, t, ['parkingContext'])}</SoftBadge>
            <SoftBadge tone={LEGAL_STATUS_TONE[item.legalStatus]}>
              {enumLabel(item.legalStatus, t, ['legalStatus'])}
            </SoftBadge>
            {item.suitableVehicleTypes.map((type) => (
              <SoftBadge key={type} tone="neutral">
                {enumLabel(type, t)}
              </SoftBadge>
            ))}
            {item.violationReasons.map((reason) => (
              <SoftBadge key={reason} tone="warning">
                {enumLabel(reason, t, ['violationReason'])}
              </SoftBadge>
            ))}
            {item.manualLocationEdited ? (
              <SoftBadge tone="neutral" icon="edit_location">
                {t('spotReviews.manualLocation')}
              </SoftBadge>
            ) : null}
          </div>
        </div>
      </div>

      {fullPhotoOpen && mediaQuery.data ? (
        <FullSpotPhoto spotId={item.id} thumbnail={mediaQuery.data} />
      ) : null}

      <div className="mt-md flex flex-col gap-sm">
        {ownSpot ? (
          <p
            id={ownSpotId}
            className="m-0 flex items-start gap-xs rounded-lg bg-surface-container px-sm py-xs text-label-md text-on-surface"
          >
            <Icon name="person" className="text-[1rem] leading-none" />
            <span>{t('spotReviews.ownSpot')}</span>
          </p>
        ) : null}
        <label htmlFor={noteId} className="flex flex-col gap-xs text-label-md font-semibold text-on-surface">
          {t('spotReviews.noteLabel')}
          <span className="text-label-sm font-normal text-on-surface-variant">
            {t('spotReviews.noteHint')}
          </span>
        </label>
        <textarea
          id={noteId}
          rows={2}
          maxLength={SPOT_REVIEW_NOTE_MAX_LENGTH}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          // Refused because the review is over: the note stays readable, to copy elsewhere.
          readOnly={reviewOver || decideMutation.isPending}
          disabled={closed && !reviewOver}
          aria-describedby={describedBy}
          className={TEXTAREA_CLASS}
        />
        {publishBlockedByPhoto ? (
          <p id={photoRequiredId} className="m-0 text-label-sm text-on-surface-variant">
            {t('spotReviews.photoRequired')}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-sm">
          <Button
            onClick={() => decide('APPROVE')}
            disabled={closed || !photoShown}
            busy={decideMutation.isPending}
            aria-describedby={publishBlockedByPhoto ? photoRequiredId : describedBy}
          >
            <Icon name="check_circle" className="text-[1rem] leading-none" />
            {t('spotReviews.approve')}
          </Button>
          <Button
            variant="destructive-soft"
            onClick={() => decide('REJECT')}
            disabled={closed}
            busy={decideMutation.isPending}
            aria-describedby={describedBy}
          >
            <Icon name="cancel" className="text-[1rem] leading-none" />
            {t('spotReviews.reject')}
          </Button>
          {ownSpot ? null : <OpenSharerCaseButton onClick={onAskSharerCase} />}
        </div>
        {decideMutation.isError ? (
          <FriendlyApiErrorMessage error={decideMutation.error} mapper={mapDecisionError} />
        ) : null}
        {reviewOver ? (
          <Button ref={dismissRef} variant="ghost" className="self-start" onClick={onDismiss}>
            {t('spotReviews.dismissDecided')}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

/** What the queue calls a spot. */
const queuedSpotName = (item: SpotReviewQueueItem) => item.addressText ?? `${item.latitude}, ${item.longitude}`;

/** A decision refused because the spot already has one; other 409s keep their own text. */
function decidedByOther(error: unknown): boolean {
  return isParkioApiError(error) && error.status === 409 && error.code === 'INVALID_CASE_STATE';
}

/** A decision no retry can record: the spot has one, its review ended (#814), or the spot is gone. */
function isReviewOver(error: unknown): boolean {
  return (
    decidedByOther(error) ||
    (isParkioApiError(error) && (error.code === 'CASE_EXPIRED' || error.code === 'SPOT_NOT_FOUND'))
  );
}

/**
 * The link to a queued spot's small copy, for the 192 px thumbnail: the original is several
 * megapixels. The copy is part of the key, so it never stands in for the original elsewhere.
 */
function useSmallSpotPhotoQuery(spotId: string, enabled: boolean) {
  const { parkingApi } = useParkioSdk();
  return useQuery({
    queryKey: [...parkingKeys.spotMediaAccessUrl(spotId), 'small'],
    queryFn: ({ signal }) => parkingApi.getSpotMediaAccessUrl(spotId, { signal, variant: 'small' }),
    staleTime: (query) => spotMediaUrlStaleTime(query.state.data?.expiresAt),
    gcTime: SPOT_MEDIA_URL_FALLBACK_STALE_MS,
    enabled,
  });
}

/** The original photo, asked for only when the moderator opens it. */
function FullSpotPhoto({
  spotId,
  thumbnail,
}: {
  spotId: string;
  thumbnail: { accessUrl: string; variant?: string | null };
}) {
  const { t } = useTranslation('moderation');
  const queryClient = useQueryClient();
  // A media-service without small copies already answered with the original; a retry after that
  // link failed asks for the original's own link.
  const [ownLink, setOwnLink] = useState(() => effectiveMediaVariant(thumbnail) !== 'original');
  const original = useSpotMediaAccessUrlQuery(spotId, { enabled: ownLink });
  const url = ownLink ? original.data?.accessUrl : thumbnail.accessUrl;
  // The image's own load result, per link: an expired or refused link (403) is a broken image.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const failed = (ownLink && original.isError) || (url !== undefined && url === failedUrl);
  const retrying = ownLink && original.isFetching;
  // After a failure the retry button stays until a new link is there, so the keyboard keeps it.
  const [retried, setRetried] = useState(false);
  const awaitingFreshLink = retried && retrying;
  const retry = () => {
    if (retrying) return;
    setRetried(true);
    setFailedUrl(null);
    // A fresh link: the cached one may still look valid by its expiry and yet be refused.
    void queryClient.invalidateQueries({ queryKey: parkingKeys.spotMediaAccessUrl(spotId), exact: true });
    setOwnLink(true);
  };

  return (
    <div className="mt-md overflow-hidden rounded-lg bg-surface-container">
      {/* While a fresh link is asked for, the refused one is not shown again. */}
      {url && !failed && !awaitingFreshLink ? (
        <img
          src={url}
          alt={t('spotReviews.photoFullAlt')}
          className="max-h-[70vh] w-full object-contain"
          onError={() => setFailedUrl(url)}
        />
      ) : (
        <div className="flex flex-col items-center gap-xs p-md text-center">
          <p className="m-0 text-label-sm text-on-surface-variant">
            {failed && !awaitingFreshLink ? t('spotReviews.photoUnavailable') : t('spotReviews.photoLoading')}
          </p>
          {failed || awaitingFreshLink ? (
            // aria-disabled, not disabled: a focused button that becomes disabled drops focus.
            <Button
              variant="ghost"
              className="aria-disabled:opacity-60"
              onClick={retry}
              aria-disabled={retrying}
              aria-busy={retrying}
            >
              <Icon name="refresh" className="text-[1rem] leading-none" />
              {t('spotReviews.photoRetry')}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** The submitted photo: parking-service lets a moderator open the photo of a spot in review. */
function SpotReviewPhoto({
  query,
  imageFailed,
  onImageLoad,
  onImageError,
  onRetry,
}: {
  query: ReturnType<typeof useSmallSpotPhotoQuery>;
  imageFailed: boolean;
  onImageLoad: (url: string) => void;
  onImageError: (url: string) => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation('moderation');
  const failed = query.isError || imageFailed;

  return (
    <div className="aspect-[4/3] w-full shrink-0 overflow-hidden rounded-lg bg-surface-container sm:w-48">
      {query.isSuccess && !imageFailed ? (
        <img
          src={query.data.accessUrl}
          alt={t('spotReviews.photoAlt')}
          className="h-full w-full object-cover"
          onLoad={() => onImageLoad(query.data.accessUrl)}
          onError={() => onImageError(query.data.accessUrl)}
        />
      ) : (
        <div className="flex h-full flex-col items-center justify-center gap-xs p-sm text-center">
          <p className="m-0 text-label-sm text-on-surface-variant">
            {failed ? t('spotReviews.photoUnavailable') : t('spotReviews.photoLoading')}
          </p>
          {failed ? (
            <Button variant="ghost" onClick={onRetry} busy={query.isFetching}>
              <Icon name="refresh" className="text-[1rem] leading-none" />
              {t('spotReviews.photoRetry')}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}

function CasesCard({
  selectedCaseId,
  onSelect,
}: {
  selectedCaseId: string | null;
  onSelect: (caseId: string) => void;
}) {
  const { moderationApi } = useParkioSdk();
  const { t } = useTranslation('moderation');
  // Not "Open": a case somebody took is "In review" and still waits for its decision. The server lists the
  // undecided ones first.
  const [statusFilter, setStatusFilter] = useState<ModerationStatus | ''>('');

  const list = useStaffPages<ModerationCase>(
    moderationKeys.cases(statusFilter || 'all'),
    (paging, signal) => moderationApi.getModerationCases(statusFilter || undefined, paging, { signal }),
  );
  const { query, rows } = list;
  const heading = useSectionHeading('cases');

  return (
    <Card>
      <div className="mb-md flex flex-col gap-sm">
        <h2 {...heading} className={SECTION_HEADING_CLASS}>
          {t('cases.title')}
        </h2>
        <label className="flex flex-col gap-xs text-label-sm text-on-surface-variant">
          {t('cases.filterByStatus')}
          <select
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as ModerationStatus | '')}
            className={SELECT_CLASS}
          >
            <option value="">{t('cases.allOpenFirst')}</option>
            {MODERATION_STATUSES.map((status) => (
              <option key={status} value={status}>
                {moderationLabel(t, 'status', status)}
              </option>
            ))}
          </select>
        </label>
      </div>

      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : !rows ? (
        <RetryableErrorAlert
          error={query.error}
          mapper={(error) => mapModerationError(t, error)}
          onRetry={query.refetch}
          retrying={query.isFetching}
        />
      ) : (
        <>
          {rows.length === 0 ? (
            <EmptyState
              icon="inbox"
              title={t('cases.emptyTitle')}
              description={
                statusFilter
                  ? t('cases.emptyFiltered', { status: moderationLabel(t, 'status', statusFilter) })
                  : t('cases.emptyClear')
              }
            />
          ) : (
            <ul ref={list.listRef} className="m-0 flex list-none flex-col gap-sm p-0">
              {rows.map((moderationCase) => (
                <CaseListItem
                  key={moderationCase.id}
                  moderationCase={moderationCase}
                  selected={moderationCase.id === selectedCaseId}
                  onSelect={() => onSelect(moderationCase.id)}
                />
              ))}
            </ul>
          )}
          <StaffListEnd list={list} mapper={(error) => mapModerationError(t, error)} />
        </>
      )}
    </Card>
  );
}

/**
 * Whether an open case is about a spot that ended while published (expired, reported filled,
 * taken): the case stays open and its decision still counts. An older server never says so.
 */
function spotEndedWhileOpen(
  moderationCase: ModerationCase,
): moderationCase is ModerationCase & { spotEndedAt: string } {
  return Boolean(moderationCase.spotEndedAt) && !isClosedModerationStatus(moderationCase.status);
}

/** The ways a spot can end that this page names; parking-service may add others. */
const SPOT_END_REASONS = [
  'EXPIRED',
  'FILLED',
  'CLAIMED',
  'OWNER_SUSPENDED',
  'OWNER_ERASED',
  'WITHDRAWN_BY_OWNER',
] as const;

/** How a case's spot ended, in words; null for a way this build does not know. */
function spotEndReasonLabel(t: TFunction<'moderation'>, reason: string | null | undefined): string | null {
  // A fixed list, not a lookup: i18next reads `a:b` as a namespace and finds `__proto__` on
  // every object.
  const known = SPOT_END_REASONS.find((value) => value === reason);
  return known ? t(`spotEndReason.${known}`) : null;
}

function CaseListItem({
  moderationCase,
  selected,
  onSelect,
}: {
  moderationCase: ModerationCase;
  selected: boolean;
  onSelect: () => void;
}) {
  const { t } = useTranslation('moderation');

  return (
    <li>
      <ProductCardButton
        onClick={onSelect}
        selected={selected}
        className="flex flex-col items-start gap-xs rounded-xl"
      >
        <div className="flex w-full flex-wrap items-center gap-xs">
          <span className="text-body-md font-semibold text-on-surface">
            {moderationLabel(t, 'reason', moderationCase.reason)}
          </span>
          <SoftBadge tone={SEVERITY_TONE[moderationCase.severity]}>
            {moderationLabel(t, 'severity', moderationCase.severity)}
          </SoftBadge>
          <SoftBadge tone={CASE_STATUS_TONE[moderationCase.status]}>
            {moderationLabel(t, 'status', moderationCase.status)}
          </SoftBadge>
          {spotEndedWhileOpen(moderationCase) ? (
            <SoftBadge tone="neutral">{t('cases.spotEnded')}</SoftBadge>
          ) : null}
          {moderationCase.approvalTooLate ? (
            <SoftBadge tone="warning">{t('cases.approvalTooLate')}</SoftBadge>
          ) : null}
        </div>
        <span className="text-label-sm text-on-surface-variant">
          {moderationLabel(t, 'targetType', moderationCase.targetType)} ·{' '}
          {moderationCase.targetId === ERASED_USER_SENTINEL ? (
            t('people.erased')
          ) : (
            <span className="font-mono" title={moderationCase.targetId}>
              {moderationCase.targetId.slice(0, 8)}…
            </span>
          )}{' '}
          · {t('cases.reportCount', { count: moderationCase.reportCount })} ·{' '}
          {moderationCase.assignedModeratorId ? t('cases.assigned') : t('cases.unassigned')}
        </span>
        <span className="text-label-sm text-on-surface-variant">
          {t('cases.opened', { when: formatRelativeAgo(moderationCase.openedAt) })}
        </span>
      </ProductCardButton>
    </li>
  );
}

function CaseDetailCard({
  caseId,
  onOpenCase,
  onAskSharerCase,
}: {
  caseId: string;
  onOpenCase: (caseId: string) => void;
  onAskSharerCase: AskSharerCase;
}) {
  const { moderationApi, parkingApi } = useParkioSdk();
  const { t } = useTranslation('moderation');
  const queryClient = useQueryClient();
  const roles = useAuthStore((s) => s.roles);
  const signedInUserId = useAuthStore((s) => s.user?.id);

  const query = useQuery({
    queryKey: moderationKeys.caseDetail(caseId),
    queryFn: () => moderationApi.getModerationCase(caseId),
  });

  const targetSpotId =
    query.data?.targetType === 'PARKING_SPOT' ? query.data.targetId : undefined;
  const spotQuery = useQuery({
    queryKey: parkingKeys.spot(targetSpotId ?? 'none'),
    queryFn: () => parkingApi.getSpot(targetSpotId!),
    enabled: Boolean(targetSpotId),
  });

  // Staff may not decide on a spot they submitted (#808) or a case about their own account (#890):
  // moderation-service refuses with OWN_SPOT_DECISION / OWN_CASE_DECISION, on the case's reports
  // read and on any decision. That refusal closes the form; nothing asks the owner-only spot
  // endpoints (a 404 for every other spot).
  const [ownCase, setOwnCase] = useState<OwnCase | null>(null);
  const noteOwnCase = useCallback((own: OwnCase) => setOwnCase(own), []);
  const ownSpot = ownCase !== null;
  const ownSpotReasonId = useId();
  const actionErrorId = useId();

  const invalidateCases = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: moderationKeys.casesRoot() }),
      queryClient.invalidateQueries({ queryKey: moderationKeys.caseDetail(caseId) }),
    ]);

  // The case may no longer be what is shown (a colleague closed or took it, or its spot's review
  // ended, #814): show it as it is now. A refusal because the spot is the caller's own closes the form.
  const refreshAfterRefusal = (error: unknown) => {
    if (isRefusal(error)) void invalidateCases();
    if (isParkioApiError(error) && error.code === 'OWN_SPOT_DECISION') noteOwnCase('spot');
    if (isParkioApiError(error) && error.code === 'OWN_CASE_DECISION') noteOwnCase('account');
  };

  // A case another moderator holds moves only when the moderator confirms taking it over;
  // moderation-service refuses it otherwise (CASE_ASSIGNED). The case shown can be up to 30 s
  // old, so the prompt names whoever holds it when read afresh, and lasts only while they do.
  const [takeOverFrom, setTakeOverFrom] = useState<string | null>(null);
  // The case was let go or changed hands before the prompt could open, or while it was open.
  const [holderMoved, setHolderMoved] = useState<{ holder: string | null } | null>(null);
  // The read before the prompt found the case closed.
  const [foundClosed, setFoundClosed] = useState(false);
  const checkingHolder = useRef(false);
  const askToTakeOver = async (shownHolder: string) => {
    if (checkingHolder.current) return;
    checkingHolder.current = true;
    try {
      const fresh = await query.refetch();
      // A failed read shows its error in place of the case, and a closed case shows as closed.
      if (!fresh.isSuccess) return;
      if (isClosedModerationStatus(fresh.data.status)) {
        setFoundClosed(true);
        return;
      }
      const heldBy = fresh.data.assignedModeratorId;
      if (heldBy === shownHolder) setTakeOverFrom(heldBy);
      else if (heldBy !== signedInUserId) setHolderMoved({ holder: heldBy });
    } finally {
      checkingHolder.current = false;
    }
  };
  const caseName = query.data
    ? `${namedCase(t, caseId)} (${moderationLabel(t, 'reason', query.data.reason)})`
    : namedCase(t, caseId);
  const tellLate = useLateFailure();
  const tellLateHere = (error: unknown, failed: string) =>
    tellLate(error, {
      about: caseName,
      failed,
      // An open case refuses some actions with this code as well: the page's "already closed" could be wrong.
      mapper: (refused) => (refused.code === 'INVALID_CASE_STATE' ? null : mapModerationError(t, refused)),
      check: [moderationKeys.casesRoot(), moderationKeys.caseDetail(caseId)],
    });
  const assignMutation = useAccountMutation(moderationKeys.casesRoot(), {
    mutationFn: (takeOver: boolean) => moderationApi.assignModerationCase(caseId, { takeOver }),
    onSuccess: () => {
      showSuccess(t('detail.assignSuccess'));
      void invalidateCases();
    },
    onError: (error) => {
      tellLateHere(error, t('detail.assignError'));
      refreshAfterRefusal(error);
    },
    onSettled: () => setTakeOverFrom(null),
  });

  const {
    register,
    handleSubmit,
    reset,
    resetField,
    watch,
    formState: { errors },
  } = useForm<ResolveCaseFormValues>({
    resolver: zodResolver(resolveCaseSchema),
    defaultValues: { note: '' },
  });
  // Only the actions moderation-service accepts from this caller (#678) for this kind of case.
  const actions = query.data ? caseActionsFor(roles, query.data.targetType, query.data.targetId) : [];
  const selectedAction = watch('action');
  // The case can stop offering the chosen action (its account was erased): it must not be sent unseen.
  const actionWithdrawn = Boolean(selectedAction) && !actions.includes(selectedAction);
  useEffect(() => {
    if (actionWithdrawn) resetField('action');
  }, [actionWithdrawn, resetField]);

  // An account decision acts on a person at once: it is sent only once the admin confirms it.
  const [confirming, setConfirming] = useState<ResolveCaseFormValues | null>(null);
  const resolveMutation = useAccountMutation(moderationKeys.casesRoot(), {
    mutationFn: (values: ResolveCaseFormValues) =>
      moderationApi.resolveModerationCase(caseId, {
        action: values.action,
        note: values.note === '' ? null : values.note,
      }),
    onSuccess: async () => {
      reset();
      await invalidateCases();
      showSuccess(t('detail.resolveSuccess'));
    },
    onError: (error) => {
      tellLateHere(error, t('detail.resolveError'));
      refreshAfterRefusal(error);
    },
    onSettled: () => setConfirming(null),
  });

  // The form goes away with its pressed button when the case it answered is closed: the keyboard
  // goes on from the outcome.
  const closedRef = useRef<HTMLDivElement>(null);
  const closedHere =
    query.data !== undefined &&
    isClosedModerationStatus(query.data.status) &&
    (resolveMutation.isSuccess || resolveMutation.isError || assignMutation.isError || foundClosed);
  useEffect(() => {
    if (closedHere && closedRef.current) moveLostFocus(closedRef.current);
  }, [closedHere]);

  if (query.isPending) {
    return (
      <Card title={t('detail.title')}>
        <LoadingState label={t('common:actions.loading')} />
      </Card>
    );
  }
  if (query.isError) {
    return (
      <Card title={t('detail.title')}>
        <RetryableErrorAlert
          error={query.error}
          mapper={(error) => mapModerationError(t, error)}
          onRetry={query.refetch}
          retrying={query.isFetching}
        />
      </Card>
    );
  }

  const moderationCase = query.data;
  const terminal = isClosedModerationStatus(moderationCase.status);
  const expired = moderationCase.status === 'EXPIRED';
  const pending = assignMutation.isPending || resolveMutation.isPending;
  const onResolve = handleSubmit((values) => {
    if (ownSpot) return;
    if (ADMIN_MODERATION_ACTIONS.includes(values.action)) setConfirming(values);
    else resolveMutation.mutate(values);
  });
  const resolveDescribedBy = ownSpot ? ownSpotReasonId : undefined;
  const actionDescribedBy = errors.action ? actionErrorId : resolveDescribedBy;
  const assignedToMe =
    moderationCase.assignedModeratorId !== null &&
    moderationCase.assignedModeratorId === signedInUserId;
  const holder = moderationCase.assignedModeratorId;
  // Another moderator's id while one holds the case.
  const otherHolder = assignedToMe ? null : holder;
  // The case moved on while the prompt was open: close it for good and say why, so that it never
  // comes back by itself about a moderator the caller was not asked about. What it says lasts only
  // while true: once the case moves on again, the page shows it as it is.
  if (takeOverFrom !== null && (terminal || holder !== takeOverFrom)) {
    setTakeOverFrom(null);
    setHolderMoved(terminal || assignedToMe ? null : { holder });
  } else if (holderMoved !== null && (terminal || holder !== holderMoved.holder)) {
    setHolderMoved(null);
  }
  const holderMovedText =
    holderMoved === null || holderMoved.holder !== holder
      ? null
      : holderMoved.holder === null
        ? t('detail.takeOverReleased')
        : t('detail.takeOverMoved', { who: accountText(t, holderMoved.holder) });
  const resolutionActionLabel = moderationCase.resolutionAction
    ? moderationLabel(t, 'action', moderationCase.resolutionAction)
    : '—';
  const spotEndReason = spotEndReasonLabel(t, moderationCase.spotEndReason);
  // An open case refuses an action with the same code as a closed one, for example an account
  // action once the account is erased: "already closed" only where the case read afterwards is.
  const mapCaseError = (error: ParkioApiError, needs?: 'staff' | 'admin') =>
    error.code === 'INVALID_CASE_STATE' && !terminal ? null : mapModerationError(t, error, needs);
  const assignError = assignMutation.isError ? (
    <FriendlyApiErrorMessage
      error={assignMutation.error}
      mapper={(error) => mapCaseError(error)}
      fallback={t('detail.assignError')}
    />
  ) : null;
  // The case was already closed when the caller tried to assign it, rather than closed later on.
  const assignCameTooLate =
    isParkioApiError(assignMutation.error) &&
    ['INVALID_CASE_STATE', 'CASE_EXPIRED'].includes(assignMutation.error.code);

  return (
    <Card>
      <div className="flex flex-col gap-md">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-sm">
          <div className="min-w-0">
            <h2 className="m-0 text-title-lg text-on-surface">
              {moderationLabel(t, 'reason', moderationCase.reason)}
            </h2>
            <p className="m-0 mt-xs font-mono text-label-sm text-on-surface-variant">
              {moderationCase.id}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-xs">
            <SoftBadge tone={SEVERITY_TONE[moderationCase.severity]} icon="priority_high">
              {moderationLabel(t, 'severity', moderationCase.severity)}
            </SoftBadge>
            <SoftBadge tone={CASE_STATUS_TONE[moderationCase.status]}>
              {moderationLabel(t, 'status', moderationCase.status)}
            </SoftBadge>
          </div>
        </div>

        {/* Context — only fields the backend actually exposes (no media/evidence). */}
        <dl className="m-0 grid grid-cols-1 gap-sm sm:grid-cols-2">
          <Field
            label={t('detail.targetType')}
            value={moderationLabel(t, 'targetType', moderationCase.targetType)}
          />
          <Field
            label={t('detail.target')}
            value={
              moderationCase.targetType === 'PARKING_SPOT' ? (
                <Link
                  to={`/spots/${moderationCase.targetId}`}
                  className="font-mono text-primary hover:underline"
                >
                  {moderationCase.targetId}
                </Link>
              ) : moderationCase.targetId === ERASED_USER_SENTINEL ? (
                t('people.erased')
              ) : (
                <span className="break-all font-mono">{moderationCase.targetId}</span>
              )
            }
          />
          <Field label={t('detail.reports')} value={moderationCase.reportCount} />
          <Field
            label={t('detail.assignedModerator')}
            value={
              moderationCase.assignedModeratorId ? (
                <AccountRef userId={moderationCase.assignedModeratorId} />
              ) : (
                t('detail.unassigned')
              )
            }
          />
          <Field label={t('detail.opened')} value={formatInstant(moderationCase.openedAt)} />
          <Field label={t('detail.updated')} value={formatInstant(moderationCase.updatedAt)} />
        </dl>

        {spotEndedWhileOpen(moderationCase) ? (
          <p className="m-0 flex items-start gap-xs rounded-lg bg-surface-container px-sm py-xs text-label-md text-on-surface">
            <Icon name="schedule" className="text-[1rem] leading-none" />
            <span>
              {spotEndReason
                ? t('detail.spotEnded', { when: formatInstant(moderationCase.spotEndedAt), reason: spotEndReason })
                : t('detail.spotEndedNoReason', { when: formatInstant(moderationCase.spotEndedAt) })}{' '}
              {t('detail.spotEndedDecision')}
            </span>
          </p>
        ) : null}

        <CaseReportsSection caseId={moderationCase.id} onOwnCase={noteOwnCase} />

        {hasAdminRole(roles) && ownCase === null ? (
          <SharerCasesSection
            moderationCase={moderationCase}
            onAsk={() => onAskSharerCase({ caseId }, caseName)}
            onOpenCase={onOpenCase}
          />
        ) : null}

        <SpotRejectionPanel rejection={spotQuery.data?.rejection} status={spotQuery.data?.status} />

        {terminal ? (
          <div ref={closedRef} className="rounded-xl bg-surface-container-low p-md">
            <p className="m-0 text-body-md text-on-surface">
              {expired && moderationCase.expiryReason === 'OWNER_ERASED' ? (
                // #841: the owner's erasure ended the spot, which may have been published.
                t('detail.expiredOwnerErased', {
                  when: moderationCase.resolvedAt ? formatInstant(moderationCase.resolvedAt) : '—',
                })
              ) : expired ? (
                // #814: closed without a decision; parking-service ended the spot's review first.
                t('detail.expired', {
                  reason: moderationCase.expiryReason
                    ? moderationLabel(t, 'expiryReason', moderationCase.expiryReason)
                    : i18n.t('common:unknownEnum'),
                  when: moderationCase.resolvedAt ? formatInstant(moderationCase.resolvedAt) : '—',
                })
              ) : moderationCase.resolvedAt ? (
                t('detail.resolutionAt', {
                  action: resolutionActionLabel,
                  when: formatInstant(moderationCase.resolvedAt),
                })
              ) : (
                t('detail.resolution', { action: resolutionActionLabel })
              )}
            </p>
            {moderationCase.resolutionNote ? (
              <p className="m-0 mt-xs text-body-md text-on-surface-variant">
                {moderationCase.resolutionNote}
              </p>
            ) : null}
            {moderationCase.approvalTooLate ? (
              <p className="m-0 mt-xs flex items-start gap-xs text-body-md text-on-surface">
                <Icon name="timer_off" className="text-[1rem] leading-none" />
                <span>{t('detail.approvalTooLate')}</span>
              </p>
            ) : null}
            <p className="m-0 mt-sm flex items-center gap-xs text-label-sm text-on-surface-variant">
              <Icon name="lock" className="text-[0.875rem] leading-none" />
              {t('detail.closedNote')}
            </p>
          </div>
        ) : (
          <>
            <div className="flex flex-col items-start gap-sm">
              {assignedToMe ? null : (
                // Not disabled while the holder is read: the button keeps focus, which the prompt
                // gives back to it when it closes.
                <Button
                  variant="secondary"
                  onClick={() => {
                    setHolderMoved(null);
                    if (otherHolder !== null) void askToTakeOver(otherHolder);
                    else assignMutation.mutate(false);
                  }}
                  disabled={resolveMutation.isPending || ownSpot}
                  busy={assignMutation.isPending}
                  aria-describedby={resolveDescribedBy}
                >
                  <Icon name="assignment_ind" className="text-[1rem] leading-none" />
                  {assignMutation.isPending ? t('detail.assigning') : t('detail.assignToMe')}
                </Button>
              )}
              {holderMovedText ? (
                <p role="status" className="m-0 text-label-md text-on-surface">
                  {holderMovedText}
                </p>
              ) : null}
              {assignError}
              <AdminConfirmDialog
                open={takeOverFrom !== null}
                title={t('detail.takeOverTitle')}
                description={t('detail.takeOverDescription', { who: accountText(t, takeOverFrom ?? '') })}
                confirmLabel={t('detail.takeOver')}
                reasonRequired={false}
                busy={assignMutation.isPending}
                onCancel={() => setTakeOverFrom(null)}
                onConfirm={() => assignMutation.mutate(true)}
              />
            </div>

            <form onSubmit={onResolve}>
              {ownSpot ? (
                <p
                  id={ownSpotReasonId}
                  className="m-0 mb-sm flex items-start gap-xs rounded-lg bg-surface-container px-sm py-xs text-label-md text-on-surface"
                >
                  <Icon name="person" className="text-[1rem] leading-none" />
                  <span>{ownCase === 'account' ? t('detail.ownAccount') : t('detail.ownSpot')}</span>
                </p>
              ) : null}
              <fieldset disabled={ownSpot} className="m-0 flex min-w-0 flex-col gap-sm border-0 p-0">
                <label className="flex flex-col gap-xs text-label-md font-semibold text-on-surface">
                  {t('detail.resolveWithAction')}
                  <span className="text-label-sm font-normal text-on-surface-variant">
                    {t('detail.resolveHint')}
                  </span>
                  <select
                    defaultValue=""
                    className={SELECT_CLASS}
                    aria-invalid={errors.action ? true : undefined}
                    aria-describedby={actionDescribedBy}
                    {...register('action')}
                  >
                    <option value="">{t('detail.selectAction')}</option>
                    {actions.map((action) => (
                      <option key={action} value={action}>
                        {moderationLabel(t, 'action', action)}
                      </option>
                    ))}
                  </select>
                </label>
                {errors.action ? (
                  <p id={actionErrorId} role="alert" className="m-0 text-label-sm text-error">
                    {fieldErrorMessage(t, errors.action, {
                      label: t('detail.resolveWithAction'),
                      issues: { invalid_type: 'detail.actionRequired', invalid_enum_value: 'detail.actionRequired' },
                    })}
                  </p>
                ) : null}
                {selectedAction === 'DEDUCT_POINTS' || selectedAction === 'REDUCE_TRUST' ? (
                  // The amount comes from the server's penalty rules; no read returns it (#26).
                  <p className="m-0 text-label-sm text-on-surface-variant">
                    {t('detail.penaltyAmountHint')}
                  </p>
                ) : null}

                <label className="flex flex-col gap-xs text-label-md font-semibold text-on-surface">
                  {t('detail.noteOptional')}
                  <span className="text-label-sm font-normal text-on-surface-variant">
                    {t('detail.noteHint')}
                  </span>
                  <textarea
                    rows={3}
                    maxLength={DECISION_NOTE_MAX_LENGTH}
                    className={TEXTAREA_CLASS}
                    aria-describedby={resolveDescribedBy}
                    readOnly={resolveMutation.isPending}
                    {...register('note')}
                  />
                </label>
                <NoteCounter length={watch('note')?.length ?? 0} />
                {errors.note ? (
                  <p className="m-0 text-label-sm text-error">
                    {fieldErrorMessage(t, errors.note, {
                      label: t('detail.noteFieldLabel'),
                      max: DECISION_NOTE_MAX_LENGTH,
                    })}
                  </p>
                ) : null}

                <Button
                  type="submit"
                  disabled={ownSpot}
                  busy={pending}
                  aria-describedby={resolveDescribedBy}
                  className="self-start"
                >
                  {resolveMutation.isPending ? t('detail.resolving') : t('detail.resolveCase')}
                </Button>
              </fieldset>
            </form>
            {confirming ? (
              <AdminConfirmDialog
                open
                title={t(`detail.confirmAction.${confirming.action}.title`)}
                description={t(`detail.confirmAction.${confirming.action}.description`)}
                confirmLabel={moderationLabel(t, 'action', confirming.action)}
                reasonRequired={false}
                busy={resolveMutation.isPending}
                onCancel={() => setConfirming(null)}
                onConfirm={() => resolveMutation.mutate(confirming)}
              />
            ) : null}
          </>
        )}
        {/* Outside the form: a refusal stays readable when the case turns out to be closed. */}
        {terminal && resolveMutation.isIdle && assignCameTooLate ? assignError : null}
        {resolveMutation.isError ? (
          <FriendlyApiErrorMessage
            error={resolveMutation.error}
            mapper={(error) =>
              mapCaseError(
                error,
                resolveMutation.variables &&
                  ADMIN_MODERATION_ACTIONS.includes(resolveMutation.variables.action)
                  ? 'admin'
                  : 'staff',
              )
            }
            fallback={t('detail.resolveError')}
          />
        ) : null}
        {resolveMutation.isSuccess ? (
          <p className="m-0 flex items-center gap-xs text-label-sm text-secondary">
            <Icon name="check_circle" className="text-[0.875rem] leading-none" />
            {t('detail.resolveSuccess')}
          </p>
        ) : null}
      </div>
    </Card>
  );
}

function AppealsCard({ onOpenCase }: { onOpenCase: (caseId: string) => void }) {
  const { moderationApi } = useParkioSdk();
  const { t } = useTranslation('moderation');
  const [statusFilter, setStatusFilter] = useState<AppealStatus | ''>('OPEN');

  const list = useStaffPages<ModerationAppeal>(
    moderationKeys.appeals(statusFilter || 'all'),
    (paging, signal) =>
      moderationApi.getModerationAppeals({ status: statusFilter || undefined, ...paging }, { signal }),
  );
  const { query, rows } = list;
  const heading = useSectionHeading('appeals');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const followAnswered = useAnsweredRowFocus(
    (rows ?? []).map((appeal) => appeal.id),
    (rows ?? []).filter((appeal) => appeal.status === 'OPEN').map((appeal) => appeal.id),
    list.listRef,
    headingRef,
  );

  return (
    <Card>
      <h2 ref={headingRef} {...heading} className={`${SECTION_HEADING_CLASS} mb-md`}>
        {t('appeals.title')}
      </h2>
      <label className="mb-md flex max-w-xs flex-col gap-xs text-label-sm text-on-surface-variant">
        {t('appeals.filterByStatus')}
        <select
          value={statusFilter}
          onChange={(event) => setStatusFilter(event.target.value as AppealStatus | '')}
          className={SELECT_CLASS}
        >
          <option value="">{t('cases.allOpenFirst')}</option>
          {APPEAL_STATUSES.map((status) => (
            <option key={status} value={status}>
              {moderationLabel(t, 'appealStatus', status)}
            </option>
          ))}
        </select>
      </label>
      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : !rows ? (
        <RetryableErrorAlert
          error={query.error}
          mapper={(error) => mapModerationError(t, error)}
          onRetry={query.refetch}
          retrying={query.isFetching}
        />
      ) : (
        <>
          {rows.length === 0 ? (
            <EmptyState
              icon="balance"
              title={
                statusFilter
                  ? t('appeals.emptyFiltered', { status: moderationLabel(t, 'appealStatus', statusFilter) })
                  : t('appeals.emptyTitle')
              }
            />
          ) : (
            <ul ref={list.listRef} className="m-0 flex list-none flex-col gap-sm p-0">
              {rows.map((appeal) => (
                <AppealItem
                  key={appeal.id}
                  appeal={appeal}
                  onOpenCase={onOpenCase}
                  onAnswered={() => followAnswered(appeal.id)}
                />
              ))}
            </ul>
          )}
          <StaffListEnd list={list} mapper={(error) => mapModerationError(t, error)} />
        </>
      )}
    </Card>
  );
}

/** The decision an appeal contests, as the appeal or its case names it. */
interface AppealedDecision {
  action: string | null;
  reason: string | null;
  resolvedAt: string | null;
}

/**
 * What accepting an appeal gives back, by the contested decision: what it cost is undone once,
 * from what was actually taken, and a spot is never restored (it would have ended minutes later).
 */
function appealGivesBackKey(action: string | null | undefined): string {
  switch (action) {
    case 'SUSPEND_USER':
    case 'DEDUCT_POINTS':
    case 'REDUCE_TRUST':
      return `appeals.givesBack.${action}`;
    case 'REJECT':
    case 'MARK_RISKY':
      return 'appeals.givesBack.spotRejection';
    default:
      return 'appeals.givesBack.unknown';
  }
}

/**
 * An appealed decision's action or reason in words. The appeal names them in open strings: a value
 * this build does not know reads as unknown and is never looked up, since i18next reads `a:b` as a
 * namespace and finds `__proto__` on every object.
 */
function appealedLabel(
  t: TFunction<'moderation'>,
  group: 'action' | 'reason',
  value: string | null,
  isKnown: (value: unknown) => boolean,
): string {
  if (!value) return '—';
  return isKnown(value) ? moderationLabel(t, group, value) : i18n.t('common:unknownEnum');
}

function AppealItem({
  appeal,
  onOpenCase,
  onAnswered,
}: {
  appeal: ModerationAppeal;
  onOpenCase: (caseId: string) => void;
  onAnswered: () => void;
}) {
  const { moderationApi } = useParkioSdk();
  const { t } = useTranslation('moderation');
  // Resolving an appeal reverses a sanction, so moderation-service allows it to ADMIN only.
  const admin = hasAdminRole(useAuthStore((s) => s.roles));
  // The appeal says what was decided and why the case was opened; an older server names only
  // the case, which says the same.
  const namedOnAppeal = appeal.caseResolutionAction !== undefined;
  const caseQuery = useQuery({
    queryKey: moderationKeys.caseDetail(appeal.caseId),
    queryFn: () => moderationApi.getModerationCase(appeal.caseId),
    retry: false,
    enabled: !namedOnAppeal,
  });
  const appealedCase = caseQuery.data;
  const decision: AppealedDecision | null = namedOnAppeal
    ? {
        action: appeal.caseResolutionAction ?? null,
        reason: appeal.caseReason ?? null,
        resolvedAt: appeal.caseResolvedAt ?? null,
      }
    : appealedCase
      ? {
          action: appealedCase.resolutionAction,
          reason: appealedCase.reason,
          resolvedAt: appealedCase.resolvedAt,
        }
      : null;

  return (
    <li className="rounded-xl border border-outline-variant/40 bg-surface-container-low p-md">
      <div className="flex flex-wrap items-center gap-sm">
        <SoftBadge tone={APPEAL_STATUS_TONE[appeal.status]}>
          {moderationLabel(t, 'appealStatus', appeal.status)}
        </SoftBadge>
        <span className="text-label-sm text-on-surface-variant">
          {formatRelativeAgo(appeal.createdAt)}
        </span>
      </div>
      {decision && (decision.action || decision.reason) ? (
        <p className="m-0 mt-sm text-body-md text-on-surface">
          {t('appeals.decision', {
            action: appealedLabel(t, 'action', decision.action, isModerationAction),
            reason: appealedLabel(t, 'reason', decision.reason, isModerationCaseReason),
          })}
        </p>
      ) : null}
      {decision?.resolvedAt ? (
        <p className="m-0 mt-xs text-label-sm text-on-surface-variant">
          {t('appeals.decidedAt', { when: formatInstant(decision.resolvedAt) })}
        </p>
      ) : null}
      <p className="m-0 mt-xs text-label-sm text-on-surface-variant">
        {t('appeals.caseLabel')}{' '}
        <button
          type="button"
          onClick={() => onOpenCase(appeal.caseId)}
          title={appeal.caseId}
          className="font-mono text-primary hover:underline"
        >
          {appeal.caseId.slice(0, 8)}…
        </button>{' '}
        · {t('appeals.appellantLabel')} <AccountRef userId={appeal.appealUserId} />
      </p>
      {appeal.note ? <p className="m-0 mt-xs text-body-md text-on-surface">{appeal.note}</p> : null}
      {appeal.status === 'OPEN' ? (
        admin ? (
          <ResolveAppealForm
            appealId={appeal.id}
            caseId={appeal.caseId}
            givesBack={t(appealGivesBackKey(decision?.action))}
            onAnswered={onAnswered}
          />
        ) : (
          <p className="m-0 mt-xs flex items-center gap-xs text-label-sm text-on-surface-variant">
            <Icon name="lock" className="text-[0.875rem] leading-none" />
            {t('appeals.adminOnly')}
          </p>
        )
      ) : (
        <p className="m-0 mt-xs text-label-sm text-on-surface-variant">
          {appeal.resolvedAt
            ? t('appeals.resolvedAt', { when: formatInstant(appeal.resolvedAt) })
            : t('appeals.resolved')}
          {appeal.resolverModeratorId ? (
            <>
              {' '}
              · {t('appeals.resolverLabel')} <AccountRef userId={appeal.resolverModeratorId} />
            </>
          ) : null}
          {appeal.resolutionNote ? ` — ${appeal.resolutionNote}` : ''}
        </p>
      )}
    </li>
  );
}

function ResolveAppealForm({
  appealId,
  caseId,
  givesBack,
  onAnswered,
}: {
  appealId: string;
  caseId: string;
  givesBack: string;
  /** The appeal was answered, here or by somebody else, or is gone: the next read takes this form away. */
  onAnswered: () => void;
}) {
  const { moderationApi } = useParkioSdk();
  const { t } = useTranslation('moderation');
  const queryClient = useQueryClient();
  const choiceErrorId = useId();

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors },
  } = useForm<ResolveAppealFormValues>({
    resolver: zodResolver(resolveAppealSchema),
    defaultValues: { note: '' },
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: moderationKeys.appealsRoot() });
    void queryClient.invalidateQueries({ queryKey: moderationKeys.casesRoot() });
  };

  // Either answer is final: the admin confirms it, with what accepting gives back in view.
  const [confirming, setConfirming] = useState<ResolveAppealFormValues | null>(null);
  const onPage = useOnPage();
  const tellLate = useLateFailure();
  const resolveMutation = useAccountMutation(moderationKeys.appealsRoot(), {
    mutationFn: (values: ResolveAppealFormValues) =>
      moderationApi.resolveModerationAppeal(appealId, {
        accepted: values.accepted,
        note: values.note === '' ? null : values.note,
      }),
    onSuccess: () => {
      showSuccess(t('appeals.resolveSuccess'));
      onAnswered();
      refresh();
    },
    onError: (error) => {
      if (isAppealOver(error)) {
        // The next read takes this form away, and a message in it would go along.
        if (onPage.current) showError(mapModerationError(t, error, 'admin') ?? t('appeals.resolveError'));
        onAnswered();
      }
      tellLate(error, {
        about: namedCase(t, caseId),
        failed: t('appeals.resolveError'),
        mapper: (refused) => mapModerationError(t, refused, 'admin'),
        check: [moderationKeys.appealsRoot(), moderationKeys.casesRoot()],
      });
      if (isRefusal(error)) refresh();
    },
    onSettled: () => setConfirming(null),
  });

  const onSubmit = handleSubmit((values) => setConfirming(values));

  return (
    <form onSubmit={onSubmit} className="mt-sm">
      <p className="m-0 mb-sm text-label-md text-on-surface-variant">
        <span className="font-semibold text-on-surface">{t('appeals.ifAccepted')}</span> {givesBack}
      </p>
      <fieldset className="m-0 flex min-w-0 flex-col gap-sm border-0 p-0">
        <div
          role="radiogroup"
          aria-label={t('appeals.decisionFieldLabel')}
          aria-invalid={errors.accepted ? true : undefined}
          aria-describedby={errors.accepted ? choiceErrorId : undefined}
          className="flex gap-md text-body-md text-on-surface"
        >
          <label className="flex items-center gap-xs">
            <input type="radio" value="true" className="text-primary focus:ring-primary" {...register('accepted')} />
            {t('appeals.accept')}
          </label>
          <label className="flex items-center gap-xs">
            <input type="radio" value="false" className="text-primary focus:ring-primary" {...register('accepted')} />
            {t('appeals.reject')}
          </label>
        </div>
        {errors.accepted ? (
          <p id={choiceErrorId} role="alert" className="m-0 text-label-sm text-error">
            {fieldErrorMessage(t, errors.accepted, {
              label: t('appeals.decisionFieldLabel'),
              issues: { invalid_type: 'appeals.choiceRequired' },
            })}
          </p>
        ) : null}

        <label className="flex flex-col gap-xs text-label-md font-semibold text-on-surface">
          {t('appeals.resolutionNoteOptional')}
          <span className="text-label-sm font-normal text-on-surface-variant">{t('appeals.noteHint')}</span>
          <textarea
            rows={2}
            maxLength={DECISION_NOTE_MAX_LENGTH}
            className={TEXTAREA_CLASS}
            {...register('note')}
          />
        </label>
        <NoteCounter length={watch('note')?.length ?? 0} />
        {errors.note ? (
          <p className="m-0 text-label-sm text-error">
            {fieldErrorMessage(t, errors.note, {
              label: t('detail.noteFieldLabel'),
              max: DECISION_NOTE_MAX_LENGTH,
            })}
          </p>
        ) : null}

        <Button type="submit" busy={resolveMutation.isPending} className="self-start">
          {resolveMutation.isPending ? t('appeals.resolving') : t('appeals.resolveAppeal')}
        </Button>
      </fieldset>
      {confirming ? (
        <AdminConfirmDialog
          open
          title={confirming.accepted ? t('appeals.confirmAcceptTitle') : t('appeals.confirmRejectTitle')}
          description={confirming.accepted ? givesBack : t('appeals.rejectKeeps')}
          confirmLabel={confirming.accepted ? t('appeals.confirmAccept') : t('appeals.confirmReject')}
          reasonRequired={false}
          busy={resolveMutation.isPending}
          onCancel={() => setConfirming(null)}
          onConfirm={() => resolveMutation.mutate(confirming)}
        />
      ) : null}
      {resolveMutation.isError && !isAppealOver(resolveMutation.error) ? (
        <div className="mt-sm">
          <FriendlyApiErrorMessage
            error={resolveMutation.error}
            mapper={(error) => mapModerationError(t, error, 'admin')}
            fallback={t('appeals.resolveError')}
          />
        </div>
      ) : null}
    </form>
  );
}

/**
 * Whether the server refused a decision, rather than failing to take it. A 429 did not look at the
 * decision: reading again would only add to the requests that were too many.
 */
function isRefusal(error: unknown): error is ParkioApiError {
  return isParkioApiError(error) && error.status >= 400 && error.status < 500 && error.status !== 429;
}

/** Answered by a colleague, for example, or gone. */
function isAppealOver(error: unknown): error is ParkioApiError {
  return isParkioApiError(error) && (error.code === 'INVALID_APPEAL_STATE' || error.code === 'APPEAL_NOT_FOUND');
}

/** How much of a decision note's limit is used. */
function NoteCounter({ length }: { length: number }) {
  const { t } = useTranslation('moderation');
  return (
    <p className="m-0 self-end text-label-sm text-on-surface-variant">
      {t('detail.noteCounter', { count: length, max: DECISION_NOTE_MAX_LENGTH })}
    </p>
  );
}

function Field({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-lg bg-surface-container-low p-sm">
      <dt className="m-0 text-label-sm text-on-surface-variant">{label}</dt>
      <dd className="m-0 mt-xs text-body-md text-on-surface">{value}</dd>
    </div>
  );
}

/**
 * Friendly wording for expected moderation failures; null falls back to the raw ApiError.
 * `admin`: the request was an admin-only one (an appeal resolution or an
 * `ADMIN_MODERATION_ACTIONS` case action), so its 403 FORBIDDEN means the caller lacks ADMIN.
 * Any other 403 keeps the moderator/admin copy.
 */
function mapModerationError(
  t: TFunction<'moderation'>,
  error: ParkioApiError,
  needs: 'staff' | 'admin' = 'staff',
): string | null {
  if (
    error.code === 'OWN_SPOT_DECISION' ||
    error.code === 'OWN_CASE_DECISION' ||
    error.code === 'PARKING_UNAVAILABLE' ||
    error.code === 'CASE_EXPIRED'
  ) {
    // The shared catalogue says why: a moderator's own spot or own account, the check could not
    // run (#808), or the spot's review ended before a decision (#814).
    return null;
  }
  if (error.status === 403) {
    return needs === 'admin' && error.code === 'FORBIDDEN'
      ? t('errors.adminRequired')
      : t('errors.forbidden');
  }
  if (error.status === 404) {
    return t('errors.notFound');
  }
  if (error.code === 'INVALID_APPEAL_STATE') return t('errors.appealAlreadyResolved');
  if (error.code === 'INVALID_CASE_STATE') return t('errors.caseAlreadyClosed');
  // Only an assignment that lost a race gets here: a known holder is asked about first.
  if (error.code === 'CASE_ASSIGNED') return t('errors.caseAssigned');
  return null;
}
