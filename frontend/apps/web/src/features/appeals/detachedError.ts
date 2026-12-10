import {
  UnknownSdkError,
  deserializeParkioError,
  isParkioSdkError,
  serializeParkioError,
} from '@parkio/api-client';

/**
 * The error of a failed call, without the request it came from. The SDK keeps the transport error as
 * the cause, and that holds the request's body and headers: the password sent to open an appeal
 * session, the appeal token. The copy goes through the SDK's own serialised form, which keeps the
 * class, status, code, trace id and wait of the failure, and never its cause.
 */
export function detachedError(error: unknown): Error {
  if (isParkioSdkError(error)) {
    try {
      const copy = deserializeParkioError(serializeParkioError(error));
      if (copy) return copy;
    } catch {
      // Not representable in the serialised form: said as an unexpected failure below.
    }
  }
  return new UnknownSdkError(error instanceof Error ? error.message : undefined);
}
