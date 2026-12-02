import "deep-chat";
import type { DeepChat } from "deep-chat";

const RETRY_WINDOW_MS = 72 * 60 * 60 * 1000;

declare global {
  interface Window {
    PartitionRecoveryChatConfig?: { apiOrigin?: string; resumeConversation?: boolean };
  }
}

interface ReplyPayload {
  reply?: string;
  source?: { title?: string; url?: string };
}

interface HistoryPayload {
  messages?: Array<{ role?: string; text?: string }>;
  source?: ReplyPayload["source"];
}

interface PendingTurn {
  requestId: string;
  userMessage: string;
  createdAt: number;
}

class ExpiredTurnError extends Error {}
class RejectedTurnError extends Error {}

function configuredApiOrigin(): string | null {
  const { hostname, origin } = window.location;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(hostname);

  const configured = window.PartitionRecoveryChatConfig?.apiOrigin;
  if (!configured) return local ? origin : null;
  try {
    const api = new URL(configured);
    if (api.pathname !== "/" || api.search || api.hash || api.username || api.password) return null;
    if (local) return ["http:", "https:"].includes(api.protocol) && ["localhost", "127.0.0.1", "[::1]"].includes(api.hostname) ? api.origin : null;
    return api.protocol === "https:" ? api.origin : null;
  } catch {
    return null;
  }
}

function apiUrl(apiOrigin: string, path: string): string {
  return new URL(path, apiOrigin).href;
}

function safeMessageHtml(text: string): string {
  const wrapper = document.createElement("div");
  wrapper.className = "chat-plain-text";
  wrapper.textContent = text;
  return wrapper.outerHTML;
}

function validSourceUrl(sourceUrl?: string): string | null {
  try {
    const url = new URL(sourceUrl || "");
    if (url.protocol === "https:" && !url.port && !url.username && !url.password && ["www.diskinternals.com", "diskinternals.com"].includes(url.hostname)) return url.href;
  } catch {
    // No link is shown unless a source was verified by the server.
  }
  return null;
}

