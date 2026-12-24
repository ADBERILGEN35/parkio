import type { LatLng } from '@parkio/geo';
import { Button, Icon, Input, SkeletonBlock, cn } from '@parkio/ui';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { GEOCODING_QUERY_MAX_LENGTH, type GeocodeResult } from '@/lib/geocoding';
import { isPlausibleChoice, placeLines } from '@/lib/placeSuggestions';
import {
  AUTOCOMPLETE_MIN_CHARS,
  usePlaceAutocomplete,
  type AutocompleteStatus,
  type PlaceSearchFn,
} from '@/lib/usePlaceAutocomplete';
import { scrollIntoList } from './scrollIntoList';

export interface PlaceSearchProps {
  /** Visible field label (also the accessible name). */
  label?: string;
  placeholder?: string;
  /** Compact mobile chrome for map search pills. Keeps the same accessible name. */
  compact?: boolean;
  /**
   * Called when the user commits a place — via a suggestion (click/keyboard) or a
   * single-match submit. The resolved `GeocodeResult` carries lat/lng + labels.
   * `byKey`: with a key in the field, not by a press on a suggestion.
   */
  onSelect: (result: GeocodeResult, byKey: boolean) => void;
  /**
   * Optional geocoding lookup override. Defaults to authenticated geocoding.
   * Public Explore injects the certified public destination search endpoint.
   */
  searchFn?: PlaceSearchFn;
  /** Optional debounce override forwarded to autocomplete. */
  debounceMs?: number;
  /** When false, disables transient retries (preferred for public rate-limited search). */
  retry?: boolean;
  /**
   * The centre of the map beside the search, as the user sees it (`useVisibleMapCenter`).
   * The server prefers places around it and suggestions near it are listed first (#811); without
   * it they keep the provider's order. Repeated suggestions are dropped either way.
   */
  near?: LatLng | null;
  /**
   * The page's number of the last thing the user asked for (a search, a tap on the map, their own
   * position). The single match of a submitted search is taken only while that number stands.
   */
  questionRef?: { readonly current: number };
  /**
   * Fired when the query is cleared (empty input / clear control). Consumers use
   * this to drop selectedDestination without requiring a separate control.
   */
  onClear?: () => void;
  /** Show an explicit clear button when the query is non-empty. */
  showClear?: boolean;
  /** Accessible name for the clear control. */
  clearLabel?: string;
  /**
   * Fired when the autocomplete interaction opens or closes (loading / results /
   * empty / error / rate-limited vs idle or dismissed). Consumers may hide
   * competing discovery chrome without mutating map state.
   */
  onInteractionChange?: (active: boolean) => void;
}

/**
 * Address/place typeahead used by `/map`, `/upload`, and anonymous `/explore`.
 *
 * Owns its own query text, debounced suggestions ({@link usePlaceAutocomplete}),
 * dropdown open/highlight state, keyboard navigation, and a submit fallback. It is
 * purely a *search* control: it never sets coordinates itself — the consumer reacts
 * to {@link PlaceSearchProps.onSelect}. Geocoding is proxied through Parkio's
 * backend; see `lib/geocoding.ts` / public geocoding for Explore.
 */
