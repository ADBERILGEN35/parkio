import { upperCaseFor } from '../upperCase';

describe('upperCaseFor', () => {
  it('keeps the Turkish dotted and dotless i apart', () => {
    expect(upperCaseFor('Profil', 'tr')).toBe('PROFİL');
    expect(upperCaseFor('Seviye yol haritası', 'tr')).toBe('SEVİYE YOL HARİTASI');
    expect(upperCaseFor('ılık iğne', 'tr')).toBe('ILIK İĞNE');
  });

  it('upper-cases English without a dotted I', () => {
    expect(upperCaseFor('Community signal', 'en')).toBe('COMMUNITY SIGNAL');
    expect(upperCaseFor('ian', 'en')).toBe('IAN');
  });

  it('does not rely on the engine knowing Turkish', () => {
    const original = String.prototype.toLocaleUpperCase;
    String.prototype.toLocaleUpperCase = String.prototype.toUpperCase;
    try {
      expect(upperCaseFor('Profil', 'tr')).toBe('PROFİL');
    } finally {
      String.prototype.toLocaleUpperCase = original;
    }
  });
});
