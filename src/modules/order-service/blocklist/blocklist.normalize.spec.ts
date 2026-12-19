import { normalizeAddress, normalizePhone } from './blocklist.normalize';

describe('normalizePhone', () => {
  it.each([
    '+8801712345678',
    '8801712345678',
    '01712345678',
    '1712345678',
    '+880 1712-345 678',
    '017 1234 5678',
    '008801712345678',
    '+88001712345678',
    '(017) 1234-5678',
    '+880 (1712) 345 678',
    '01712345678 ext 9',
    '01712345678;ext=9',
    '+8801712345678x12',
    '01712345678#3',
    '٠١٧١٢٣٤٥٦٧٨',
    '０１７１２３４５６７８',
    '০১৭১২৩৪৫৬৭৮',
    '+৮৮০১৭১২৩৪৫৬৭৮',
  ])('%s -> 01712345678', (input) => {
    expect(normalizePhone(input)).toBe('01712345678');
  });

  it('keeps digits only when it cannot be normalised', () => {
    expect(normalizePhone('+44 20 7946 0958')).toBe('442079460958');
    expect(normalizePhone('12-34')).toBe('1234');
  });

  it('handles empty input', () => {
    expect(normalizePhone(undefined)).toBe('');
    expect(normalizePhone(null)).toBe('');
  });
});

describe('normalizeAddress', () => {
  it('lowercases and collapses whitespace and punctuation', () => {
    expect(
      normalizeAddress({
        street: ' House #12,  Road-5 ',
        city: 'Dhaka',
        postalCode: '1212',
      }),
    ).toBe('house 12 road 5 dhaka 1212');
  });

  it('omits missing postal code', () => {
    expect(normalizeAddress({ street: 'A.B Street', city: 'DHAKA' })).toBe(
      'a b street dhaka',
    );
  });

  it('matches regardless of formatting', () => {
    expect(
      normalizeAddress({ street: 'House 12, Road 5', city: 'Dhaka' }),
    ).toBe(normalizeAddress({ street: 'house   12 road-5', city: 'DHAKA' }));
  });
});

describe('normalizeAddress extras', () => {
  it('keeps Bangla vowel signs', () => {
    expect(normalizeAddress({ street: 'বাড়ি ১২, রোড ৫' })).toBe(
      'বাড়ি 12 রোড 5',
    );
  });
  it('unifies digit scripts', () => {
    expect(normalizeAddress({ street: 'x', postalCode: '১২০৫' })).toBe(
      normalizeAddress({ street: 'x', postalCode: '1205' }),
    );
  });
  it('expands abbreviations', () => {
    expect(normalizeAddress({ street: '5 Main Rd.', city: 'Dhaka' })).toBe(
      normalizeAddress({ street: '5 main road', city: 'dhaka' }),
    );
    expect(normalizeAddress({ street: 'Apt 3, 2 Park Ave, St 4' })).toBe(
      'apartment 3 2 park avenue street 4',
    );
  });
});

describe('normalizeAddress NFKC', () => {
  it('folds full-width Latin letters', () => {
    expect(normalizeAddress({ street: 'Ｈｏｕｓｅ' })).toBe(
      normalizeAddress({ street: 'house' }),
    );
  });
  it('still distinguishes Bangla words by vowel signs', () => {
    expect(normalizeAddress({ street: 'কিশোর' })).not.toBe(
      normalizeAddress({ street: 'কশর' }),
    );
    expect(normalizeAddress({ street: 'কিশোর' })).toBe('কিশোর');
  });
});
