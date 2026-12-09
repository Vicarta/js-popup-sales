import "deep-chat";
import type { DeepChat } from "deep-chat";
import diAvatar from "./di.webp?inline";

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
  const testSetting = new URLSearchParams(window.location.search).get("di_chat_test");
  let testMode = testSetting === "1";
  try {
    if (testSetting === "1") window.localStorage.setItem("partition-recovery-chat.test-mode", "1");
    if (testSetting === "0") window.localStorage.removeItem("partition-recovery-chat.test-mode");
    if (testSetting !== "1" && testSetting !== "0") {
      testMode = window.localStorage.getItem("partition-recovery-chat.test-mode") === "1";
    }
  } catch {
    // The URL setting still applies to this page when storage is unavailable.
  }

  const host = document.createElement("div");
  host.dataset.partitionRecoveryChatHost = "";
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <style>
      :host { position: fixed; inset: 0; z-index: 2147483000; pointer-events: none; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #18212f; }
      *, *::before, *::after { box-sizing: border-box; }
      button, textarea { font: inherit; }
      .launcher { position: fixed; right: max(20px, env(safe-area-inset-right)); bottom: max(20px, env(safe-area-inset-bottom)); width: min(322px, calc(100vw - 40px)); min-height: 76px; display: grid; grid-template-columns: 78px minmax(0, 1fr) 34px; align-items: center; column-gap: 10px; padding: 8px 12px 8px 6px; border: 0; border-radius: 16px; color: #fff; background: #114f4d; box-shadow: 0 8px 19px #14141440; font-weight: 650; text-align: left; cursor: pointer; pointer-events: auto; }
      .launcher:hover { background: #0e4342; }
      .launcher:active { background: #0b3b39; }
      .launcher[hidden], .starter[hidden] { display: none !important; }
      .mascot { position: relative; align-self: stretch; display: block; clip-path: inset(-35px -25px -8px); }
      .mascot img { display: block; position: absolute; width: 112px; height: auto; max-width: none; left: 50%; bottom: -8px; margin-left: -56px; transform-origin: center bottom; pointer-events: none; }
      .launcher-copy { display: flex; flex-direction: column; gap: 2px; padding-block: 2px; }
      .launcher-copy strong { font-size: 16px; line-height: 1.18; font-weight: 735; letter-spacing: -.012em; }
      .launcher-copy span { color: #cef6e7; font-weight: 690; font-size: 13px; }
      .open-icon { width: 34px; height: 34px; display: grid; place-items: center; border-radius: 50%; color: #16534e; background: #d6f1e7; }
      .open-icon i { width: 13px; height: 11px; border: 1.6px solid currentColor; border-radius: 3px; position: relative; }
      .open-icon i::after { content: ""; position: absolute; width: 5px; height: 5px; left: 2px; bottom: -4px; background: #d6f1e7; border-left: 1.6px solid currentColor; border-bottom: 1.6px solid currentColor; transform: skewY(-39deg); }
      .panel { position: fixed; right: max(20px, env(safe-area-inset-right)); bottom: calc(108px + env(safe-area-inset-bottom)); width: min(390px, calc(100vw - 40px)); height: min(620px, calc(100dvh - 132px - env(safe-area-inset-bottom))); min-height: 0; display: grid; grid-template-rows: auto auto minmax(0, 1fr) auto auto; overflow: hidden; border: 1px solid #dce5e5; border-radius: 18px; background: #fff; box-shadow: 0 18px 48px #0c282a33; pointer-events: auto; }
      .panel[hidden], .source[hidden], .error[hidden], .waiting[hidden] { display: none; }
      .header { display: flex; align-items: center; gap: 8px; padding: 12px 15px 12px 14px; background: #114f4d; color: #fff; }
      .chat-avatar { display: block; flex: none; width: 50px; height: 40px; object-fit: contain; }
      .title { flex: 1; min-width: 0; font-size: 16px; line-height: 1.25; font-weight: 700; }
      .close { width: 44px; height: 44px; flex: none; display: grid; place-items: center; border: 1px solid #8ec3b7; border-radius: 7px; background: transparent; color: #fff; cursor: pointer; }
      .close:hover { background: #1c6661; }
      .close i { width: 14px; height: 14px; position: relative; }
      .close i::before, .close i::after { content: ""; width: 14px; height: 2px; display: block; position: absolute; left: 0; top: 6px; background: currentColor; transform: rotate(45deg); }
      .close i::after { transform: rotate(-45deg); }
      .notice { margin: 0; padding: 10px 16px; color: #344845; background: #edf6f4; font-size: 12px; line-height: 1.4; }
      .chat-body { display: grid; grid-template-rows: minmax(0, 1fr) auto auto auto; min-height: 0; }
      deep-chat { display: block; width: 100%; height: 100%; min-height: 0; border: 0; }
      .starter { margin: 0 12px 8px; min-height: 46px; border: 1px solid #86aba1; border-radius: 9px; padding: 9px 10px; text-align: left; color: #14534a; background: #edf8f4; font-size: 13px; font-weight: 650; cursor: pointer; }
      .starter:hover { background: #dff1e9; }
      .waiting { margin: 0; padding: 8px 14px; color: #52615f; font-size: 13px; }
      .error { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 14px; background: #fff4f1; color: #8a2f1d; font-size: 13px; line-height: 1.35; }
      .retry { flex: none; border: 0; border-radius: 7px; padding: 7px 10px; color: #fff; background: #9a3b25; font-weight: 600; cursor: pointer; }
      .retry:disabled, .send:disabled { opacity: .65; cursor: wait; }
      .source { display: block; padding: 10px 16px 12px; border-top: 1px solid #edf0f0; color: #0b6b68; font-size: 12px; text-decoration: underline; }
      .composer { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 8px; padding: 12px 12px calc(12px + env(safe-area-inset-bottom)); border-top: 1px solid #e5eceb; background: #fff; }
      .composer-label { grid-column: 1 / -1; margin: 0 0 -3px; color: #294b46; font-size: 13px; font-weight: 700; }
      .input { width: 100%; resize: none; border: 1px solid #cbd6d5; border-radius: 9px; padding: 10px 11px; color: #18212f; background: #fff; font-size: 14px; line-height: 1.35; }
      .input:focus-visible { outline: 3px solid #15837e; outline-offset: 1px; border-color: #15837e; }
      .send { min-height: 42px; border: 0; border-radius: 9px; padding: 0 14px; color: #fff; background: #0b6b68; font-weight: 650; cursor: pointer; }
      .send:hover:not(:disabled) { background: #075a58; }
      .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
      button:focus-visible, a:focus-visible { outline: 3px solid #15837e; outline-offset: 2px; }
      @media (max-width: 520px) {
        .launcher { right: max(12px, env(safe-area-inset-right)); bottom: calc(12px + env(safe-area-inset-bottom)); width: min(320px, calc(100vw - 24px - env(safe-area-inset-right) - env(safe-area-inset-left))); min-height: 63px; grid-template-columns: 64px minmax(0, 1fr) 30px; column-gap: 8px; padding-right: 10px; }
        .mascot img { width: 91px; margin-left: -45.5px; }
        .open-icon { width: 30px; height: 30px; }
        .panel { inset: 0; width: auto; height: auto; border: 0; border-radius: 0; }
        .header { padding-top: calc(12px + env(safe-area-inset-top)); }
      }
      @media (min-width: 521px) and (max-height: 500px) { .panel { bottom: calc(16px + env(safe-area-inset-bottom)); height: calc(100dvh - 32px - env(safe-area-inset-bottom)); } }
      @media (prefers-reduced-motion: reduce) { *, *::before, *::after { scroll-behavior: auto !important; transition-duration: .01ms !important; } }
    </style>
    <button class="launcher" type="button" data-chat-launcher aria-expanded="false" aria-controls="partition-recovery-chat-dialog">
      <span class="mascot" aria-hidden="true"><img data-chat-mascot src="${diAvatar}" alt="" width="360" height="288"></span>
      <span class="launcher-copy"><strong>Lost files?</strong><span>Meow here</span></span>
      <span class="open-icon" aria-hidden="true"><i></i></span>
    </button>
    <section class="panel" id="partition-recovery-chat-dialog" data-chat-dialog role="dialog" aria-modal="false" aria-labelledby="partition-recovery-chat-title" hidden>
      <header class="header">
        <img class="chat-avatar" src="${diAvatar}" alt="" width="50" height="40">
        <div class="title" id="partition-recovery-chat-title">Di, your recovery cat</div>
        <button class="close" type="button" data-chat-close aria-label="Close chat"><i aria-hidden="true"></i></button>
      </header>
      <p class="notice">You’re chatting with AI. Our team may review this conversation to improve the assistant.</p>
      <div class="chat-body">
        <deep-chat></deep-chat>
        <button class="starter" type="button" data-chat-starter>My D: drive disappeared. Where do I start?</button>
        <div class="waiting" data-chat-waiting role="status" aria-live="polite" hidden>Working on your answer…</div>
        <div class="error" data-chat-error role="alert" hidden><span data-chat-error-text>We couldn’t get a reply. Please try again.</span><button class="retry" type="button" data-chat-retry>Try again</button></div>
      </div>
      <a class="source" data-chat-source target="_blank" rel="noopener noreferrer" hidden></a>
      <form class="composer" data-chat-form>
        <label class="composer-label" for="partition-recovery-chat-input">Tell Di what happened</label>
        <textarea class="input" id="partition-recovery-chat-input" data-chat-input placeholder="E.g. my D: drive is gone after reinstalling Windows" maxlength="4000" rows="2"></textarea>
        <button class="send" type="submit" data-chat-send>Send</button>
      </form>
    </section>
  `;
  const launcher = shadow.querySelector<HTMLButtonElement>("[data-chat-launcher]")!;
  const panel = shadow.querySelector<HTMLElement>("[data-chat-dialog]")!;
  const closeButton = shadow.querySelector<HTMLButtonElement>("[data-chat-close]")!;
  const form = shadow.querySelector<HTMLFormElement>("[data-chat-form]")!;
  const input = shadow.querySelector<HTMLTextAreaElement>("[data-chat-input]")!;
  const starter = shadow.querySelector<HTMLButtonElement>("[data-chat-starter]")!;
  const mascot = shadow.querySelector<HTMLImageElement>("[data-chat-mascot]")!;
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
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const visibleSince = performance.now();
  const scrollNudgeCooldown = 12_000;
  let scrollNudgePlayed = false;
  let appearanceMotionAllowed = true;
  let previousScrollY = window.scrollY;
  let scrollTimer = 0;
  let appearanceFrame = 0;
  let initialPeekFrame = 0;
  let catAnimation: Animation | null = null;

  const stopLauncherMotion = () => {
    appearanceMotionAllowed = false;
    window.clearTimeout(scrollTimer);
    window.cancelAnimationFrame(appearanceFrame);
    window.cancelAnimationFrame(initialPeekFrame);
    appearanceFrame = 0;
    initialPeekFrame = 0;
    catAnimation?.cancel();
  };

  const peekCat = (): boolean => {
    if (reducedMotion.matches || !panel.hidden || document.hidden) return false;
    catAnimation?.cancel();
    catAnimation = mascot.animate([
      { transform: "none", easing: "ease-in" },
      { transform: "translateY(11px) scaleY(.9)", offset: .19, easing: "cubic-bezier(.16,1,.3,1)" },
      { transform: "translateX(3px) rotate(7deg) scaleY(1.13)", offset: .41, easing: "ease-out" },
      { transform: "translateX(3px) rotate(7deg) scaleY(1.08)", offset: .64, easing: "ease-in-out" },
      { transform: "none" },
    ], { duration: 1000 });
    return true;
  };

  const getBrowserToken = () => {
    if (browserToken) return browserToken;
    const storageKey = `partition-recovery-chat.resume.v1.${encodeURIComponent(apiOrigin)}${testMode ? ".test" : ""}`;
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
      const messages = history.messages.filter((message) =>
        (message.role === "user" || message.role === "assistant") && typeof message.text === "string",
      );
      starter.hidden = messages.length > 0;
      for (const message of messages) {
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
  chat.introMessage = { html: safeMessageHtml("Purr. Tell me what happened to your files or drive.") };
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
      body: JSON.stringify({ ...(resumeConversation ? {} : { sessionId }), requestId: turn.requestId, userMessage: turn.userMessage, createdAt: turn.createdAt, testMode }),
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
    launcher.hidden = false;
    launcher.setAttribute("aria-expanded", "false");
    launcher.focus({ preventScroll: true });
  };

  launcher.addEventListener("click", () => {
    if (!panel.hidden) {
      close();
      return;
    }
    stopLauncherMotion();
    panel.hidden = false;
    launcher.hidden = true;
    launcher.setAttribute("aria-expanded", "true");
    if (!testMode) {
      const analytics = window as Window & { dataLayer?: Array<{ event: string }> };
      (analytics.dataLayer ??= []).push({ event: "di_chat_open" });
    }
    requestAnimationFrame(() => closeButton.focus({ preventScroll: true }));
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
    starter.hidden = true;
    chat.addMessage({ role: "user", html: safeMessageHtml(content) });
    void sendRequest(turn);
  });
  starter.addEventListener("click", () => {
    const question = starter.textContent?.trim() || "My D: drive disappeared. Where do I start?";
    if (!input.value.trim()) input.value = question;
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  });
  retryButton.addEventListener("click", () => {
    if (resumeConversation && !restored && !busy) {
      void restoreHistory();
      return;
    }
    if (!failedTurn || busy) return;
    void sendRequest(failedTurn, true);
  });
  appearanceFrame = window.requestAnimationFrame(() => {
    appearanceFrame = 0;
    if (!appearanceMotionAllowed) return;
    initialPeekFrame = window.requestAnimationFrame(() => {
      initialPeekFrame = 0;
      if (appearanceMotionAllowed) void peekCat();
    });
  });
  window.addEventListener("scroll", () => {
    window.clearTimeout(scrollTimer);
    const currentScrollY = window.scrollY;
    const movingDown = currentScrollY > previousScrollY;
    previousScrollY = currentScrollY;
    if (scrollNudgePlayed || !movingDown || currentScrollY < Math.max(200, window.innerHeight * .5) ||
        performance.now() - visibleSince < scrollNudgeCooldown || !panel.hidden ||
        reducedMotion.matches || document.hidden) return;
    scrollTimer = window.setTimeout(() => {
      if (peekCat()) scrollNudgePlayed = true;
    }, 260);
  }, { passive: true });
  reducedMotion.addEventListener("change", () => { if (reducedMotion.matches) stopLauncherMotion(); });
  document.addEventListener("visibilitychange", () => { if (document.hidden) stopLauncherMotion(); });
  document.body.append(host);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => void boot(), { once: true });
} else {
  void boot();
}
