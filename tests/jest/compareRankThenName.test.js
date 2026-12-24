import { compareRankThenName } from '../../lib/utils/general';

// Slots as [rank, name], sorted the way Schema Editor saves them.
const order = (slots) =>
  [...slots]
    .sort((a, b) => compareRankThenName(a[0], a[1], b[0], b[1]))
    .map(([, name]) => name);

describe('slot save order', () => {
  test('by rank, then by name', () => {
    expect(order([[2, 'b'], [1, 'z'], [2, 'a']])).toEqual(['z', 'a', 'b']);
  });

  test('blank, 0 and non-numeric ranks come last, by name', () => {
    expect(order([['', 'd'], [0, 'c'], [3, 'x'], [null, 'a'], ['n/a', 'b']]))
      .toEqual(['x', 'a', 'b', 'c', 'd']);
  });

  test('ranks given as text sort as numbers', () => {
    expect(order([['10', 'a'], ['9', 'b']])).toEqual(['b', 'a']);
  });

  test('the same slots give the same order from any starting order', () => {
    const slots = [[2, 'b'], ['', 'y'], [2, 'a'], [0, 'x'], [1, 'c']];
    const expected = order(slots);
    for (let i = 0; i < 10; i++) {
      const shuffled = [...slots].sort(() => Math.random() - 0.5);
      expect(order(shuffled)).toEqual(expected);
    }
    expect(expected).toEqual(['c', 'a', 'b', 'x', 'y']);
  });

  test('names compare by character code, not locale', () => {
    expect(order([[1, 'b'], [1, 'B'], [1, 'a']])).toEqual(['B', 'a', 'b']);
  });
});
