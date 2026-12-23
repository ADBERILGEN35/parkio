import { Icon } from './Icon';

export interface ErrorMessageLabels {
  /** Shown before `code`, for example "Hata kodu". */
  readonly code: string;
  /** Shown before `traceId`, for example "Tanılama kimliği". */
  readonly trace: string;
}

export interface ErrorMessageProps {
  message: string;
  traceId?: string;
  code?: string;
  /** The names of `code` and `traceId` in the page's language: the panel has no copy of its own. */
  labels: ErrorMessageLabels;
}

/** Soft error panel: tinted error-container background, solid error accents. */
export function ErrorMessage({ message, traceId, code, labels }: ErrorMessageProps) {
  return (
    <div
      role="alert"
      className="flex gap-sm rounded-xl border border-error/30 bg-error-container/40 p-md text-body-md text-on-error-container"
    >
      <Icon name="error" className="text-[1.125rem] leading-none text-error" />
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p className="m-0">{message}</p>
        {code ? (
          <p className="m-0 mt-xs text-label-sm opacity-85">
            {labels.code}: {code}
          </p>
        ) : null}
        {traceId ? (
          <p className="m-0 mt-xs text-label-sm opacity-85">
            {labels.trace}: {traceId}
          </p>
        ) : null}
      </div>
    </div>
  );
}
