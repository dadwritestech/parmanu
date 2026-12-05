import { Cdp } from './cdp';
import { BrowserError, launchBrowser, type Launched } from './launch';

export interface PageElement {
  ref: number;
  role: string;
  name: string;
}
export interface Snapshot {
  title: string;
  url: string;
  text: string;
  elements: PageElement[];
}

const KEY_MAP: Record<string, { code: string; vkc: number }> = {
  Enter: { code: 'Enter', vkc: 13 },
  Tab: { code: 'Tab', vkc: 9 },
  Escape: { code: 'Escape', vkc: 27 },
  Backspace: { code: 'Backspace', vkc: 8 },
  Delete: { code: 'Delete', vkc: 46 },
  ArrowUp: { code: 'ArrowUp', vkc: 38 },
  ArrowDown: { code: 'ArrowDown', vkc: 40 },
  ArrowLeft: { code: 'ArrowLeft', vkc: 37 },
  ArrowRight: { code: 'ArrowRight', vkc: 39 },
  PageUp: { code: 'PageUp', vkc: 33 },
  PageDown: { code: 'PageDown', vkc: 34 },
  Home: { code: 'Home', vkc: 36 },
  End: { code: 'End', vkc: 35 },
  Space: { code: 'Space', vkc: 32 },
};

function _sel(ref: number): string {
  return '[data-parmanu-ref="' + ref + '"]';
}

/** Builds the snapshot JS expression. */
function snapshotExpr(): string {
  return `(function(){
    var all=document.querySelectorAll('[data-parmanu-ref]');
    for(var i=0;i<all.length;i++) all[i].removeAttribute('data-parmanu-ref');
    var sel='a[href], button, input:not([type=hidden]), textarea, select, [role=button], [role=link], [role=checkbox], [role=tab], [role=menuitem], [contenteditable="true"]';
    var els=Array.from(document.querySelectorAll(sel));
    var vis=[];
    for(var i=0;i<els.length;i++){
      var e=els[i];
      if(!(e instanceof HTMLElement)) continue;
      try{
        var r=e.getBoundingClientRect();
        if(r.width<=0||r.height<=0) continue;
        if(getComputedStyle(e).visibility==='hidden') continue;
      }catch(x){continue;}
      vis.push(e);
    }
    for(var i=0;i<vis.length;i++){
      vis[i].setAttribute('data-parmanu-ref',String(i+1));
    }
    function roleOf(el){
      var r=el.getAttribute('role');
      if(r) return r;
      var t=el.tagName.toLowerCase();
      if(t==='a') return 'link';
      if(t==='button') return 'button';
      if(t==='select') return 'combobox';
      if(t==='textarea') return 'textbox';
      if(t==='input'){
        var tp=el.type;
        if(tp==='checkbox'||tp==='radio') return tp;
        if(tp==='submit'||tp==='button'||tp==='reset') return 'button';
        return 'textbox';
      }
      return 'generic';
    }
    function nameOf(el){
      var al=el.getAttribute('aria-label');
      if(al&&al.trim()) return al.trim().replace(/\\s+/g,' ').slice(0,80);
      var tag=el.tagName.toLowerCase();
      if((tag==='input'||tag==='textarea'||tag==='select')&&el.getAttribute('placeholder'))
        return el.getAttribute('placeholder').trim().replace(/\\s+/g,' ').slice(0,80);
      if(tag==='input'||tag==='textarea'||tag==='select'){
        var id=el.getAttribute('id');
        if(id){
          var lab=document.querySelector('label[for="'+id+'"]');
          if(lab&&lab.textContent&&lab.textContent.trim())
            return lab.textContent.trim().replace(/\\s+/g,' ').slice(0,80);
        }
        var n=el.getAttribute('name');
        if(n&&n.trim()) return n.trim().replace(/\\s+/g,' ').slice(0,80);
      }
      if(tag==='input'&&['submit','button','reset'].indexOf(el.type)>=0){
        var v=el.value;
        if(v&&v.trim()) return v.trim().replace(/\\s+/g,' ').slice(0,80);
      }
      var txt=el.innerText||el.textContent;
      if(txt&&txt.trim()) return txt.trim().replace(/\\s+/g,' ').slice(0,80);
      return '';
    }
    var txt=(document.body?document.body.innerText:'').replace(/\\n{3,}/g,'\\n\\n').trim().slice(0,8000);
    var elements=vis.map(function(e,i){return {ref:i+1,role:roleOf(e),name:nameOf(e)};}).filter(function(e){return e.name;});
    return {title:document.title,url:location.href,text:txt,elements:elements};
  })()`;
}

/** One browser with one page, driven over CDP. */
export class BrowserPage {
  private constructor(
    private readonly cdp: Cdp,
    private readonly sessionId: string,
    private readonly launched: Launched,
  ) {}