export function PlaceSearch({
  label,
  placeholder,
  compact = false,
  onSelect,
  searchFn,
  debounceMs,
  retry,
  near,
  questionRef,
  onClear,
  showClear = false,
  clearLabel,
  onInteractionChange,
}: PlaceSearchProps) {
  const { t } = useTranslation('map');
  const resolvedLabel = label ?? t('placeSearchLabel');
  const resolvedPlaceholder = placeholder ?? t('placeSearchPlaceholder');
  const resolvedClearLabel = clearLabel ?? t('assistant.clearDestination');
  const listboxId = useId();
  const optionId = (index: number) => `${listboxId}-option-${index}`;

  const [query, setQuery] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  /** The arrow keys chose the highlighted option, not the mouse: the list scrolls to it. */
  const keyMovedRef = useRef(false);
  const blurTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);

  const autocomplete = usePlaceAutocomplete({ searchFn, debounceMs, retry, near });
  const suggestions = autocomplete.results;
  const showDropdown = dropdownOpen && autocomplete.status !== 'idle';
  const listShown = showDropdown && suggestions.length > 0;

  useEffect(() => {
    onInteractionChange?.(showDropdown);
  }, [showDropdown, onInteractionChange]);

  useEffect(() => {
    return () => {
      onInteractionChange?.(false);
    };
  }, [onInteractionChange]);

  const highlightedId = highlightedIndex >= 0 ? optionId(highlightedIndex) : undefined;
  useEffect(() => {
    if (!keyMovedRef.current || !highlightedId) return;
    keyMovedRef.current = false;
    scrollIntoList(document.getElementById(highlightedId));
  }, [highlightedId]);

  const closeDropdown = () => {
    setDropdownOpen(false);
    setHighlightedIndex(-1);
  };

  const choose = (result: GeocodeResult, byKey = true) => {
    setQuery(result.primary);
    autocomplete.clear();
    closeDropdown();
    onSelect(result, byKey);
  };

  const clearQuery = () => {
    setQuery('');
    autocomplete.clear();
    closeDropdown();
    onClear?.();
  };

  const onChange = (value: string) => {
    setQuery(value);
    setHighlightedIndex(-1);
    setDropdownOpen(true);
    if (!value.trim()) {
      autocomplete.clear();
      onClear?.();
      return;
    }
    autocomplete.suggest(value);
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    // The submit button took the focus, which started the timer that closes the list. Stop it and
    // go back to the field: the list this search shows stays open, with the arrow keys on it.
    if (blurTimeoutRef.current) clearTimeout(blurTimeoutRef.current);
    inputRef.current?.focus();
    setDropdownOpen(true);
    const question = questionRef?.current;
    const results = await autocomplete.flush(trimmed);
    // A single unambiguous match is selected immediately on submit, unless the user has asked the
    // page for something else before it came.
    if (results.length === 1 && questionRef?.current === question && isPlausibleChoice(trimmed, results[0])) {
      choose(results[0]);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      if (suggestions.length === 0) return;
      event.preventDefault();
      setDropdownOpen(true);
      keyMovedRef.current = true;
      setHighlightedIndex((index) => (index + 1) % suggestions.length);
    } else if (event.key === 'ArrowUp') {
      if (suggestions.length === 0) return;
      event.preventDefault();
      keyMovedRef.current = true;
      setHighlightedIndex((index) => (index <= 0 ? suggestions.length - 1 : index - 1));
    } else if (event.key === 'Enter') {
      if (showDropdown && highlightedIndex >= 0 && suggestions[highlightedIndex]) {
        event.preventDefault();
        choose(suggestions[highlightedIndex]);
      }
      // Otherwise let the form submit (onSubmit) run the geocode-on-submit.
    } else if (event.key === 'Escape') {
      if (showDropdown) {
        event.preventDefault();
        closeDropdown();
        // An answer still on its way is no longer wanted; one that is there stays for the arrow keys.
        if (autocomplete.status !== 'success') autocomplete.clear();
      }
    }
  };

  const onFocus = () => {
    if (blurTimeoutRef.current) clearTimeout(blurTimeoutRef.current);
    if (autocomplete.status !== 'idle') setDropdownOpen(true);
  };

  const onBlur = () => {
    // Delay so a suggestion click registers before the dropdown closes.
    blurTimeoutRef.current = setTimeout(() => setDropdownOpen(false), 150);
  };

  useEffect(() => {
    return () => {
      if (blurTimeoutRef.current) clearTimeout(blurTimeoutRef.current);
    };
  }, []);

  return (
    <form onSubmit={onSubmit} role="search" aria-label={t('placeSearchAria')}>
      <div className={cn('flex gap-sm', compact ? 'items-center' : 'items-end tight:flex-wrap')}>
        <div className={cn('relative min-w-0 flex-1', compact ? null : 'tight:basis-full')}>
          <Input
            ref={inputRef}
            label={compact ? undefined : resolvedLabel}
            type={showClear ? 'text' : 'search'}
            autoComplete="off"
            maxLength={GEOCODING_QUERY_MAX_LENGTH}
            placeholder={resolvedPlaceholder}
            value={query}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={onKeyDown}
            onFocus={onFocus}
            onBlur={onBlur}
            role="combobox"
            // Expanded only while there is a listbox to point at, not for loading, empty or error.
            aria-expanded={listShown}
            // Points at the list only while there is one: an id that names nothing breaks the pattern.
            aria-controls={listShown ? listboxId : undefined}
            aria-autocomplete="list"
            aria-label={compact ? resolvedLabel : undefined}
            aria-activedescendant={highlightedId}
            className={
              compact
                ? cn(
                    'rounded-full bg-surface-container-lowest py-xs pl-md shadow-none',
                    showClear && query ? 'pr-10' : 'pr-sm',
                  )
                : undefined
            }
          />
          {showClear && query ? (
            <button
              type="button"
              data-testid="place-search-clear"
              aria-label={resolvedClearLabel}
              className="absolute right-2 top-1/2 z-[1] flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-on-surface-variant transition-colors hover:bg-surface-container hover:text-on-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              onMouseDown={(event) => event.preventDefault()}
              onClick={clearQuery}
            >
              <Icon name="close" className="text-[1.125rem] leading-none" />
            </button>
          ) : null}
          {showDropdown ? (
            <SuggestionsDropdown
              listboxId={listboxId}
              label={resolvedLabel}
              optionId={optionId}
              status={autocomplete.status}
              results={suggestions}
              carParksOnly={autocomplete.carParksOnly}
              highlightedIndex={highlightedIndex}
              onHover={setHighlightedIndex}
              onSelect={(result) => choose(result, false)}
            />
          ) : null}
        </div>
        {/* Never disabled: the list says "loading" from the first key press, and a press on a
            disabled button only took the focus away, so the blur closed the list and the search
            showed nothing (E2E-WC-27). A press now asks at once, or waits for the lookup on its way. */}
        {compact ? null : (
          <Button type="submit" className="shrink-0">
            <Icon name="search" className="text-[1rem] leading-none" />
            {t('placeSearchSubmit')}
          </Button>
        )}
      </div>
    </form>
  );
}

