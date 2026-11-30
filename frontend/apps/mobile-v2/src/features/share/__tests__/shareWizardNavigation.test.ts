import type { UploadPhase } from '../state/shareDraftStore';
import {
  canContinueFromPhoto,
  decideShareBack,
  isFirstShareStep,
  previousShareStep,
} from '../shareWizardNavigation';

describe('shareWizardNavigation', () => {
  it('maps later steps to the previous Share step', () => {
    expect(previousShareStep('review')).toBe('details');
    expect(previousShareStep('details')).toBe('location');
    expect(previousShareStep('location')).toBe('photo');
    expect(previousShareStep('photo')).toBeNull();
  });

  it('treats photo as the first wizard step', () => {
    expect(isFirstShareStep('photo')).toBe(true);
    expect(isFirstShareStep('location')).toBe(false);
  });

  it('decides step-back vs confirm-cancel', () => {
    expect(decideShareBack('review')).toEqual({ type: 'step', step: 'details' });
    expect(decideShareBack('details')).toEqual({ type: 'step', step: 'location' });
    expect(decideShareBack('location')).toEqual({ type: 'step', step: 'photo' });
    expect(decideShareBack('photo')).toEqual({ type: 'confirm-cancel' });
  });
});

describe('canContinueFromPhoto', () => {
  const photo = { uri: 'file://a.jpg', width: 100, height: 100, claimedRegion: null };

  it('needs a photo', () => {
    expect(canContinueFromPhoto(null, 'idle')).toBe(false);
  });

  it.each<UploadPhase>(['failed', 'cancelled'])(
    'stops on a %s upload, which starts again only on a retry (#676)',
    (phase) => {
      expect(canContinueFromPhoto(photo, phase)).toBe(false);
    },
  );

  it.each<UploadPhase>(['idle', 'preparing', 'uploading', 'scanning', 'ready', 'offline'])(
    'continues while the upload is %s, with no claimed region',
    (phase) => {
      expect(canContinueFromPhoto(photo, phase)).toBe(true);
    },
  );
});