async function boot(): Promise<void> {
  const apiOrigin = configuredApiOrigin();
  if (!apiOrigin || document.querySelector("[data-partition-recovery-chat-host]")) return;

  try {
    const statusResponse = await fetch(apiUrl(apiOrigin, "/api/partition-recovery-chat/status"), {
      cache: "no-store", credentials: "omit", mode: "cors",
    });
    if (!statusResponse.ok || (await statusResponse.json()).enabled !== true) return;
  } catch {
    return;
  }
  let sessionId = crypto.randomUUID();
  const resumeConversation = window.PartitionRecoveryChatConfig?.resumeConversation !== false;

  const host = document.createElement("div");
  host.dataset.partitionRecoveryChatHost = "";
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <style>
      :host { position: fixed; inset: 0; z-index: 2147483000; pointer-events: none; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #18212f; }
      *, *::before, *::after { box-sizing: border-box; }
      button, textarea { font: inherit; }
      .launcher { position: fixed; right: 24px; bottom: 24px; pointer-events: auto; border: 0; border-radius: 999px; padding: 14px 20px; color: #fff; background: #0b6b68; box-shadow: 0 8px 24px #0b28293d; font-weight: 650; cursor: pointer; }
      .launcher:hover { background: #075a58; }
      .panel { position: fixed; right: 24px; bottom: 88px; width: min(390px, calc(100vw - 24px)); height: min(620px, calc(100dvh - 112px)); min-height: 0; display: grid; grid-template-rows: auto auto minmax(0, 1fr) auto auto; overflow: hidden; border: 1px solid #dce5e5; border-radius: 18px; background: #fff; box-shadow: 0 18px 48px #0c282a33; pointer-events: auto; }
      .panel[hidden], .source[hidden], .error[hidden], .waiting[hidden] { display: none; }
      .header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 18px 14px; background: #f4f8f7; border-bottom: 1px solid #e5eceb; }
      .title { font-size: 16px; line-height: 1.25; font-weight: 700; }
      .subtitle { margin-top: 3px; font-size: 12px; color: #52615f; }
      .close { width: 36px; height: 36px; border: 0; border-radius: 50%; background: transparent; color: #35413f; font-size: 24px; line-height: 1; cursor: pointer; }
      .close:hover { background: #e5eceb; }
      .notice { margin: 0; padding: 10px 16px; color: #344845; background: #edf6f4; font-size: 12px; line-height: 1.4; }
      .chat-body { display: grid; grid-template-rows: minmax(0, 1fr) auto auto; min-height: 0; }
      deep-chat { display: block; width: 100%; height: 100%; min-height: 0; border: 0; }
      .waiting { margin: 0; padding: 8px 14px; color: #52615f; font-size: 13px; }
      .error { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 14px; background: #fff4f1; color: #8a2f1d; font-size: 13px; line-height: 1.35; }
      .retry { flex: none; border: 0; border-radius: 7px; padding: 7px 10px; color: #fff; background: #9a3b25; font-weight: 600; cursor: pointer; }
      .retry:disabled, .send:disabled { opacity: .65; cursor: wait; }
      .source { display: block; padding: 10px 16px 12px; border-top: 1px solid #edf0f0; color: #0b6b68; font-size: 12px; text-decoration: underline; }
      .composer { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 8px; padding: 12px; border-top: 1px solid #e5eceb; background: #fff; }
      .input { width: 100%; resize: none; border: 1px solid #cbd6d5; border-radius: 9px; padding: 10px 11px; color: #18212f; background: #fff; font-size: 14px; line-height: 1.35; }
      .input:focus-visible { outline: 3px solid #15837e; outline-offset: 1px; border-color: #15837e; }
      .send { min-height: 42px; border: 0; border-radius: 9px; padding: 0 14px; color: #fff; background: #0b6b68; font-weight: 650; cursor: pointer; }
      .send:hover:not(:disabled) { background: #075a58; }
      .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
      button:focus-visible, a:focus-visible { outline: 3px solid #15837e; outline-offset: 2px; }
      @media (max-width: 520px) {
        .launcher { right: 16px; bottom: 16px; }
        .panel { right: 0; bottom: 0; width: 100vw; height: 100dvh; border: 0; border-radius: 0; }
      }
      @media (min-width: 521px) and (max-height: 500px) { .panel { bottom: 16px; height: calc(100dvh - 32px); } }
      @media (prefers-reduced-motion: reduce) { *, *::before, *::after { scroll-behavior: auto !important; transition-duration: .01ms !important; } }
    </style>
    <button class="launcher" type="button" data-chat-launcher aria-expanded="false" aria-controls="partition-recovery-chat-dialog">Lost files or a whole drive? Ask here</button>
    <section class="panel" id="partition-recovery-chat-dialog" data-chat-dialog role="dialog" aria-modal="false" aria-label="Data Recovery Assistant" hidden>
      <header class="header">
        <div><div class="title">Data Recovery Assistant</div><div class="subtitle">How to get back deleted files, lost or formatted drives</div></div>
        <button class="close" type="button" data-chat-close aria-label="Close chat">×</button>
      </header>
      <p class="notice">You’re chatting with AI. Our team may review this conversation to improve the assistant.</p>
      <div class="chat-body">
        <deep-chat></deep-chat>
        <div class="waiting" data-chat-waiting role="status" aria-live="polite" hidden>Working on your answer…</div>
        <div class="error" data-chat-error role="alert" hidden><span data-chat-error-text>We couldn’t get a reply. Please try again.</span><button class="retry" type="button" data-chat-retry>Try again</button></div>
      </div>
      <a class="source" data-chat-source target="_blank" rel="noopener noreferrer" hidden></a>
      <form class="composer" data-chat-form>
        <label class="sr-only" for="partition-recovery-chat-input">Ask the Data Recovery Assistant</label>
        <textarea class="input" id="partition-recovery-chat-input" data-chat-input aria-label="Ask the Data Recovery Assistant" placeholder="E.g. my D: drive is gone after reinstalling Windows" maxlength="4000" rows="2"></textarea>
        <button class="send" type="submit" data-chat-send>Send</button>
      </form>
    </section>
  `;
  const launcher = shadow.querySelector<HTMLButtonElement>("[data-chat-launcher]")!;
  const panel = shadow.querySelector<HTMLElement>("[data-chat-dialog]")!;
  const closeButton = shadow.querySelector<HTMLButtonElement>("[data-chat-close]")!;
  const form = shadow.querySelector<HTMLFormElement>("[data-chat-form]")!;
  const input = shadow.querySelector<HTMLTextAreaElement>("[data-chat-input]")!;
  const sendButton = shadow.querySelector<HTMLButtonElement>("[data-chat-send]")!;
  const waiting = shadow.querySelector<HTMLElement>("[data-chat-waiting]")!;
  const errorPanel = shadow.querySelector<HTMLElement>("[data-chat-error]")!;
  const errorText = shadow.querySelector<HTMLElement>("[data-chat-error-text]")!;
  const retryButton = shadow.querySelector<HTMLButtonElement>("[data-chat-retry]")!;
  const sourceLink = shadow.querySelector<HTMLAnchorElement>("[data-chat-source]")!;
  const chat = shadow.querySelector<"deep-chat">("deep-chat") as DeepChat;
  let failedTurn: PendingTurn | null = null;
  let busy = false;
  let browserToken: string | null = null;
  let restored = !resumeConversation;
  let restorePromise: Promise<void> | null = null;

  const getBrowserToken = () => {
    if (browserToken) return browserToken;
    const storageKey = `partition-recovery-chat.resume.v1.${encodeURIComponent(apiOrigin)}`;
    try {
      const existing = window.localStorage.getItem(storageKey);
      if (existing && /^[0-9a-f]{64}$/.test(existing)) {
        browserToken = existing;
        return browserToken;
      }
    } catch {
      // Keep this visitor's key in memory when browser storage is unavailable.
    }
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    browserToken = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    try {
      window.localStorage.setItem(storageKey, browserToken);
    } catch {
      // This page can still use the in-memory key for the current visit.
    }
    return browserToken;
  };

  const restoreHistory = (): Promise<void> => {
    if (!resumeConversation || restored) return Promise.resolve();
    if (restorePromise) return restorePromise;
    sendButton.disabled = true;
    retryButton.hidden = true;
    errorPanel.hidden = true;
    waiting.textContent = "Loading your earlier conversation…";
    waiting.hidden = false;
    restorePromise = (async () => {
      const response = await fetch(apiUrl(apiOrigin, "/api/partition-recovery-chat/history"), {
        cache: "no-store", credentials: "omit", mode: "cors",
        headers: { Authorization: `Bearer ${getBrowserToken()}` },
      });
      if (!response.ok) throw new Error("The conversation could not be loaded.");
      const history = await response.json() as HistoryPayload;
      if (!Array.isArray(history.messages)) throw new Error("The conversation could not be loaded.");
      for (const message of history.messages) {
        if ((message.role === "user" || message.role === "assistant") && typeof message.text === "string") {
          chat.addMessage({ role: message.role === "assistant" ? "ai" : "user", html: safeMessageHtml(message.text) });
        }
      }
      updateSource(history.source);
      restored = true;
      errorPanel.hidden = true;
    })().catch(() => {
      errorText.textContent = "We couldn’t load your earlier conversation. Try again before sending a message.";
      errorPanel.hidden = false;
      retryButton.hidden = false;
      sendButton.disabled = true;
    }).finally(() => {
      restorePromise = null;
      waiting.textContent = "Working on your answer…";
      waiting.hidden = true;
      if (restored) sendButton.disabled = false;
      requestAnimationFrame(() => chat.scrollToBottom());
    });
    return restorePromise;
  };

  const showExpiredTurn = () => {
    failedTurn = null;
    if (!resumeConversation) sessionId = crypto.randomUUID();
    sendButton.disabled = false;
    retryButton.disabled = false;
    retryButton.hidden = true;
    errorText.textContent = "This request expired. Please enter your message again and send it to start a new request.";
    errorPanel.hidden = false;
    input.focus();
  };

  const showRejectedTurn = () => {
    failedTurn = null;
    sendButton.disabled = false;
    retryButton.disabled = false;
    retryButton.hidden = true;
    errorText.textContent = "This request is no longer active. Send a new message to continue your conversation.";
    errorPanel.hidden = false;
    input.focus();
  };

  chat.demo = true;
  chat.chatStyle = { width: "100%", height: "100%", border: "0", borderRadius: "0", fontFamily: "inherit", backgroundColor: "#fff" };
  chat.auxiliaryStyle = "#input{display:none!important}.chat-plain-text{white-space:pre-wrap;overflow-wrap:anywhere}";
  chat.introMessage = { html: safeMessageHtml('Tell me what happened, for example "drive D: disappeared after a Windows update", and I\'ll suggest what to do next.') };
  chat.messageStyles = {
    default: {
      user: { bubble: { backgroundColor: "#0b6b68", color: "#fff", borderRadius: "14px 14px 4px 14px" } },
      ai: { bubble: { backgroundColor: "#f1f5f4", color: "#18212f", borderRadius: "14px 14px 14px 4px" } },
    },
  };

  const updateSource = (source?: ReplyPayload["source"]) => {
    const url = validSourceUrl(source?.url);
    if (!url) {
      sourceLink.hidden = true;
      return;
    }
    sourceLink.href = url;
    sourceLink.textContent = source?.title ? `Source: ${source.title}` : "DiskInternals source";
    sourceLink.hidden = false;
  };

  const requestReply = async (turn: PendingTurn): Promise<ReplyPayload> => {
    const response = await fetch(apiUrl(apiOrigin, "/api/partition-recovery-chat/message"), {
      method: "POST",
      cache: "no-store",
      credentials: "omit",
      mode: "cors",
      headers: resumeConversation
        ? { "Content-Type": "application/json", Authorization: `Bearer ${getBrowserToken()}` }
        : { "Content-Type": "application/json" },
      body: JSON.stringify({ ...(resumeConversation ? {} : { sessionId }), requestId: turn.requestId, userMessage: turn.userMessage, createdAt: turn.createdAt }),
    });
    if (response.status === 410) throw new ExpiredTurnError();
    if (resumeConversation && response.status === 409) throw new RejectedTurnError();
    if (!response.ok) throw new Error("The assistant is temporarily unavailable.");
    const result = await response.json() as ReplyPayload;
    if (typeof result.reply !== "string" || !result.reply.trim()) throw new Error("The assistant returned an empty reply.");
    return result;
  };

  const sendRequest = async (turn: PendingTurn, retrying = false) => {
    if (busy) return;
    if (retrying && Date.now() - turn.createdAt >= RETRY_WINDOW_MS) {
      showExpiredTurn();
      return;
    }
    if (shadow.activeElement === sendButton || shadow.activeElement === retryButton) input.focus();
    busy = true;
    waiting.hidden = false;
    sendButton.disabled = true;
    if (retrying) {
      retryButton.disabled = true;
      retryButton.textContent = "Retrying…";
      errorText.textContent = "Trying again…";
    } else {
      retryButton.hidden = false;
      errorPanel.hidden = true;
    }

    try {
      if (resumeConversation && !restored) await restoreHistory();
      if (resumeConversation && !restored) return;
      const result = await requestReply(turn);
      chat.addMessage({ role: "ai", html: safeMessageHtml(result.reply) });
      updateSource(result.source);
      failedTurn = null;
      errorPanel.hidden = true;
    } catch (error) {
      if (error instanceof ExpiredTurnError) {
        showExpiredTurn();
      } else if (error instanceof RejectedTurnError) {
        showRejectedTurn();
      } else {
        failedTurn = turn;
        errorText.textContent = "We couldn’t get a reply. Please try again.";
        errorPanel.hidden = false;
      }
    } finally {
      busy = false;
      waiting.hidden = true;
      retryButton.disabled = false;
      retryButton.textContent = "Try again";
      sendButton.disabled = failedTurn !== null || (resumeConversation && !restored);
      requestAnimationFrame(() => {
        if (panel.hidden) return;
        chat.scrollToBottom();
        if (failedTurn && shadow.activeElement === input) retryButton.focus();
      });
    }
  };

  const close = () => {
    panel.hidden = true;
    launcher.setAttribute("aria-expanded", "false");
    launcher.focus();
  };

  launcher.addEventListener("click", () => {
    if (!panel.hidden) {
      close();
      return;
    }
    panel.hidden = false;
    launcher.setAttribute("aria-expanded", "true");
    requestAnimationFrame(() => input.focus());
    void restoreHistory();
  });
  closeButton.addEventListener("click", close);
  shadow.addEventListener("keydown", (event) => {
    if ((event as KeyboardEvent).key === "Escape" && !panel.hidden) close();
  });
  input.addEventListener("keydown", (event) => {
    const keyboardEvent = event as KeyboardEvent;
    if (keyboardEvent.key === "Enter" && !keyboardEvent.shiftKey && !keyboardEvent.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy || failedTurn || (resumeConversation && !restored)) return;
    const content = input.value;
    if (!content.trim()) return;
    input.value = "";
    const turn = { requestId: crypto.randomUUID(), userMessage: content, createdAt: Date.now() };
    chat.addMessage({ role: "user", html: safeMessageHtml(content) });
    void sendRequest(turn);
  });
  retryButton.addEventListener("click", () => {
    if (resumeConversation && !restored && !busy) {
      void restoreHistory();
      return;
    }
    if (!failedTurn || busy) return;
    void sendRequest(failedTurn, true);
  });
  document.body.append(host);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => void boot(), { once: true });
} else {
  void boot();
}
