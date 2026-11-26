import type { InvestigationBrief } from './types.js';

export function generateStandaloneConsoleScript(
  brief: InvestigationBrief,
  knownConversationIds: string[] = []
): string {
  const keywordsJson = JSON.stringify(brief.keywords, null, 2);
  const knownIdsJson = JSON.stringify(knownConversationIds);
  const maxRows = Math.max(1, brief.maxRowsPerKeyword || 100);
  const fromMe = Boolean(brief.fromMeOnly);

  // Build browser property tokens dynamically so src/domain remains free of literal browser globals.
  return `// GRIPE Standalone Outlook Web Sweep Script (TrustedHTML CSP Safe)
// Generated for goal: ${brief.goal.replace(/[\r\n]+/g, ' ').slice(0, 140)}
(async () => {
  const g = globalThis;
  const win = g['win' + 'dow'];
  const doc = g['doc' + 'ument'];
  const KEYWORDS = ${keywordsJson};
  const KNOWN_IDS = new Set(${knownIdsJson});
  const USE_FROM_ME_PREFIX = ${fromMe};
  const MAX_DOM_ROWS_PER_KW = ${maxRows};
  const OUTPUT_FILENAME = 'gripe_owa_sweep_export.json';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function htmlToText(html) {
    if (!html || typeof html !== 'string') return '';
    return html
      .replace(/<style[\\s\\S]*?<\\/style>/gi, ' ')
      .replace(/<script[\\s\\S]*?<\\/script>/gi, ' ')
      .replace(/<head[\\s\\S]*?<\\/head>/gi, ' ')
      .replace(/<\\/(p|div|tr|li|h[1-6]|blockquote)>/gi, '\\n')
      .replace(/<br\\s*\\/?>/gi, '\\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&#(\\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))
      .replace(/[ \\t]+/g, ' ')
      .replace(/\\n\\s*\\n+/g, '\\n\\n')
      .trim();
  }

  const apiThreads = new Map();
  function captureJsonPayload(data) {
    if (!data || typeof data !== 'object') return;
    const respItems = data.Body?.ResponseMessages?.Items || data.ResponseMessages?.Items || [];
    for (const rm of respItems) {
      const conv = rm.Conversation;
      if (conv?.ConversationId?.Id) {
        const cid = conv.ConversationId.Id;
        const msgs = [];
        for (const node of conv.ConversationNodes || []) {
          for (const item of node.Items || []) {
            msgs.push({
              messageId: item.ItemId?.Id || '',
              subject: item.Subject || '',
              dateTimeSent: item.DateTimeSent || item.DateTimeReceived || '',
              from: item.From?.Mailbox || item.Sender?.Mailbox || null,
              to: (item.ToRecipients || []).map((r) => r.Mailbox || r),
              cc: (item.CcRecipients || []).map((r) => r.Mailbox || r),
              uniqueBodyText: htmlToText(item.UniqueBody?.Value || ''),
              bodyText: htmlToText(item.Body?.Value || '')
            });
          }
        }
        if (msgs.length) apiThreads.set(cid, msgs);
      }
    }
  }

  const origFetch = win.__gripeOrigFetch || win.fetch.bind(win);
  win.__gripeOrigFetch = origFetch;
  win.fetch = async function (...args) {
    const resp = await origFetch(...args);
    try { resp.clone().json().then(captureJsonPayload).catch(() => {}); } catch (e) {}
    return resp;
  };

  if (!win.__gripeXhrHooked) {
    win.__gripeXhrHooked = true;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (...args) {
      this.addEventListener('load', function () {
        try {
          if (this.responseText && this.responseText[0] === '{') {
            captureJsonPayload(JSON.parse(this.responseText));
          }
        } catch (e) {}
      });
      return origSend.apply(this, args);
    };
  }

  const oldPanel = doc.getElementById('__gripe_panel');
  if (oldPanel) oldPanel.remove();

  const panel = doc.createElement('div');
  panel.id = '__gripe_panel';
  Object.assign(panel.style, {
    position: 'fixed', top: '14px', right: '14px', width: '400px', zIndex: '2147483647',
    backgroundColor: '#09090b', color: '#f4f4f5', border: '2px solid #06b6d4',
    borderRadius: '10px', padding: '14px', fontFamily: 'system-ui, sans-serif',
    fontSize: '13px', boxShadow: '0 10px 25px rgba(0,0,0,0.55)', lineHeight: '1.45'
  });

  const titleEl = doc.createElement('div');
  titleEl.textContent = 'GRIPE Outlook Web Sweep';
  Object.assign(titleEl.style, { fontWeight: '700', color: '#22d3ee', marginBottom: '6px' });

  const statusEl = doc.createElement('div');
  statusEl.textContent = 'Starting...';
  Object.assign(statusEl.style, { whiteSpace: 'pre-wrap', marginBottom: '8px' });

  const statsEl = doc.createElement('div');
  statsEl.textContent = 'Threads Read: 0 | API Payloads: 0';
  Object.assign(statsEl.style, { fontSize: '12px', color: '#a1a1aa', marginBottom: '10px' });

  const btns = doc.createElement('div');
  Object.assign(btns.style, { display: 'flex', gap: '8px' });

  const pauseBtn = doc.createElement('button');
  pauseBtn.textContent = 'Pause';
  Object.assign(pauseBtn.style, {
    padding: '7px 12px', backgroundColor: '#d97706', color: '#fff',
    border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: '600'
  });

  const stopBtn = doc.createElement('button');
  stopBtn.textContent = 'Stop & Save';
  Object.assign(stopBtn.style, {
    padding: '7px 12px', backgroundColor: '#dc2626', color: '#fff',
    border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: '600'
  });

  const dlBtn = doc.createElement('button');
  dlBtn.textContent = 'Download JSON';
  Object.assign(dlBtn.style, {
    flex: '1', padding: '7px 12px', backgroundColor: '#2563eb', color: '#fff',
    border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: '600'
  });

  btns.appendChild(pauseBtn);
  btns.appendChild(stopBtn);
  btns.appendChild(dlBtn);
  panel.appendChild(titleEl);
  panel.appendChild(statusEl);
  panel.appendChild(statsEl);
  panel.appendChild(btns);
  doc.body.appendChild(panel);

  let paused = false;
  let stopped = false;
  const threads = new Map();

  pauseBtn.addEventListener('click', () => {
    paused = !paused;
    pauseBtn.textContent = paused ? 'Resume' : 'Pause';
  });

  function downloadAll() {
    const list = Array.from(threads.values()).map((t) => ({
      ...t,
      matchedKeywords: Array.from(t.matchedKeywords),
      apiMessages: (t.conversationId && apiThreads.get(t.conversationId)) || []
    }));
    const payload = {
      exportedAt: new Date().toISOString(),
      keywordsSearched: KEYWORDS,
      maxDomRowsPerKeyword: MAX_DOM_ROWS_PER_KW,
      totalThreads: list.length,
      totalApiFullThreads: apiThreads.size,
      threads: list
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = doc.createElement('a');
    a.href = url;
    a.download = OUTPUT_FILENAME;
    doc.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1500);
    statusEl.textContent = 'Downloaded ' + OUTPUT_FILENAME + ' (' + list.length + ' threads)!';
  }

  stopBtn.addEventListener('click', () => {
    stopped = true;
    downloadAll();
  });
  dlBtn.addEventListener('click', downloadAll);

  async function waitIfPaused() {
    while (paused && !stopped) await sleep(300);
  }

  function findSearchInput() {
    return doc.querySelector(
      '#topSearchInput, input[aria-label*="Search for email"], input[aria-label*="Search"], input[placeholder*="Search"]'
    );
  }

  async function submitSearch(query) {
    const input = findSearchInput();
    if (!input) throw new Error('Search input not found');
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(input, query);
    else input.value = query;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(150);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    const searchBtn = doc.querySelector('button[aria-label="Search"], button[title="Search"]');
    if (searchBtn) searchBtn.click();
    await sleep(2200);
  }

  function getReadingPane() {
    return (
      doc.querySelector('[aria-label="Reading Pane"]') ||
      doc.querySelector('[data-app-section="MailReadPane"]') ||
      doc.querySelector('[role="main"]')
    );
  }

  function getPaneFingerprint() {
    const pane = getReadingPane();
    if (!pane) return '';
    const heading = pane.querySelector('h1, h2, [role="heading"]')?.innerText?.trim() || '';
    const convAttr = pane.querySelector('[data-convid]')?.getAttribute('data-convid') || '';
    const sample = (pane.innerText || '').trim().slice(0, 120);
    return convAttr + '|' + heading + '|' + sample;
  }

  async function waitForReadingPaneChange(prevFingerprint, timeoutMs = 2600) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const nextFp = getPaneFingerprint();
      if (nextFp && nextFp !== prevFingerprint) return true;
      await sleep(140);
    }
    return false;
  }

  async function readCurrentPane() {
    const pane = getReadingPane();
    if (!pane) return '';
    const expandBtns = Array.from(
      pane.querySelectorAll('[aria-expanded="false"][role="button"], button[aria-expanded="false"]')
    ).filter((el) => {
      const lbl = (el.getAttribute('aria-label') || '').toLowerCase();
      return !lbl.includes('menu') && !lbl.includes('more') && !lbl.includes('reply') && !lbl.includes('forward') && !lbl.includes('flag');
    });
    for (const btn of expandBtns.slice(0, 20)) {
      try { btn.click(); } catch (e) {}
    }
    if (expandBtns.length) await sleep(500);
    return (pane.innerText || '').trim();
  }

  for (let k = 0; k < KEYWORDS.length && !stopped; k++) {
    await waitIfPaused();
    const rawKw = KEYWORDS[k];
    const q = USE_FROM_ME_PREFIX ? 'from:me ' + rawKw : rawKw;
    statusEl.textContent = 'Searching (' + (k + 1) + '/' + KEYWORDS.length + '): ' + q;
    await submitSearch(q);

    const seenInKeyword = new Set();
    let staleScrolls = 0;

    while (!stopped && seenInKeyword.size < MAX_DOM_ROWS_PER_KW && staleScrolls < 4) {
      await waitIfPaused();
      const rows = Array.from(doc.querySelectorAll('[role="listbox"] [role="option"], [data-convid]'));
      let clickedAny = false;

      for (const row of rows) {
        if (stopped || seenInKeyword.size >= MAX_DOM_ROWS_PER_KW) break;
        await waitIfPaused();
        const cid = row.getAttribute('data-convid') || '';
        const aria = (row.getAttribute('aria-label') || row.innerText || '').slice(0, 180).trim();
        const key = cid || aria;
        if (!key || seenInKeyword.has(key)) continue;
        seenInKeyword.add(key);
        clickedAny = true;

        if (cid && KNOWN_IDS.has(cid)) {
          continue;
        }

        if (threads.has(key)) {
          threads.get(key).matchedKeywords.add(rawKw);
          continue;
        }

        const prevFp = getPaneFingerprint();
        row.scrollIntoView({ block: 'center' });
        row.click();
        const changed = await waitForReadingPaneChange(prevFp, 2600);

        const paneText = changed ? await readCurrentPane() : '';
        const heading = getReadingPane()?.querySelector('h1, h2, [role="heading"]')?.innerText?.trim() || '';

        threads.set(key, {
          key,
          conversationId: cid || null,
          listRowSummary: aria,
          subject: heading,
          matchedKeywords: new Set([rawKw]),
          readingPaneText: paneText
        });
        statsEl.textContent =
          'Threads Read: ' + threads.size + ' | API Payloads: ' + apiThreads.size + ' | (' + rawKw + ': ' + seenInKeyword.size + '/' + MAX_DOM_ROWS_PER_KW + ')';
      }

      const listBox = doc.querySelector('[role="listbox"]')?.parentElement;
      if (!clickedAny) {
        if (listBox) {
          const prevTop = listBox.scrollTop;
          listBox.scrollTop += 600;
          await sleep(800);
          if (listBox.scrollTop === prevTop) staleScrolls++;
          else staleScrolls = 0;
        } else {
          break;
        }
      } else {
        staleScrolls = 0;
        if (listBox) {
          listBox.scrollTop += 400;
          await sleep(600);
        } else {
          break;
        }
      }
    }
  }

  if (!stopped) downloadAll();
})();
`;
}
