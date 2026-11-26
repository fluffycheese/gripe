const OWA_URL_PATTERNS = [
  'https://outlook.cloud.microsoft/*',
  'https://outlook.office.com/*',
  'https://outlook.live.com/*'
];

const OWA_HOSTS = new Set([
  'outlook.cloud.microsoft',
  'outlook.office.com',
  'outlook.live.com'
]);

const DEFAULT_OWA_MAIL_URL = 'https://outlook.cloud.microsoft/mail/';

type BackgroundCommand =
  | { type: 'CHECK_OWA_STATUS' }
  | {
      type: 'START_OWA_SWEEP';
      payload: {
        keywords: string[];
        maxRowsPerKeyword: number;
        fromMeOnly: boolean;
        knownConversationIds?: string[];
      };
    }
  | { type: 'PAUSE_OWA_SWEEP' }
  | { type: 'RESUME_OWA_SWEEP' }
  | { type: 'STOP_OWA_SWEEP' }
  | { type: 'OPEN_OWA_TAB' }
  | { type: 'OPEN_DASHBOARD'; investigationId?: string };

function isOwaUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return OWA_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

async function findOwaTab(): Promise<chrome.tabs.Tab | null> {
  const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (activeTab?.id && isOwaUrl(activeTab.url)) {
    return activeTab;
  }

  const tabs = await chrome.tabs.query({ url: OWA_URL_PATTERNS });
  const withId = tabs.filter((t) => typeof t.id === 'number');
  if (!withId.length) return null;

  const activeOwa = withId.find((t) => t.active);
  return activeOwa ?? withId[0];
}

async function ensureOwaInjected(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['main-world-owa-hook.js'],
    world: 'MAIN'
  });
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content-owa.js'],
    world: 'ISOLATED'
  });
}

async function sendToOwaTab<T = Record<string, unknown>>(
  tabId: number,
  message: Record<string, unknown>
): Promise<T> {
  await ensureOwaInjected(tabId);
  return (await chrome.tabs.sendMessage(tabId, message)) as T;
}

function enableSidePanelBehavior(): void {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
}

enableSidePanelBehavior();
chrome.runtime.onInstalled.addListener(() => {
  enableSidePanelBehavior();
});

async function handleBackgroundCommand(
  message: BackgroundCommand
): Promise<Record<string, unknown>> {
  if (message.type === 'OPEN_OWA_TAB') {
    const existing = await findOwaTab();
    if (existing?.id) {
      await chrome.tabs.update(existing.id, { active: true });
      if (typeof existing.windowId === 'number') {
        await chrome.windows.update(existing.windowId, { focused: true });
      }
      return { ok: true, tabId: existing.id, reused: true };
    }
    const created = await chrome.tabs.create({ url: DEFAULT_OWA_MAIL_URL });
    return { ok: true, tabId: created.id, reused: false };
  }

  if (message.type === 'OPEN_DASHBOARD') {
    const baseUrl = chrome.runtime.getURL('dashboard.html');
    const targetUrl = message.investigationId
      ? `${baseUrl}?investigationId=${encodeURIComponent(message.investigationId)}`
      : baseUrl;

    const existingTabs = await chrome.tabs.query({ url: `${baseUrl}*` });
    const match = existingTabs.find((t) => typeof t.id === 'number');
    if (match?.id) {
      await chrome.tabs.update(match.id, { url: targetUrl, active: true });
      if (typeof match.windowId === 'number') {
        await chrome.windows.update(match.windowId, { focused: true });
      }
      return { ok: true, tabId: match.id };
    }

    const created = await chrome.tabs.create({ url: targetUrl });
    return { ok: true, tabId: created.id };
  }

  const owaTab = await findOwaTab();
  if (!owaTab?.id) {
    return {
      ok: true,
      tabFound: false,
      authenticated: false,
      error: 'No Outlook Web tab open.'
    };
  }

  if (message.type === 'CHECK_OWA_STATUS') {
    try {
      const ping = await sendToOwaTab<{
        ok?: boolean;
        authenticated?: boolean;
        host?: string;
        url?: string;
        apiThreadCount?: number;
        sweeping?: boolean;
        paused?: boolean;
      }>(owaTab.id, { type: 'PING_OWA' });
      return {
        ok: true,
        tabFound: true,
        tabId: owaTab.id,
        host: ping.host || new URL(owaTab.url || DEFAULT_OWA_MAIL_URL).hostname,
        authenticated: Boolean(ping.authenticated),
        apiThreadCount: ping.apiThreadCount ?? 0,
        sweeping: Boolean(ping.sweeping),
        paused: Boolean(ping.paused)
      };
    } catch (err) {
      return {
        ok: false,
        tabFound: true,
        tabId: owaTab.id,
        authenticated: false,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  if (message.type === 'START_OWA_SWEEP') {
    const res = await sendToOwaTab(owaTab.id, {
      type: 'START_SWEEP',
      payload: message.payload
    });
    return { ...res, tabId: owaTab.id };
  }

  if (message.type === 'PAUSE_OWA_SWEEP') {
    return sendToOwaTab(owaTab.id, { type: 'PAUSE_SWEEP' });
  }

  if (message.type === 'RESUME_OWA_SWEEP') {
    return sendToOwaTab(owaTab.id, { type: 'RESUME_SWEEP' });
  }

  if (message.type === 'STOP_OWA_SWEEP') {
    return sendToOwaTab(owaTab.id, { type: 'STOP_SWEEP' });
  }

  return { ok: false, error: 'Unsupported command.' };
}

chrome.runtime.onMessage.addListener((message: BackgroundCommand, _sender, sendResponse) => {
  if (!message || typeof message !== 'object' || !('type' in message)) return;
  const knownTypes = new Set([
    'CHECK_OWA_STATUS',
    'START_OWA_SWEEP',
    'PAUSE_OWA_SWEEP',
    'RESUME_OWA_SWEEP',
    'STOP_OWA_SWEEP',
    'OPEN_OWA_TAB',
    'OPEN_DASHBOARD'
  ]);
  if (!knownTypes.has(message.type)) return;

  handleBackgroundCommand(message)
    .then(sendResponse)
    .catch((err) => {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      });
    });
  return true;
});