function SuggestionsDropdown({
  listboxId,
  label,
  optionId,
  status,
  results,
  carParksOnly,
  highlightedIndex,
  onHover,
  onSelect,
}: {
  listboxId: string;
  label: string;
  optionId: (index: number) => string;
  status: AutocompleteStatus;
  results: GeocodeResult[];
  carParksOnly: boolean;
  highlightedIndex: number;
  onHover: (index: number) => void;
  onSelect: (result: GeocodeResult) => void;
}) {
  const { t } = useTranslation('map');
  const showEmpty = status === 'success' && results.length === 0;
  const lines = placeLines(results);
  return (
    <div className="absolute left-0 right-0 top-full z-[1200] mt-xs overflow-hidden rounded-xl border border-outline-variant/30 bg-surface shadow-deep">
      {status === 'loading' ? (
        <div
          className="flex flex-col gap-xs px-md py-sm"
          role="status"
          aria-label={t('placeSearchSearchingAria')}
        >
          <span className="sr-only">{t('placeSearchSearching')}</span>
          <SkeletonBlock className="h-4 w-2/3" rounded="full" />
          <SkeletonBlock className="h-3 w-1/2" rounded="full" />
        </div>
      ) : null}
      {status === 'tooShort' ? (
        // An alert, not the polite region: this text arrives together with the list that holds it.
        <p role="alert" className="m-0 px-md py-sm text-label-sm text-on-surface-variant">
          {t('placeSearchTooShort', { min: AUTOCOMPLETE_MIN_CHARS })}
        </p>
      ) : null}
      {/* One polite region, there from the first key press and empty while loading, says each
          answer once: the count, nothing found, or a failure. */}
      <div aria-live="polite" aria-atomic="true">
        {status === 'success' && results.length > 0 ? (
          <span className="sr-only">{t('placeSearchCount', { count: results.length })}</span>
        ) : null}
        {status === 'error' ? (
          <p className="m-0 px-md py-sm text-label-sm text-error">{t('placeSearchError')}</p>
        ) : null}
        {status === 'rateLimited' || status === 'busy' || carParksOnly ? (
          <p className="m-0 px-md py-sm text-label-sm text-on-surface-variant">
            {t(
              carParksOnly
                ? 'placeSearchCarParksOnly'
                : status === 'busy'
                  ? 'placeSearchBusy'
                  : 'placeSearchRateLimited',
            )}
          </p>
        ) : null}
        {showEmpty ? (
          <div className="px-md py-sm text-label-sm text-on-surface-variant">
            <p className="m-0 font-medium text-on-surface">{t('placeSearchEmpty')}</p>
            <p className="m-0">{t('placeSearchEmptyHint')}</p>
          </div>
        ) : null}
      </div>
      {results.length > 0 ? (
        <ul
          id={listboxId}
          role="listbox"
          aria-label={label}
          className="m-0 flex max-h-[min(15rem,45dvh)] list-none flex-col overflow-y-auto p-0"
        >
          {results.map((result, index) => {
            const secondary =
              result.kind === 'CAR_PARK'
                ? `${t('assistant.titleFallback.offStreet')} · ${lines[index]}`
                : lines[index];
            return (
              // The option itself is chosen (no control inside it); the field keeps the focus.
              <li
                key={result.id}
                id={optionId(index)}
                role="option"
                aria-selected={index === highlightedIndex}
                onMouseDown={(event) => event.preventDefault()}
                // Not `enter`: a list that scrolls under a resting mouse would take the highlight along.
                onMouseMove={() => onHover(index)}
                onClick={() => onSelect(result)}
                className={cn(
                  'flex w-full cursor-pointer flex-col items-start gap-0 px-md py-sm text-left transition-colors',
                  index === highlightedIndex
                    ? 'bg-surface-container'
                    : 'hover:bg-surface-container-low',
                )}
              >
                <span className="line-clamp-1 text-body-md font-medium text-on-surface tight:line-clamp-none">
                  {result.primary}
                </span>
                <span
                  // Two lines: where rows would read the same, a full address stands here.
                  className="line-clamp-2 text-label-sm text-on-surface-variant tight:line-clamp-none"
                  aria-hidden={secondary === result.primary || undefined}
                >
                  {secondary}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
