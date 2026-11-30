import { appConfig } from '@/config/env';
import { PublicExploreScreen } from '@/features/public-explore/PublicExploreScreen';
import { PublicExploreUnavailable } from '@/features/public-explore/PublicExploreUnavailable';

/** Anonymous public Explore — GET /public/explore/facilities only. */
export default function PublicExploreRoute() {
  // A build without anonymous Explore says so and makes no request (#679).
  if (!appConfig.features.publicExplore) {
    return <PublicExploreUnavailable />;
  }
  return <PublicExploreScreen />;
}
