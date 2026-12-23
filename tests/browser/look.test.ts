import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findBrowser } from '../../src/browser/launch';
import { loadErrors, lookAt, type LookResult } from '../../src/browser/look';

const bin = findBrowser(process.env);

const BARS = `<style>#b{display:flex;align-items:flex-end;height:200px}.bar{width:12px;margin:1px;background:teal}</style><div id="b"></div>
<script>const v=[90,20,70,40,60,30];const draw=()=>{b.innerHTML=v.map(h=>'<div class="bar" style="height:'+h+'px"></div>').join('')};draw();</script>`;

/** Each page has one fault, or none; its walk is run once and the tests read the results. */
const PAGES: Record<string, string> = {
  errorOnClick: `<h1>App</h1><button onclick="nope.add(1)">Save</button>`,
  dead: `<h1>App</h1><button>Add Column</button><button class="tab active">Home</button><button>Undo</button>`,
  sorts: `${BARS}<button onclick="v.sort((a,b)=>a-b);draw()">Sort</button><button onclick="v.reverse();draw()">Flip</button>`,
  barsStay: `${BARS}<p id="s">0</p><button onclick="let i=0;const t=setInterval(()=>{s.textContent=++i;if(i>12)clearInterval(t)},100)">Sort</button>`,
  noPause: `<p id="n">0</p><button onclick="setInterval(()=>n.textContent=+n.textContent+1,100)">Start</button><button onclick="window.paused=true">Pause</button>`,
  pause: `<p id="n">0</p><button onclick="window.t=setInterval(()=>n.textContent=+n.textContent+1,100)">Start</button><button onclick="clearInterval(window.t)">Pause</button>`,
  clock: `<p id="c"></p><script>setInterval(()=>c.textContent=Date.now(),200)</script><button>Theme</button>`,
  format: `<p id="c"></p><script>let h12=false;const T=()=>{const d=new Date();c.textContent=(h12?d.getHours()%12||12:d.getHours())+':'+d.getMinutes()+':'+d.getSeconds()+(h12?' PM':'')};setInterval(T,1000);T()</script><button onclick="h12=!h12">12-hour</button><button>Theme</button>`,
  words: `<p id="c">up</p><script>let k=0;setInterval(()=>c.textContent=['up','down','left'][++k%3],170)</script><button>Theme</button>`,
  nan: `<p id="o">1</p><button onclick="o.textContent='Total: '+(undefined*2)">Sum</button>`,
  blank: `<div id="app"></div>`,
  freezes: `<p>Hi</p><button onclick="for(;;);">Go</button>`,
  forgets: `<input id="i" placeholder="New task"><button onclick="l.innerHTML+='<li>'+i.value+'</li>'">Add</button><ul id="l"></ul>`,
  keeps: `<input id="i" placeholder="New task"><button onclick="localStorage.x=i.value;show()">Add</button><ul id="l"></ul><script>const show=()=>{l.innerHTML='<li>'+(localStorage.x||'none yet')+'</li>'};show()</script>`,
  redraws: `<button onclick="v.push('d');draw()">More</button><ul id="l"></ul><script>const v=['a','b','c'];const draw=()=>{l.innerHTML=v.map(x=>'<li>'+x+'</li>').join('')};draw()</script>`,
  posts: `<p id="o">-</p><button onclick="fetch('http://127.0.0.1:PORT/delete',{method:'POST',mode:'no-cors'}).then(()=>o.textContent='sent',()=>o.textContent='refused')">Send</button>`,
  boxes: `<p id="o">-</p><button onclick="alert('Enter a name')">Check</button><button onclick="if(confirm('Sure?'))o.textContent='yes'">Ask</button>`,
};

