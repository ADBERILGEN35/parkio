import { type ParkioApiError, isParkioApiError } from '@parkio/api-client';
import { ErrorMessage } from './ErrorMessage';
import { useTranslation } from 'react-i18next';
import { describeLocalizedApiError, withRetryWait } from '@/i18n/map-api-error';

export type ApiErrorMapper = (error: ParkioApiError) => string | null;

export interface ApiErrorAlertProps {
  error: unknown;
  mapper?: ApiErrorMapper;
  fallback?: string;
}

export function ApiErrorAlert({ error, mapper, fallback }: ApiErrorAlertProps) {
  const { t } = useTranslation(['errors', 'common']);
  const resolvedFallback = fallback ?? t('errors:common.generic');
  if (isParkioApiError(error)) {
    const mapped = mapper?.(error);
    const described = mapped
      ? { message: withRetryWait(mapped, error, t), code: error.code, traceId: error.traceId || undefined }
      : describeLocalizedApiError(error, t, 'errors:common.generic');
    return <ErrorMessage {...described} />;
  }
  return <ErrorMessage message={resolvedFallback} />;
}
