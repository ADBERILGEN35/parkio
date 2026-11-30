import { ErrorMessage as ErrorPanel, type ErrorMessageProps } from '@parkio/ui';
import { useTranslation } from 'react-i18next';

/** The shared error panel, with its code and trace labels in the page's language (#674). */
export function ErrorMessage(props: Omit<ErrorMessageProps, 'labels'>) {
  const { t } = useTranslation('errors');
  return (
    <ErrorPanel {...props} labels={{ code: t('errors:labels.code'), trace: t('errors:labels.trace') }} />
  );
}
