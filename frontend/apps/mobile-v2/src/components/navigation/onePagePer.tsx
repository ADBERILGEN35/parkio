import { useState, type ComponentType } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { ReplacesPage } from '@/components/ui/announce';

/**
 * One page for each value of `param` in the address. A link that arrives while a page is open opens no
 * second one: the router gives the open page the new address. Here the page then starts afresh, so
 * that nothing typed, chosen or on its way for the one before reaches what the link names.
 */
export function onePagePer(param: string, Page: ComponentType) {
  return function PagePerAddress() {
    const value = String(useLocalSearchParams()[param]);
    const [shown, setShown] = useState({ value, replaces: false });
    if (shown.value !== value) setShown({ value, replaces: true });
    return (
      <ReplacesPage.Provider value={shown.replaces}>
        <Page key={value} />
      </ReplacesPage.Provider>
    );
  };
}
