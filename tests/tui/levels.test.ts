import { afterEach, describe, expect, test } from 'bun:test';
import { LEVELS } from '../../src/models/thinking';
import { Editor } from '../../src/tui/editor';
import { renderFooter } from '../../src/tui/footer';
import { LEVEL_TOKEN, levelBorder } from '../../src/tui/levels';
import { setColor, setDepth } from '../../src/tui/style';
import { detectDepth } from '../../src/tui/theme';

afterEach(() => {
  setColor(!process.env.NO_COLOR);
  setDepth(detectDepth(process.env));
});

describe('thinking level look', () => {
  test('every level has a token; medium keeps the old muted border', () => {
    for (const l of LEVELS) expect(LEVEL_TOKEN[l]).toBeTruthy();
    expect(LEVEL_TOKEN.medium).toBe('ink3');
  });

  test('the editor border takes the level colour; the default is muted', () => {
    setColor(true);
    setDepth('256');
    expect(new Editor().render(40, '', levelBorder('high'))[0]).toContain('\x1b[38;5;33m');
    expect(new Editor().render(40)[0]).toContain('\x1b[38;5;245m');
  });

  test('the footer shows the level and the cost after the model', () => {
    setColor(false);
    const f = renderFooter({ cwd: '/r', model: 'm', tokensIn: 0, tokensOut: 0, busy: false, level: 'high', cost: '$0.00' }, 200);
    expect(f).toContain('m  think high  $0.00');
  });
});
