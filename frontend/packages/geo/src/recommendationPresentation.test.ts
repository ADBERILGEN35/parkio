import { describe, expect, it } from 'vitest';
import {
  RECOMMENDATION_REASON_KEYS,
  recommendationCommunityStatusKey,
  recommendationReasonKey,
  recommendationTitleKey,
} from './recommendationPresentation';

describe('recommendation presentation keys', () => {
  it('keys every reason code and no unknown one', () => {
    expect(Object.keys(RECOMMENDATION_REASON_KEYS)).toHaveLength(8);
    expect(recommendationReasonKey('CLOSE_TO_DESTINATION')).toBe('assistant.reasons.closeToDestination');
    expect(recommendationReasonKey('FULL')).toBeNull();
    expect(recommendationReasonKey('toString')).toBeNull();
  });

  it("replaces the server's English placeholder titles and keeps real names", () => {
    expect(recommendationTitleKey({ channel: 'COMMUNITY_SPOT', title: 'Community parking' })).toBe(
      'assistant.titleFallback.community',
    );
    expect(recommendationTitleKey({ channel: 'MUNICIPAL_FACILITY', title: 'Municipal facility' })).toBe(
      'assistant.titleFallback.municipal',
    );
    expect(recommendationTitleKey({ channel: 'MUNICIPAL_FACILITY', title: 'on street' })).toBe(
      'assistant.titleFallback.onStreet',
    );
    expect(recommendationTitleKey({ channel: 'MUNICIPAL_FACILITY', title: 'off street' })).toBe(
      'assistant.titleFallback.offStreet',
    );
    expect(recommendationTitleKey({ channel: 'MUNICIPAL_FACILITY', title: 'unknown' })).toBe(
      'assistant.titleFallback.municipal',
    );
    expect(recommendationTitleKey({ channel: 'MUNICIPAL_FACILITY', title: 'Katlı Otopark' })).toBeNull();
    expect(recommendationTitleKey({ channel: 'COMMUNITY_SPOT', title: 'Kıbrıs Şehitleri Cd.' })).toBeNull();
    // A placeholder of the other channel is a real name here.
    expect(recommendationTitleKey({ channel: 'COMMUNITY_SPOT', title: 'on street' })).toBeNull();
  });

  it('keys the community status shown on a card, never the raw enum name', () => {
    expect(recommendationCommunityStatusKey('ACTIVE')).toBe('assistant.communityStatus.active');
    expect(recommendationCommunityStatusKey('VERIFIED')).toBe('assistant.communityStatus.verified');
    expect(recommendationCommunityStatusKey('SUSPICIOUS')).toBe('assistant.communityStatus.suspicious');
    expect(recommendationCommunityStatusKey('FILLED')).toBeNull();
    expect(recommendationCommunityStatusKey('PAUSED')).toBeNull();
    expect(recommendationCommunityStatusKey(null)).toBeNull();
  });
});
