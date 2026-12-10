/**
 * The text with its first letter in upper case by the rules of the given language, so a Turkish
 * dotted i becomes a capital dotted I. The rest keeps its own casing.
 */
export function sentenceStart(text: string, language: string): string {
  const [first = ''] = text;
  return first.toLocaleUpperCase(language) + text.slice(first.length);
}
