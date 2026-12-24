/** A line for the developer's console; a release build writes nothing, its log is open to others. */
export function debugLog(message: string): void {
  if (__DEV__) {
    console.info(message);
  }
}
