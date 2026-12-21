import { describe, expect, test } from 'vitest';
import { cricketScore, scoreDelivery, type Outcome } from '../src/services/scoring.ts';

const initial = {
  runs: 0, wickets: 0, legalBalls: 0, striker: 1, nonStriker: 2,
  completed: false, freeHit: false, target: null,
};
const dot = { kind: 'legal', runs: 0 } as const;
const wide = { kind: 'wide' } as const;
const wicket = { kind: 'wicket' } as const;

describe('cricket scoring', () => {
  test.each([0, 1, 2, 3, 4, 6] as const)('scores %i off the bat on a legal ball', runs => {
    const { innings, delivery } = scoreDelivery(initial, { kind: 'legal', runs });
    expect(innings).toMatchObject({ runs, wickets: 0, legalBalls: 1 });
    expect(delivery).toMatchObject({ runsOffBat: runs, extras: 0, extraType: null, isLegal: true, isWicket: false });
  });

  test('scores an ordinary wicket', () => {
    const { innings, delivery } = scoreDelivery(initial, wicket);
    expect(innings).toMatchObject({ runs: 0, wickets: 1, legalBalls: 1 });
    expect(delivery).toMatchObject({ isWicket: true, isLegal: true });
  });

  test.each([
    [wide, 1, 'wide'],
    [{ kind: 'no_ball', runs: 2 }, 3, 'no_ball'],
  ] satisfies [Outcome, number, string][])('scores illegal delivery %j', (outcome, runs, extraType) => {
    const { innings, delivery } = scoreDelivery(initial, outcome);
    expect(innings).toMatchObject({ runs, legalBalls: 0, striker: 1, nonStriker: 2 });
    expect(delivery).toMatchObject({ extraType, extras: 1, isLegal: false, over: 1, ballInOver: 1 });
  });

  test.each([[0, '0.0'], [5, '0.5'], [6, '1.0'], [27, '4.3']] as const)(
    'formats %i legal balls as %s', (legalBalls, overs) => {
      expect(cricketScore(42, 0, legalBalls).overs).toBe(overs);
    },
  );

  test('calculates run rate from legal-ball count to two decimal places', () => {
    expect(cricketScore(42, 1, 27).runRate).toBe(9.33);
  });

  test('returns zero run rate before the first legal ball', () => {
    expect(cricketScore(2, 0, 0).runRate).toBe(0);
  });

  test('completes an over after six legal deliveries and swaps strike', () => {
    let state = initial;
    for (let count = 0; count < 6; count++) state = { ...state, ...scoreDelivery(state, dot).innings };
    expect(state).toMatchObject({ legalBalls: 6, striker: 2, nonStriker: 1 });
    expect(scoreDelivery(state, dot).delivery).toMatchObject({ over: 2, ballInOver: 1 });
  });

  test('a wide after five legal balls repeats the sixth position', () => {
    const state = { ...initial, legalBalls: 5 };
    const illegal = scoreDelivery(state, wide);
    const legal = scoreDelivery({ ...state, ...illegal.innings }, dot);
    expect(illegal.delivery).toMatchObject({ over: 1, ballInOver: 6, scoreLegalBalls: 5 });
    expect(legal.delivery).toMatchObject({ over: 1, ballInOver: 6, scoreLegalBalls: 6 });
  });

  test('rotates strike on an odd run and applies both swaps on the last ball', () => {
    const single = { kind: 'legal', runs: 1 } as const;
    expect(scoreDelivery(initial, single).innings).toMatchObject({ striker: 2, nonStriker: 1 });
    expect(scoreDelivery({ ...initial, legalBalls: 5 }, single).innings).toMatchObject({ striker: 1, nonStriker: 2 });
  });

  test('introduces the next batter on a wicket', () => {
    expect(scoreDelivery(initial, wicket).innings).toMatchObject({ striker: 3, nonStriker: 2 });
    expect(scoreDelivery({ ...initial, legalBalls: 5 }, wicket).innings).toMatchObject({ striker: 2, nonStriker: 3 });
  });

  test('ends an innings at ten wickets', () => {
    expect(scoreDelivery({ ...initial, wickets: 9, striker: 11 }, wicket).innings)
      .toMatchObject({ wickets: 10, completed: true });
  });

  test('ends an innings after 120 legal balls', () => {
    const state = { ...initial, legalBalls: 119 };
    expect(scoreDelivery(state, wide).innings.completed).toBe(false);
    expect(scoreDelivery(state, dot).innings).toMatchObject({ legalBalls: 120, completed: true });
  });

  test('ends a chase as soon as an extra reaches the target', () => {
    const state = { ...initial, runs: 49, target: 50, legalBalls: 29 };
    expect(scoreDelivery(state, dot).innings.completed).toBe(false);
    expect(scoreDelivery(state, wide).innings).toMatchObject({ runs: 50, legalBalls: 29, completed: true });
  });

  test('carries a free hit through a wide and clears it on a legal delivery', () => {
    const noBall = scoreDelivery(initial, { kind: 'no_ball', runs: 1 });
    expect(noBall.innings).toMatchObject({ striker: 2, nonStriker: 1, freeHit: true });
    const afterWide = { ...initial, ...scoreDelivery({ ...initial, ...noBall.innings }, wide).innings };
    expect(afterWide.freeHit).toBe(true);
    expect(() => scoreDelivery(afterWide, wicket)).toThrow('free hit');
    expect(scoreDelivery(afterWide, dot).innings.freeHit).toBe(false);
  });

  test('rejects deliveries after the innings has completed', () => {
    expect(() => scoreDelivery({ ...initial, completed: true }, dot)).toThrow('complete');
  });
});
