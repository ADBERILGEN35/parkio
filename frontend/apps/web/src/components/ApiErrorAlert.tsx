import { type ParkioApiError, isParkioApiError } from '@parkio/api-client';
import { ErrorMessage } from './ErrorMessage';
import { useTranslation } from 'react-i18next';
import { describeLocalizedApiError } from '@/i18n/map-api-error';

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
    // A page's own text already says what to do and when (the upload limit names its wait).
    const described = mapped
      ? { message: mapped, code: error.code, traceId: error.traceId || undefined }
      : describeLocalizedApiError(error, t, 'errors:common.generic');
    return <ErrorMessage {...described} />;
  }
  return <ErrorMessage message={resolvedFallback} />;
}
