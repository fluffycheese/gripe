import type { ApiMessage, RawSweepThreadInput } from '../domain/types.js';

interface MainWorldThreadEvent {
  source?: string;
  type?: string;
  conversationId?: string;
  messages?: ApiMessage[];
}

interface StartSweepPayload {
  keywords: string[];
  maxRowsPerKeyword: number;
  fromMeOnly: boolean;
  knownConversationIds?: string[];
}

type ContentCommand =
  | { type: 'PING_OWA' }
  | { type: 'START_SWEEP'; payload: StartSweepPayload }
  | { type: 'PAUSE_SWEEP' }
  | { type: 'RESUME_SWEEP' }
  | { type: 'STOP_SWEEP' };

(() => {
  const win = window as unknown as Record<string, unknown>;
  if (win.__gripeContentInstalled) return;
  win.__gripeContentInstalled = true;

  const apiThreads = new Map<string, ApiMessage[]>();
  let sweepRunning = false;
  let sweepPaused = false;
  let sweepStopped = false;

  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, ms));

  function mergeMessages(existing: ApiMessage[], incoming: ApiMessage[]): ApiMessage[] {
    if (!existing.length) return [...incoming];
    const map = new Map<string, ApiMessage>();
    for (const m of existing) {
      const k = m.messageId || `${m.dateTimeSent}|${m.subject}|${m.uniqueBodyText.slice(0, 60)}`;
      map.set(k, m);
    }
    for (const m of incoming) {
      const k = m.messageId || `${m.dateTimeSent}|${m.subject}|${m.uniqueBodyText.slice(0, 60)}`;
      map.set(k, m);
    }
    return Array.from(map.values());
  }

  window.addEventListener('message', (event: MessageEvent<MainWorldThreadEvent>) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== 'GRIPE_OWA_MAIN' || data.type !== 'API_THREAD') return;
    if (!data.conversationId || !Array.isArray(data.messages)) return;
    const existing = apiThreads.get(data.conversationId) || [];
    apiThreads.set(data.conversationId, mergeMessages(existing, data.messages));
  });

  function findSearchInput(): HTMLInputElement | null {
    return document.querySelector<HTMLInputElement>(
      '#topSearchInput, input[aria-label*="Search for email"], input[aria-label*="Search"], input[placeholder*="Search"]'
    );
  }

  function getReadingPane(): HTMLElement | null {
    return (
      document.querySelector<HTMLElement>('[aria-label="Reading Pane"]') ||
      document.querySelector<HTMLElement>('[data-app-section="MailReadPane"]') ||
      document.querySelector<HTMLElement>('[role="main"]')
    );
  }

  function getPaneFingerprint(): string {
    const pane = getReadingPane();
    if (!pane) return '';
    const heading =
      pane.querySelector('h1, h2, [role="heading"]')?.textContent?.trim() || '';
    const convAttr =
      pane.querySelector('[data-convid]')?.getAttribute('data-convid') || '';
    const sample = (pane.innerText || '').trim().slice(0, 140);
    return `${convAttr}|${heading}|${sample}`;
  }

  async function waitIfPaused(): Promise<void> {
    while (sweepPaused && !sweepStopped) {
      await sleep(250);
    }
  }

  function isPaneBodyPopulated(pane: HTMLElement): boolean {
    const heading =
      pane.querySelector('h1, h2, [role="heading"]')?.textContent?.trim() || '';
    const text = (pane.innerText || '').trim();
    return text.length > heading.length + 60;
  }

  async function waitForReadingPaneMutation(
    prevFingerprint: string,
    timeoutMs = 3500
  ): Promise<boolean> {
    const pane = getReadingPane();
    const initialFp = prevFingerprint;
    const immediate = getPaneFingerprint();
    if (immediate && immediate !== initialFp && (!pane || isPaneBodyPopulated(pane))) {
      await sleep(350);
      return true;
    }

    const mutated = await new Promise<boolean>((resolve) => {
      let settled = false;
      let firstMutationAt = 0;
      let observer: MutationObserver | null = null;
      let pollId: ReturnType<typeof setInterval> | null = null;
      let timeoutId: ReturnType<typeof setTimeout> | null = null;

      const finish = (didMutate: boolean) => {
        if (settled) return;
        settled = true;
        observer?.disconnect();
        if (pollId !== null) clearInterval(pollId);
        if (timeoutId !== null) clearTimeout(timeoutId);
        resolve(didMutate);
      };

      const check = () => {
        if (sweepStopped) {
          finish(false);
          return;
        }
        const activePane = getReadingPane();
        const nextFp = getPaneFingerprint();
        if (nextFp && nextFp !== initialFp) {
          if (!firstMutationAt) firstMutationAt = Date.now();
          const bodyReady = !activePane || isPaneBodyPopulated(activePane);
          const settleElapsed = Date.now() - firstMutationAt;
          if ((bodyReady && settleElapsed >= 450) || settleElapsed >= 1200) {
            finish(true);
          }
        }
      };

      if (pane) {
        observer = new MutationObserver(check);
        observer.observe(pane, { childList: true, subtree: true, characterData: true });
      }
      pollId = setInterval(check, 120);
      timeoutId = setTimeout(() => {
        finish(Boolean(firstMutationAt) || (getPaneFingerprint() !== initialFp));
      }, timeoutMs);
    });

    if (mutated) {
      await sleep(350);
    }
    return mutated;
  }

  async function submitSearch(query: string): Promise<void> {
    const input = findSearchInput();
    if (!input) {
      throw new Error('Outlook Web search input not found. Please sign in to your mailbox.');
    }

    input.focus();
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )?.set;
    if (setter) {
      setter.call(input, query);
    } else {
      input.value = query;
    }

    input.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(150);
    input.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true
      })
    );
    input.dispatchEvent(
      new KeyboardEvent('keyup', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true
      })
    );

    const searchBtn = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Search"], button[title="Search"]'
    );
    if (searchBtn) {
      searchBtn.click();
    }

    await sleep(2000);
  }

  async function readCurrentPane(): Promise<{ heading: string; paneText: string }> {
    const pane = getReadingPane();
    if (!pane) return { heading: '', paneText: '' };

    const expandBtns = Array.from(
      pane.querySelectorAll<HTMLElement>(
        '[aria-expanded="false"][role="button"], button[aria-expanded="false"]'
      )
    ).filter((el) => {
      const lbl = (el.getAttribute('aria-label') || '').toLowerCase();
      return (
        !lbl.includes('menu') &&
        !lbl.includes('more') &&
        !lbl.includes('reply') &&
        !lbl.includes('forward') &&
        !lbl.includes('flag')
      );
    });

    for (const btn of expandBtns.slice(0, 20)) {
      try {
        btn.click();
      } catch {
        // Ignore unclickable controls
      }
    }
    if (expandBtns.length > 0) {
      await sleep(450);
    }

    const heading =
      pane.querySelector('h1, h2, [role="heading"]')?.textContent?.trim() || '';
    const paneText = (pane.innerText || '').trim();
    return { heading, paneText };
  }

  function sendRuntimeMessage(payload: Record<string, unknown>): void {
    try {
      chrome.runtime.sendMessage(payload).catch(() => {});
    } catch {
      // Ignore when extension context is closed
    }
  }

  async function runSweep(payload: StartSweepPayload): Promise<void> {
    sweepRunning = true;
    sweepPaused = false;
    sweepStopped = false;

    const keywords = (payload.keywords || []).map((k) => k.trim()).filter(Boolean);
    const maxRows = Math.max(1, payload.maxRowsPerKeyword || 100);
    const fromMeOnly = Boolean(payload.fromMeOnly);
    const knownIds = new Set((payload.knownConversationIds || []).filter(Boolean));

    const capturedThreads = new Map<
      string,
      {
        key: string;
        conversationId: string | null;
        subject: string;
        listRowSummary: string;
        matchedKeywords: Set<string>;
        readingPaneText: string;
      }
    >();

    try {
      if (!findSearchInput()) {
        throw new Error('Outlook Web search input not mounted. Please sign in first.');
      }
      if (keywords.length === 0) {
        throw new Error('Add at least one keyword to the Investigation Brief before sweeping.');
      }

      for (let k = 0; k < keywords.length && !sweepStopped; k++) {
        await waitIfPaused();
        if (sweepStopped) break;

        const rawKw = keywords[k];
        const query = fromMeOnly ? `from:me ${rawKw}` : rawKw;

        sendRuntimeMessage({
          type: 'SWEEP_PROGRESS',
          phase: 'searching',
          keywordIndex: k + 1,
          totalKeywords: keywords.length,
          currentKeyword: rawKw,
          query,
          rowsInKeyword: 0,
          maxRowsPerKeyword: maxRows,
          threadsCaptured: capturedThreads.size,
          apiPayloads: apiThreads.size,
          paused: sweepPaused
        });

        await submitSearch(query);

        const seenInKeyword = new Set<string>();
        let staleScrolls = 0;

        while (!sweepStopped && seenInKeyword.size < maxRows && staleScrolls < 4) {
          await waitIfPaused();
          if (sweepStopped) break;

          const rows = Array.from(
            document.querySelectorAll<HTMLElement>(
              '[role="listbox"] [role="option"], [data-convid]'
            )
          );
          let processedAny = false;

          for (const row of rows) {
            if (sweepStopped || seenInKeyword.size >= maxRows) break;
            await waitIfPaused();
            if (sweepStopped) break;

            const cid = row.getAttribute('data-convid') || '';
            const aria = (row.getAttribute('aria-label') || row.innerText || '')
              .slice(0, 240)
              .trim();
            const key = cid || aria;
            if (!key || seenInKeyword.has(key)) continue;

            seenInKeyword.add(key);
            processedAny = true;

            const existing = capturedThreads.get(key);
            if (existing) {
              existing.matchedKeywords.add(rawKw);
              continue;
            }

            // Incremental delta sweep: skip re-clicking already persisted conversationIds
            if (cid && knownIds.has(cid)) {
              capturedThreads.set(key, {
                key,
                conversationId: cid,
                subject: '',
                listRowSummary: aria,
                matchedKeywords: new Set([rawKw]),
                readingPaneText: ''
              });
              sendRuntimeMessage({
                type: 'SWEEP_PROGRESS',
                phase: 'delta_skip',
                keywordIndex: k + 1,
                totalKeywords: keywords.length,
                currentKeyword: rawKw,
                query,
                rowsInKeyword: seenInKeyword.size,
                maxRowsPerKeyword: maxRows,
                threadsCaptured: capturedThreads.size,
                apiPayloads: apiThreads.size,
                paused: sweepPaused
              });
              continue;
            }

            const prevFp = getPaneFingerprint();
            row.scrollIntoView({ block: 'center' });
            row.click();

            const mutated = await waitForReadingPaneMutation(prevFp, 3500);
            const paneResult = mutated ? await readCurrentPane() : { heading: '', paneText: '' };

            // PaneLen: 0 fallback: always preserve thread using listRowSummary + any apiMessages
            capturedThreads.set(key, {
              key,
              conversationId: cid || null,
              subject: paneResult.heading,
              listRowSummary: aria,
              matchedKeywords: new Set([rawKw]),
              readingPaneText: paneResult.paneText
            });

            sendRuntimeMessage({
              type: 'SWEEP_PROGRESS',
              phase: 'reading',
              keywordIndex: k + 1,
              totalKeywords: keywords.length,
              currentKeyword: rawKw,
              query,
              rowsInKeyword: seenInKeyword.size,
              maxRowsPerKeyword: maxRows,
              threadsCaptured: capturedThreads.size,
              apiPayloads: apiThreads.size,
              paused: sweepPaused
            });
          }

          const listBox = document.querySelector('[role="listbox"]')?.parentElement;
          if (!listBox) break;

          const prevTop = listBox.scrollTop;
          listBox.scrollTop += processedAny ? 400 : 600;
          await sleep(processedAny ? 550 : 750);

          if (!processedAny) {
            if (listBox.scrollTop === prevTop) staleScrolls++;
            else staleScrolls = 0;
          } else {
            staleScrolls = 0;
          }
        }
      }

      const rawThreads: RawSweepThreadInput[] = Array.from(capturedThreads.values()).map((t) => ({
        key: t.key,
        conversationId: t.conversationId,
        subject: t.subject,
        listRowSummary: t.listRowSummary,
        matchedKeywords: Array.from(t.matchedKeywords),
        readingPaneText: t.readingPaneText,
        apiMessages: (t.conversationId && apiThreads.get(t.conversationId)) || []
      }));

      sendRuntimeMessage({
        type: 'SWEEP_COMPLETE',
        stopped: sweepStopped,
        keywordsSearched: keywords,
        rawThreads,
        apiPayloads: apiThreads.size
      });
    } catch (err) {
      sendRuntimeMessage({
        type: 'SWEEP_ERROR',
        error: err instanceof Error ? err.message : String(err)
      });
    } finally {
      sweepRunning = false;
      sweepPaused = false;
      sweepStopped = false;
    }
  }

  chrome.runtime.onMessage.addListener((message: ContentCommand, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return;

    if (message.type === 'PING_OWA') {
      const searchInput = findSearchInput();
      sendResponse({
        ok: true,
        authenticated: Boolean(searchInput),
        url: window.location.href,
        host: window.location.host,
        apiThreadCount: apiThreads.size,
        sweeping: sweepRunning,
        paused: sweepPaused
      });
      return;
    }

    if (message.type === 'START_SWEEP') {
      if (sweepRunning) {
        sendResponse({ ok: false, error: 'A sweep is already running on this tab.' });
        return;
      }
      void runSweep(message.payload);
      sendResponse({ ok: true, started: true });
      return;
    }

    if (message.type === 'PAUSE_SWEEP') {
      sweepPaused = true;
      sendResponse({ ok: true, paused: true });
      return;
    }

    if (message.type === 'RESUME_SWEEP') {
      sweepPaused = false;
      sendResponse({ ok: true, paused: false });
      return;
    }

    if (message.type === 'STOP_SWEEP') {
      sweepStopped = true;
      sweepPaused = false;
      sendResponse({ ok: true, stopped: true });
      return;
    }
  });
})();
