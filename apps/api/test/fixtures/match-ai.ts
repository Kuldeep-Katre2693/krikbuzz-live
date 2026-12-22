import type { AiProvider } from '../../src/ai/provider.ts';

export const fixtureAiProvider: AiProvider = {
  async completeJson(request) {
    const input = JSON.parse(request.input);
    if (request.schemaName === 'ball_commentary') {
      const lines: Record<string, string> = {
        dot: 'A dot ball from [bowler] to [batter].',
        four: '[batter] takes four off [bowler].',
        six: '[batter] takes six off [bowler].',
        wicket: '[bowler] bowls [batter].',
        wide: 'A wide from [bowler].',
        no_ball: 'A no-ball from [bowler] with [batRuns] off the bat.',
        runs: '[batter] scores [batRuns] off [bowler].',
      };
      return { id: input.id, line: lines[input.outcome] };
    }
    if (request.schemaName === 'innings_highlights') {
      return { highlights: ['Innings total: [total].', 'Batting highlight: [batting].', 'Bowling highlight: [bowling].'] };
    }
    if (request.schemaName === 'match_intent') {
      const kind = input.question.toLowerCase().includes('top scorer') ? 'top_scorer' : 'score';
      return { kind, player: null, cycle: null };
    }
    return { allowed: true, category: 'safe' };
  },
};
