(() => {
  const win = window as unknown as Record<string, unknown>;
  if (win.__gripeMainHookInstalled) return;
  win.__gripeMainHookInstalled = true;

  function htmlToText(html: unknown): string {
    if (!html || typeof html !== 'string') return '';
    return html
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<head[\s\S]*?<\/head>/gi, ' ')
      .replace(/<\/(p|div|tr|li|h[1-6]|blockquote)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(parseInt(n, 10)))
      .replace(/[ \t]+/g, ' ')
      .replace(/\n\s*\n+/g, '\n\n')
      .trim();
  }

  interface OwaMailbox {
    Name?: string;
    EmailAddress?: string;
    RoutingType?: string;
  }

  interface OwaRecipient {
    Mailbox?: OwaMailbox;
  }

  interface OwaItem {
    ItemId?: { Id?: string };
    Subject?: string;
    DateTimeSent?: string;
    DateTimeReceived?: string;
    From?: { Mailbox?: OwaMailbox };
    Sender?: { Mailbox?: OwaMailbox };
    ToRecipients?: Array<OwaRecipient | OwaMailbox>;
    CcRecipients?: Array<OwaRecipient | OwaMailbox>;
    UniqueBody?: { Value?: string };
    Body?: { Value?: string };
  }

  interface OwaNode {
    Items?: OwaItem[];
  }

  interface OwaResponseItem {
    Conversation?: {
      ConversationId?: { Id?: string };
      ConversationNodes?: OwaNode[];
    };
  }

  interface OwaPayload {
    Body?: { ResponseMessages?: { Items?: OwaResponseItem[] } };
    ResponseMessages?: { Items?: OwaResponseItem[] };
  }

  function extractMailbox(entry: OwaRecipient | OwaMailbox | undefined): OwaMailbox | string {
    if (!entry) return '';
    if ('Mailbox' in entry && entry.Mailbox) return entry.Mailbox;
    return entry as OwaMailbox;
  }

  function captureJsonPayload(data: unknown): void {
    if (!data || typeof data !== 'object') return;
    const payload = data as OwaPayload;
    const respItems =
      payload.Body?.ResponseMessages?.Items || payload.ResponseMessages?.Items || [];

    for (const rm of respItems) {
      const conv = rm?.Conversation;
      const cid = conv?.ConversationId?.Id;
      if (!cid) continue;

      const messages = [];
      for (const node of conv.ConversationNodes || []) {
        for (const item of node.Items || []) {
          messages.push({
            messageId: item.ItemId?.Id || '',
            subject: item.Subject || '',
            dateTimeSent: item.DateTimeSent || item.DateTimeReceived || '',
            from: item.From?.Mailbox || item.Sender?.Mailbox || null,
            to: (item.ToRecipients || []).map(extractMailbox),
            cc: (item.CcRecipients || []).map(extractMailbox),
            uniqueBodyText: htmlToText(item.UniqueBody?.Value || ''),
            bodyText: htmlToText(item.Body?.Value || '')
          });
        }
      }

      if (messages.length > 0) {
        window.postMessage(
          {
            source: 'GRIPE_OWA_MAIN',
            type: 'API_THREAD',
            conversationId: cid,
            messages
          },
          '*'
        );
      }
    }
  }

  const origFetch =
    (win.__gripeOrigFetch as typeof window.fetch | undefined) || window.fetch.bind(window);
  win.__gripeOrigFetch = origFetch;

  window.fetch = async function (...args: Parameters<typeof window.fetch>): Promise<Response> {
    const resp = await origFetch(...args);
    try {
      const cloned = resp.clone();
      cloned
        .json()
        .then(captureJsonPayload)
        .catch(() => {});
    } catch {
      // Ignore non-JSON or opaque responses
    }
    return resp;
  };

  if (!win.__gripeXhrHooked) {
    win.__gripeXhrHooked = true;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (
      this: XMLHttpRequest,
      ...args: Parameters<XMLHttpRequest['send']>
    ): void {
      this.addEventListener('load', function () {
        try {
          if (this.responseText && this.responseText[0] === '{') {
            captureJsonPayload(JSON.parse(this.responseText));
          }
        } catch {
          // Ignore invalid JSON payloads
        }
      });
      return origSend.apply(this, args);
    };
  }
})();
