import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserError, PATH_NAMES, findBrowser, installPaths, launchArgs, readDevToolsUrl } from '../../src/browser/launch';

const failure = (p: Promise<unknown>) => p.then(() => 'resolved', (e: Error) => e.message);

describe('finding a browser', () => {
  test('the install paths: Chrome, then Edge, then Chromium, per platform', () => {
    const env = { PROGRAMFILES: 'C:\\PF', 'PROGRAMFILES(X86)': 'C:\\PF86', LOCALAPPDATA: 'C:\\LA' };
    expect(installPaths(env, 'win32')).toEqual([
      'C:\\PF\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\PF86\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\LA\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\PF86\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\PF\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\LA\\Chromium\\Application\\chrome.exe',
    ]);
    expect(installPaths({}, 'win32')).toEqual([]);
    expect(installPaths({}, 'darwin')).toEqual([
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ]);
    expect(installPaths({}, 'linux')).toEqual([
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/microsoft-edge',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium',
    ]);
    expect(PATH_NAMES).toEqual(['chrome', 'google-chrome', 'google-chrome-stable', 'msedge', 'microsoft-edge', 'chromium', 'chromium-browser']);
  });

  test('ANU_BROWSER first, then PATH in PATH_NAMES order, then the install paths', () => {
    const none = () => null;
    const no = () => false;
    expect(findBrowser({ ANU_BROWSER: '/opt/my-chrome' }, (p) => p === '/opt/my-chrome', none, 'linux')).toBe('/opt/my-chrome');
    expect(() => findBrowser({ ANU_BROWSER: '/opt/gone' }, no, none, 'linux')).toThrow(
      'ANU_BROWSER is /opt/gone, which does not exist',
    );
    const which = (c: string) => (c === 'msedge' ? '/bin/msedge' : c === 'chromium' ? '/bin/chromium' : null);
    expect(findBrowser({}, no, which, 'linux')).toBe('/bin/msedge');
    expect(findBrowser({}, (p) => p === '/usr/bin/chromium' || p === '/snap/bin/chromium', none, 'linux')).toBe('/usr/bin/chromium');
    expect(findBrowser({}, no, none, 'linux')).toBeNull();
  });
});

describe('launching', () => {
  test('the arguments: own profile, a free debugging port, headless unless visible, a blank page', () => {
    expect(launchArgs('/p', false)).toEqual([
      '--user-data-dir=/p',
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      '--headless=new',
      'about:blank',
    ]);
    expect(launchArgs('/p', true)).toEqual(['--user-data-dir=/p', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', 'about:blank']);
  });

  test('readDevToolsUrl waits for both lines of DevToolsActivePort, then times out with a message', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'parmanu-devtools-'));
    const file = join(dir, 'DevToolsActivePort');
    setTimeout(() => writeFileSync(file, '9333\n'), 50);
    setTimeout(() => writeFileSync(file, '9333\n/devtools/browser/abc-123\n'), 250);
    expect(await readDevToolsUrl(dir, 3_000)).toBe('ws://127.0.0.1:9333/devtools/browser/abc-123');
    const empty = mkdtempSync(join(tmpdir(), 'parmanu-devtools-'));
    expect(await failure(readDevToolsUrl(empty, 300))).toBe('the browser did not open its debugging port within 0.3s');
    expect(new BrowserError('x')).toBeInstanceOf(Error);
  });
});