  static async start(o: {
    bin: string;
    profileDir: string;
    visible?: boolean;
    timeoutMs?: number;
  }): Promise<BrowserPage> {
    const launched = await launchBrowser(o);
    const cdp = await Cdp.connect(launched.wsUrl, o.timeoutMs);
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' }, undefined, o.timeoutMs);
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }, undefined, o.timeoutMs);
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    return new BrowserPage(cdp, sessionId, launched);
  }

  private async evaluate(expr: string): Promise<any> {
    const res = await this.cdp.send('Runtime.evaluate', {
      expression: expr,
      returnByValue: true,
      awaitPromise: true,
    }, this.sessionId);
    if (res.exceptionDetails) {
      const desc = res.exceptionDetails.text ?? res.exceptionDetails.exception?.description ?? 'evaluation error';
      throw new BrowserError(desc);
    }
    return res.result?.value;
  }

  private async settle(): Promise<void> {
    await new Promise((r) => setTimeout(r, 150));
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      try {
        const ready = await this.evaluate('document.readyState');
        if (ready === 'complete') return;
      } catch {
        // between documents
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  private async findEl(ref: number): Promise<unknown> {
    const el = await this.evaluate('document.querySelector(' + JSON.stringify(_sel(ref)) + ')');
    if (!el) {
      throw new BrowserError('no element [' + ref + '] on the page; read the page again for fresh refs');
    }
    return el;
  }

  async open(url: string): Promise<void> {
    const loadPromise = this.cdp.waitFor('Page.loadEventFired', (_p, sid) => sid === this.sessionId, 30_000);
    loadPromise.catch(() => {});
    const res = await this.cdp.send('Page.navigate', { url }, this.sessionId);
    if (res.errorText) {
      throw new BrowserError('could not open ' + url + ': ' + res.errorText);
    }
    await loadPromise;
  }

  async snapshot(): Promise<Snapshot> {
    const data = await this.evaluate(snapshotExpr());
    return { title: data.title, url: data.url, text: data.text, elements: data.elements };
  }

  async click(ref: number): Promise<void> {
    const el = await this.findEl(ref);
    const coords = await this.evaluate(
      '(function(){ var e=document.querySelector(' + JSON.stringify(_sel(ref)) + '); var r=e.getBoundingClientRect(); var s=window.scrollX||window.pageXOffset; return {x:r.left+(r.width/2)+s, y:r.top+(r.height/2)+(window.scrollY||window.pageYOffset)}; })()'
    );
    await this.cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: coords.x,
      y: coords.y,
      button: 'left',
    }, this.sessionId);
    await this.cdp.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: coords.x,
      y: coords.y,
      button: 'left',
      clickCount: 1,
    }, this.sessionId);
    await this.cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: coords.x,
      y: coords.y,
      button: 'left',
      clickCount: 1,
      buttons: 0,
    }, this.sessionId);
    await this.settle();
  }

  async type(ref: number, text: string, submit = false): Promise<void> {
    await this.findEl(ref);
    await this.evaluate(
      '(function(){ var e=document.querySelector(' + JSON.stringify(_sel(ref)) + '); e.focus(); if(e.tagName==="TEXTAREA"||e.tagName==="INPUT"){e.value="";} else if(e.isContentEditable){e.textContent="";} return true; })()',
    );
    await this.cdp.send('Input.insertText', { text }, this.sessionId);
    if (submit) await this.press('Enter');
    else await this.settle();
  }

  async press(key: string): Promise<void> {
    const info = KEY_MAP[key];
    if (!info) {
      throw new BrowserError(
        'unknown key: ' + key + '; use one of: Enter, Tab, Escape, Backspace, Delete, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, PageUp, PageDown, Home, End, Space'
      );
    }
    const keyVal = key === 'Space' ? ' ' : key;
    const keyDown: Record<string, unknown> = {
      type: 'keyDown',
      key: keyVal,
      code: info.code,
      windowsVirtualKeyCode: info.vkc,
      nativeVirtualKeyCode: info.vkc,
    };
    if (key === 'Enter') keyDown.text = '\r';
    else if (key === 'Space') keyDown.text = ' ';
    await this.cdp.send('Input.dispatchKeyEvent', keyDown, this.sessionId);
    await this.cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: keyVal,
      code: info.code,
      windowsVirtualKeyCode: info.vkc,
      nativeVirtualKeyCode: info.vkc,
    }, this.sessionId);
    await this.settle();
  }

  async scroll(direction: 'up' | 'down'): Promise<void> {
    const delta = direction === 'down' ? 1 : -1;
    await this.evaluate('window.scrollBy(0, ' + delta + ' * Math.round(window.innerHeight * 0.8))');
  }

  async screenshot(): Promise<Buffer> {
    const { data } = await this.cdp.send('Page.captureScreenshot', { format: 'png' }, this.sessionId);
    return Buffer.from(data, 'base64');
  }

  async back(): Promise<void> {
    const { entries, currentIndex } = await this.cdp.send('Page.getNavigationHistory', {}, this.sessionId);
    if (currentIndex === 0) {
      throw new BrowserError('there is no page to go back to');
    }
    const entry = entries[currentIndex - 1];
    await this.cdp.send('Page.navigateToHistoryEntry', { entryId: entry.id }, this.sessionId);
    // A page restored from the back-forward cache fires no load event: wait for its URL, then settle.
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const href = await this.evaluate('location.href').catch(() => '');
      if (href === entry.url) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await this.settle();
  }

  async close(): Promise<void> {
    try {
      await this.cdp.send('Browser.close', undefined, undefined, 2_000);
    } catch {
      // ignore
    }
    this.cdp.close();
    this.launched.kill();
  }
}
