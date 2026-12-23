import type { PublicSpot } from '@parkio/types';
import { Icon, cn } from '@parkio/ui';
import { useTranslation } from 'react-i18next';
import { communityWarningText, isListedSpot, spotCommunityWarning } from '@/lib/communityWarning';

/** The community warning of a spot that is still listed, as a line; nothing without one (D-B1). */
export function CommunityWarningNote({ spot, className }: { spot: PublicSpot; className?: string }) {
  const { t } = useTranslation('common');
  const warning = isListedSpot(spot) ? spotCommunityWarning(spot) : null;
  if (warning === null) return null;
  return (
    <p className={cn('m-0 flex items-start gap-xs text-label-sm font-semibold text-warning', className)}>
      <Icon name="warning" className="mt-px shrink-0 text-[0.875rem] leading-none" />
      {communityWarningText(warning, t, 'sentence')}
    </p>
  );
}
