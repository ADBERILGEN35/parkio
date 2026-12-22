import { useCallback, useMemo, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  parseAssistantUrlState,
  serializeAssistantUrlState,
  type AssistantUrlState,
} from '@/lib/assistantUrlState';
import {
  AssistantEntryControl,
  DestinationSearchPanel,
  QuickActionsBar,
  RecommendationsPanel,
  useSmartParkingAssistant,
} from './index';

/** What the assistant draws on the map page, which itself holds only the places for it. */
const PARTS = { AssistantEntryControl, DestinationSearchPanel, QuickActionsBar, RecommendationsPanel };

export type MapAssistantState = ReturnType<typeof useSmartParkingAssistant> & typeof PARTS;

/**
 * The smart parking assistant of the map page: its state, kept in the URL, and its parts. A file of
 * its own that `MapPage` loads only with VITE_SMART_PARKING_ASSISTANT_ENABLED on, so a visitor of a
 * build without the assistant does not download it (`signedInMapGzip` in bundle-budget.json).
 */
export function MapAssistant({
  municipalDiscoveryEnabled,
  children,
}: {
  municipalDiscoveryEnabled: boolean;
  children: (assistant: MapAssistantState) => ReactNode;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlState = useMemo(() => parseAssistantUrlState(searchParams), [searchParams]);
  const setUrlState = useCallback(
    (next: AssistantUrlState) => {
      const serialized = serializeAssistantUrlState(searchParams, next);
      if (serialized.toString() !== searchParams.toString()) {
        setSearchParams(serialized, { replace: false });
      }
    },
    [searchParams, setSearchParams],
  );
  const assistant = useSmartParkingAssistant({
    enabled: true,
    municipalDiscoveryEnabled,
    urlState,
    onUrlStateChange: setUrlState,
  });
  return children({ ...assistant, ...PARTS });
}
