import type { ParkioApiError } from '@parkio/api-client';
import i18n from 'i18next';
import { describeLocalizedApiError } from '@/i18n/map-api-error';

/** Friendly wording for expected report failures; null falls back to FriendlyApiErrorMessage. */
export function mapParkingReportError(error: ParkioApiError): string | null {
  if (error.status === 409 && error.code === 'DUPLICATE_REPORT') {
    return i18n.t('parking:spotDetail.duplicateReport');
  }
  if (error.status === 404) {
    return i18n.t('parking:spotDetail.spotGone');
  }
  if (error.code === 'SPOT_REPORT_WINDOW_CLOSED') {
    return i18n.t('errors:code.SPOT_REPORT_WINDOW_CLOSED');
  }
  // moderation-service refuses a report of the reporter's own spot with 403.
  if (error.status === 403) {
    return i18n.t('parking:spotDetail.reportOwnSpot');
  }
  return null;
}

/** Friendly wording for expected verify/claim failures; null falls back to FriendlyApiErrorMessage. */
export function mapParkingActionError(error: ParkioApiError): string | null {
  if (error.status === 404) {
    return i18n.t('parking:spotDetail.spotGone');
  }
  if (error.code === 'OWNER_CANNOT_VERIFY' || error.code === 'OWNER_CANNOT_CLAIM') {
    return i18n.t('parking:spotDetail.ownSpotBody');
  }
  if (error.status === 409 && error.code === 'ACTIVE_PARKING_SESSION_EXISTS') {
    return i18n.t('parking:spotDetail.claimAlreadyActive');
  }
  // The same request is still running: nothing is known about the spot yet.
  if (error.code === 'IDEMPOTENCY_REQUEST_IN_PROGRESS') {
    return i18n.t('errors:code.IDEMPOTENCY_REQUEST_IN_PROGRESS');
  }
  // How long to wait, which the server named, and that this one is over for this driver.
  if (error.code === 'CLAIM_LIMIT_REACHED' || error.code === 'SPOT_ALREADY_GIVEN_BACK') {
    return describeLocalizedApiError(error, i18n.t).message;
  }
  if (error.status === 409) {
    return error.code === 'ALREADY_VERIFIED'
      ? i18n.t('parking:spotDetail.alreadyVerified')
      : i18n.t('parking:spotDetail.actionUnavailable');
  }
  return null;
}

/** What to do after a share could not be taken back; null falls back to FriendlyApiErrorMessage. */
export function mapWithdrawalError(error: ParkioApiError): string | null {
  switch (error.code) {
    case 'SPOT_NOT_FOUND':
      return i18n.t('onDemand:withdraw.gone');
    case 'SPOT_EXPIRED':
      return i18n.t('onDemand:withdraw.expired');
    case 'SPOT_NOT_WITHDRAWABLE':
      return i18n.t('onDemand:withdraw.changed');
    default:
      // Not this spot but the command is unknown: a server from before it answers while a release runs.
      return error.status === 404 || error.status === 405 ? i18n.t('onDemand:withdraw.unavailable') : null;
  }
}
