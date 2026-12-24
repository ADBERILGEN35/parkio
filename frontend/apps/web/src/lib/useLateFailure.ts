import { isParkioApiError, type ParkioApiError } from '@parkio/api-client';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { isAnswerLost } from '@/api/error-messages';
import { describeLocalizedApiError, withoutRetrySentence } from '@/i18n/map-api-error';
import '@/i18n/onDemandTexts';
import { showError } from './toast';
import { useOnPage } from './useOnPage';

export interface LateFailure {
  /** What it belongs to, as the page called it: the address of a spot, a case, an account. */
  about: string;
  /** What did not happen. Empty where the reason says it as well. */
  failed: string;
  /** The page's own words for an expected refusal. */
  mapper?: (error: ParkioApiError) => string | null;
  /** Where the user can see whether it was done after all: read afresh once the answer was lost. */
  check: readonly QueryKey[];
}

/** The service itself says that it was not done. Any other failure leaves that open. */
const isSettled = (error: unknown): error is ParkioApiError =>
  isParkioApiError(error) && !isAnswerLost(error) && error.code !== 'IDEMPOTENCY_REQUEST_IN_PROGRESS';

/**
 * For an action that shows its failure where it was pressed. Once that place has left the screen nothing says it any
 * more, and the user goes on believing that it was done: the returned function then says it in a message, with the
 * name of what it belongs to. While the place is still there it does nothing, so that no failure is told twice.
 *
 * Call it from the options of the mutation: the callbacks given to `mutate` are not run after the page was left. With
 * `useAccountMutation` nothing is said to anybody else either, nor after a sign-out.
 */
export function useLateFailure() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const onPage = useOnPage();

  return (error: unknown, { about, failed, mapper, check }: LateFailure) => {
    if (onPage.current) return;
    if (!isSettled(error)) {
      showError(`${about}: ${t('onDemand:leftPage.unanswered')}`);
      for (const queryKey of check) void queryClient.invalidateQueries({ queryKey });
      return;
    }
    const reason = mapper?.(error) ?? describeLocalizedApiError(error, t).message;
    // The reason brings its own "try again".
    showError(`${about}: ${[withoutRetrySentence(failed), reason].filter(Boolean).join(' ')}`);
  };
}
