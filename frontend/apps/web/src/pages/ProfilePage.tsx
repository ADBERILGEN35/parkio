import { Icon } from '@parkio/ui';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { HelpLinks } from '@/components/product/HelpLinks';
import { SettingsSectionCard } from '@/components/product/SettingsSectionCard';
import { frontendConfig } from '@/config/env';
import { AccountCard } from './profile/AccountCard';
import { LanguageCard } from './profile/LanguageCard';
import { ImpactHero } from './profile/ImpactHero';
import { PreferencesCard } from './profile/PreferencesCard';
import { ProfileDetailsCard } from './profile/ProfileDetailsCard';
import { SettingsNav, type SettingsSection } from './profile/SettingsNav';
import { SmartReturnCard } from './profile/SmartReturnCard';
import { SmartReturnDistanceCard } from './profile/SmartReturnDistanceCard';
import { TrustProgressCard } from './profile/TrustProgressCard';
import { ParkingHistoryCard } from './profile/ParkingHistoryCard';
import { SavedPlacesCard } from './profile/SavedPlacesCard';
import { VehicleCard } from './profile/VehicleCard';

type SectionId =
  | 'account'
  | 'vehicle'
  | 'notifications'
  | 'smart-return'
  | 'saved-places'
  | 'parking-history'
  | 'trust';

const SETTINGS_PANEL_ID = 'settings-panel';
const settingsTabId = (sectionId: string) => `settings-tab-${sectionId}`;

export interface ProfilePageProps {
  smartReturnEnabled?: boolean;
  /** Saved places, favourites and recents belong to the Smart Parking Assistant (#684). */
  savedPlacesEnabled?: boolean;
}

/**
 * Profile — Settings & Preferences (`/profile`). A Stitch-style settings layout:
 * a persistent impact summary (identity + trust/level/points) sits above a
 * section rail (desktop) / scrollable tab strip (mobile) that toggles between
 * Profile & Account, Vehicle, Notifications, Parking History, and Trust & Progress.
 */
export function ProfilePage({
  smartReturnEnabled = frontendConfig.features.smartReturn,
  savedPlacesEnabled = frontendConfig.features.smartParkingAssistant,
}: ProfilePageProps) {
  const { t } = useTranslation('settings');
  const sections = useMemo((): readonly SettingsSection[] => {
    const list: SettingsSection[] = [
      { id: 'account', label: t('sections.account'), icon: 'person' },
      { id: 'vehicle', label: t('sections.vehicle'), icon: 'directions_car' },
      { id: 'notifications', label: t('sections.notifications'), icon: 'notifications' },
    ];
    if (smartReturnEnabled) {
      list.push({ id: 'smart-return', label: t('sections.smartReturn'), icon: 'home_pin' });
    }
    if (savedPlacesEnabled) {
      list.push({ id: 'saved-places', label: t('sections.savedPlaces'), icon: 'bookmark' });
    }
    list.push(
      { id: 'parking-history', label: t('sections.parkingHistory'), icon: 'history' },
      { id: 'trust', label: t('sections.trust'), icon: 'verified_user' },
    );
    return list;
  }, [savedPlacesEnabled, smartReturnEnabled, t]);

  const [searchParams, setSearchParams] = useSearchParams();
  const requestedSection = searchParams.get('section');
  const initialSection: SectionId =
    smartReturnEnabled && requestedSection === 'smart-return' ? 'smart-return' : 'account';
  const [section, setSection] = useState<SectionId>(initialSection);
  // The section last chosen from the tabs. Its address is the page's own, not a link to follow.
  const [chosenSection, setChosenSection] = useState<SectionId | null>(null);
  // The ids, not the labels: a language switch must not send the user back to the URL's section.
  const sectionIds = sections.map((s) => s.id).join(',');

  useEffect(() => {
    if (!requestedSection) return;
    if (sectionIds.split(',').includes(requestedSection)) {
      setSection(requestedSection as SectionId);
    }
  }, [requestedSection, sectionIds]);

  return (
    <div className="mx-auto w-full max-w-5xl min-w-0 px-md py-lg text-on-background md:px-xl">
      <header className="mb-lg min-w-0">
        <p className="m-0 flex items-center gap-xs text-label-md font-semibold uppercase tracking-wider text-primary">
          <Icon name="settings" className="text-[1rem] leading-none" />
          {t('page.eyebrow')}
        </p>
        <h1 className="m-0 mt-sm break-words text-headline-lg-mobile text-on-surface md:text-headline-lg">
          {t('page.title')}
        </h1>
        <p className="m-0 mt-xs text-body-md text-on-surface-variant">{t('page.description')}</p>
      </header>

      <ImpactHero />

      <div className="mt-lg grid min-w-0 grid-cols-1 gap-lg lg:grid-cols-12 lg:items-start">
        <div className="min-w-0 lg:col-span-3">
          <SettingsNav
            sections={sections}
            active={section}
            onSelect={(id) => {
              setSection(id as SectionId);
              setChosenSection(id as SectionId);
              // In the address, so a reload or a shared link opens the same section; replaced, so
              // Back leaves the page instead of stepping through the tabs.
              setSearchParams(
                (current) => {
                  const next = new URLSearchParams(current);
                  next.set('section', id);
                  return next;
                },
                { replace: true },
              );
            }}
            panelId={SETTINGS_PANEL_ID}
            tabIdFor={settingsTabId}
          />
        </div>

        <div
          id={SETTINGS_PANEL_ID}
          role="tabpanel"
          aria-labelledby={settingsTabId(section)}
          className="flex min-w-0 flex-col gap-lg lg:col-span-9"
        >
          {section === 'account' ? (
            <>
              <ProfileDetailsCard />
              <LanguageCard />
              <AccountCard />
              <SettingsSectionCard title={t('common:help.title')} icon="help">
                <HelpLinks />
              </SettingsSectionCard>
            </>
          ) : null}
          {section === 'vehicle' ? <VehicleCard /> : null}
          {section === 'notifications' ? <PreferencesCard /> : null}
          {section === 'smart-return' && smartReturnEnabled ? (
            <>
              <SmartReturnCard
                autoFocusToday={requestedSection === 'smart-return' && chosenSection !== 'smart-return'}
              />
              <SmartReturnDistanceCard />
            </>
          ) : null}
          {section === 'saved-places' && savedPlacesEnabled ? <SavedPlacesCard /> : null}
          {section === 'parking-history' ? <ParkingHistoryCard /> : null}
          {section === 'trust' ? <TrustProgressCard /> : null}
        </div>
      </div>
    </div>
  );
}