describe.skipIf(!bin)('the page walk (a real headless browser)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'parmanu-looktest-'));
  const got: Record<string, LookResult> = {};
  let hits = 0;
  let server: ReturnType<typeof Bun.serve>;

  beforeAll(async () => {
    server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => (hits++, new Response('ok')) });
    const names = Object.keys(PAGES);
    let next = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (next < names.length) {
          const name = names[next++]!;
          const f = join(dir, `${name}.html`);
          writeFileSync(f, `<!doctype html><title>${name}</title><body>${PAGES[name]!.replace('PORT', String(server.port))}`);
          got[name] = await lookAt({ bin: bin!, url: pathToFileURL(f).href, watchMs: 3_000, lanes: 3 });
        }
      }),
    );
  }, 120_000);
  afterAll(() => {
    server?.stop(true);
    rmSync(dir, { recursive: true, force: true });
  });

  test('an uncaught error is hard, and names the button that caused it', () => {
    expect(got.errorOnClick!.hard.join()).toMatch(/nope is not defined.*after using button "Save"/);
  });
  test('a button that does nothing is dead; the chosen tab and Undo on a fresh page are not', () => {
    expect(got.dead!.dead).toEqual(['button "Add Column"']);
    expect(got.dead!.hard).toEqual([]);
  });
  test('bars that end in order are reported in order, and a reversed row counts as a change', () => {
    expect(got.sorts!.dead).toEqual([]);
    expect(got.sorts!.report).toMatch(/button "Flip": clicked: the same elements are now in a different order/);
  });
  test('bars that never move while a counter runs are called out', () => {
    expect(got.barsStay!.report).toMatch(/The 6 bars did not move/);
  });
  test('a Pause that stops nothing is suspicious; one that works is not', () => {
    expect(got.noPause!.dead.join()).toMatch(/did NOT stop.*button "Pause"/);
    expect(got.pause!.report).toMatch(/button "Pause".*the page stopped changing/);
    expect(got.pause!.dead.join()).not.toMatch(/"Pause"/);
  });
  test('what a page changes by itself is not credited to a button', () => {
    expect(got.clock!.report).toMatch(/keeps changing by itself/);
    expect(got.clock!.dead).toEqual(['button "Theme"']);
  });
  test('a new format of a ticking clock is the work of the button; its next second is not', () => {
    expect(got.format!.dead).toEqual(['button "Theme"']);
    expect(got.format!.report).toMatch(/button "12-hour": clicked: text changed: .* PM"/);
    expect(got.words!.dead).toEqual(['button "Theme"']);
  });
  test('a sort that is over at once is said to have shown nothing on the way', () => {
    expect(got.sorts!.report).toMatch(/button "Sort".*in ascending order.*in one step/);
    expect(got.sorts!.report).not.toMatch(/button "Flip".*in one step/);
  });
  test('NaN on screen, a blank page and a frozen page are hard', () => {
    expect(got.nan!.hard.join()).toMatch(/shows "Total: NaN", after using button "Sum"/);
    expect(got.blank!.hard.join()).toMatch(/blank/);
    expect(got.freezes!.hard.join()).toMatch(/froze.*after using button "Go"/);
  }, 1000);
  test('typed text is looked for again after a reload', () => {
    expect(got.forgets!.report).toMatch(/after a reload "Look test" was GONE/);
    expect(got.keeps!.report).toMatch(/after a reload "Look test" was still there/);
  });
  test('a list redrawn for one new row reports the one new row', () => {
    expect(got.redraws!.report).toMatch(/clicked: 1 element appeared: "d"/);
  });
  test('a request that could change something never leaves the browser', () => {
    expect(got.posts!.report).toMatch(/"-" -> "refused"/);
    expect(hits).toBe(0);
  });
  test('alert and confirm boxes are answered and reported', () => {
    expect(got.boxes!.report).toMatch(/showed an alert box: "Enter a name"/);
    expect(got.boxes!.report).toMatch(/showed a confirm box: "Sure\?"; text changed: "-" -> "yes"/);
  });
});

describe.skipIf(!bin)('opening a page once', () => {
  const open = async (html: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'parmanu-loadtest-'));
    const f = join(dir, 'index.html');
    writeFileSync(f, `<!doctype html><body>${html}`);
    try {
      return await loadErrors(bin!, pathToFileURL(f).href);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  test('reports syntax and start-up errors, and nothing for a page that opens', async () => {
    expect((await open('<script>function a( {</script>'))[0]).toContain('SyntaxError');
    expect((await open('<script>const s={};s.items.push(1)</script>'))[0]).toContain('TypeError');
    expect((await open("<script>addEventListener('load',()=>setTimeout(()=>nope(),50))</script>"))[0]).toContain('nope is not defined');
    expect(await open("<script>fetch('http://127.0.0.1:9/x')</script><button onclick=\"nope()\">Go</button>")).toEqual([]);
  }, 60_000);
  test('a library that did not arrive is not the page\'s fault, a syntax error still is', async () => {
    const lib = '<script src="http://127.0.0.1:9/lib.js"></script>';
    expect(await open(`${lib}<script>Lib.start()</script>`)).toEqual([]);
    expect((await open(`${lib}<script>Lib.start(</script>`))[0]).toContain('SyntaxError');
  }, 60_000);
});
