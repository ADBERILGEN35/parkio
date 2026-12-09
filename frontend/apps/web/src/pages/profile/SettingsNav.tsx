import { Icon, cn } from '@parkio/ui';
import { useRef, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

export interface SettingsSection {
  id: string;
  label: string;
  icon: string;
}

export interface SettingsNavProps {
  sections: readonly SettingsSection[];
  active: string;
  onSelect: (id: string) => void;
  /** Id of the panel the tabs control. */
  panelId: string;
}

/** Id of a section's tab, so the panel can name the tab that labels it. */
export function settingsTabId(sectionId: string): string {
  return `settings-tab-${sectionId}`;
}

/**
 * Frontend-only section selector for `/profile` (no route changes). Renders as a
 * horizontal scrollable strip on mobile and a sticky vertical rail on desktop,
 * matching the design-system "In-page settings nav" (active = primary-container
 * pill + filled icon). It follows the ARIA tabs pattern: one Tab stop on the active
 * tab, arrow keys (both axes, since the strip turns into a rail), Home and End move
 * between tabs and select them.
 */
export function SettingsNav({ sections, active, onSelect, panelId }: SettingsNavProps) {
  const { t } = useTranslation('settings');
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = sections.findIndex((section) => section.id === active);
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        next = (index + 1) % sections.length;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        next = (index - 1 + sections.length) % sections.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = sections.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const target = sections[next]!;
    onSelect(target.id);
    tabRefs.current.get(target.id)?.focus();
  };

  return (
    <div
      aria-label={t('sections.navAria')}
      role="tablist"
      onKeyDown={onKeyDown}
      className="flex w-full min-w-0 gap-xs overflow-x-auto overscroll-x-contain pb-xs [-webkit-overflow-scrolling:touch] lg:sticky lg:top-lg lg:flex-col lg:overflow-visible lg:pb-0"
    >
      {sections.map((section) => {
        const isActive = section.id === active;
        return (
          <button
            key={section.id}
            ref={(node) => {
              if (node) tabRefs.current.set(section.id, node);
              else tabRefs.current.delete(section.id);
            }}
            id={settingsTabId(section.id)}
            type="button"
            role="tab"
            aria-selected={isActive}
            aria-controls={panelId}
            tabIndex={isActive ? 0 : -1}
            onClick={() => onSelect(section.id)}
            className={cn(
              'flex max-w-full shrink-0 items-center gap-sm rounded-xl px-md py-sm text-label-md font-semibold transition-colors duration-std sm:px-lg sm:py-md',
              isActive
                ? 'bg-primary-container text-on-primary-container shadow-soft'
                : 'text-on-surface-variant hover:bg-surface-container-low',
            )}
          >
            <Icon name={section.icon} filled={isActive} className="shrink-0 text-[20px] leading-none" />
            <span className="truncate">{section.label}</span>
          </button>
        );
      })}
    </div>
  );
}
