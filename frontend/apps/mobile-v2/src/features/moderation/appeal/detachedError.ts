import {
  CancellationError,
  ContractValidationError,
  NetworkError,
  TimeoutError,
  UnknownSdkError,
  isParkioApiError,
  isParkioSdkError,
  toParkioError,
} from '@parkio/api-client';

/**
 * The error of a failed call, without the request it came from. The SDK keeps the transport error as
 * the cause, and that holds the request's body and headers: the password sent to open an appeal
 * session, the appeal token. The copy is made the way the SDK's transport makes its errors (the same
 * class for the same status and code), and keeps only what a screen says about the failure: status,
 * code, message, trace id, the wait after too many attempts. It has no cause. (Web: #981.)
 */
export function detachedError(error: unknown): Error {
  if (!isParkioSdkError(error)) {
    return new UnknownSdkError(error instanceof Error ? error.message : undefined);
  }
  const context = { requestId: error.requestId, correlationId: error.correlationId };
  if (isParkioApiError(error)) {
    return toParkioError(
      error.status,
      {
        code: error.code,
        message: error.message,
        traceId: error.traceId,
        timestamp: error.timestamp,
        ...(error.fieldErrors ? { fieldErrors: error.fieldErrors } : {}),
      },
      { ...context, retryAfterMs: error.retryAfterMs },
    );
  }
  if (error instanceof NetworkError) return new NetworkError(error.message, context);
  if (error instanceof TimeoutError) return new TimeoutError(error.message, { ...context, timeoutMs: error.timeoutMs });
  if (error instanceof CancellationError) return new CancellationError(error.message, context);
  if (error instanceof ContractValidationError) return new ContractValidationError(error.message, context);
  return new UnknownSdkError(error.message, context);
}
