"use strict";

(() => {
  if (window.__geminiWebBridgeLoaded) {
    return;
  }
  window.__geminiWebBridgeLoaded = true;

  // Centralized selectors with fallbacks so UI tweaks are easy to update.
  const SELECTORS = {
    inputBox: [
      'rich-textarea .ql-editor[contenteditable="true"]',
      'rich-textarea div[contenteditable="true"]',
      'div.ql-editor[contenteditable="true"]',
      'div[role="textbox"][contenteditable="true"]',
      'textarea[aria-label*="prompt" i]'
    ],
    sendButton: [
      'button[aria-label="Send message"]',
      'button[aria-label*="Send" i]',
      'div[class*="send-button"] button',
      'button.send-button'
    ],
    stopButton: [
      'button[aria-label*="Stop" i]',
      'button.stop-button',
      'div[class*="stop-button"] button'
    ],
    userQueries: [
      "user-query",
      'message-content[is-user="true"]',
      ".user-query-container"
    ],
    modelResponses: [
      "model-response",
      "message-content.model-response-text",
      "message-content"
    ],
    responseBody: [
      "message-content .markdown",
      "message-content",
      ".model-response-text",
      ".markdown"
    ],
    modelSwitcher: [
      "bard-mode-switcher button",
      '[data-test-id="bard-mode-menu-button"]',
      '[data-test-id*="mode-switcher"] button',
      '[data-test-id*="model"] button',
      'input-area-v2 button[aria-haspopup="menu"]',
      'input-area-v2 button[aria-haspopup="listbox"]',
      'button[aria-haspopup="menu"][class*="mode"]',
      'button[aria-haspopup="listbox"]'
    ],
    fileInput: [
      'input[type="file"]'
    ],
    composerArea: [
      "input-area-v2",
      "rich-textarea",
      "form",
      "main"
    ],
    attachmentPreview: [
      "uploader-file-preview",
      '[data-test-id*="file-preview"]',
      ".file-preview",
      ".attachment-preview",
      'img[src^="blob:"]',
      'img[src^="data:"]'
    ],
    errorToasts: [
      "mat-snack-bar-container",
      '[role="alert"]',
      ".error-banner",
      ".network-error"
    ],
    noticeBanners: [
      "mat-snack-bar-container",
      '[role="alert"]',
      '[role="status"]',
      '[role="note"]',
      '[role="banner"]',
      "disclaimer",
      '[data-test-id*="limit" i]',
      '[data-test-id*="quota" i]',
      '[data-test-id*="fallback" i]',
      '[data-test-id*="banner" i]',
      '[data-test-id*="notice" i]',
      '[class*="fallback" i]',
      '[class*="quota" i]',
      '[class*="limit-banner" i]',
      '[class*="usage-limit" i]',
      '[class*="rate-limit" i]',
      '[class*="warning-banner" i]',
      '[class*="info-banner" i]',
      '[class*="disclaimer" i]'
    ]
  };

  const STABILITY_MS = 4500;
  const LINGERING_STOP_MS = 35000;
  const SEND_START_TIMEOUT_MS = 45000;
  const RETRY_SEND_AFTER_MS = 12000;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function isVisible(el) {
    if (!el) {
      return false;
    }
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function queryFirst(root, selectors, requireVisible = false) {
    const scope = root || document;
    for (const sel of selectors) {
      const matches = scope.querySelectorAll(sel);
      for (const el of matches) {
        if (!requireVisible || isVisible(el)) {
          return el;
        }
      }
    }
    return null;
  }

  function getUserQueries() {
    for (const sel of SELECTORS.userQueries) {
      const list = Array.from(document.querySelectorAll(sel));
      if (list.length > 0) {
        return list;
      }
    }
    return [];
  }

  function getModelResponses() {
    for (const sel of SELECTORS.modelResponses) {
      const list = Array.from(document.querySelectorAll(sel));
      if (list.length > 0) {
        return list;
      }
    }
    return [];
  }

  function normalizeModelName(name) {
    if (typeof name !== "string") {
      return "";
    }
    return name.replace(/\s+/g, " ").trim().toLowerCase();
  }

  function isAutoModel(name) {
    const clean = normalizeModelName(name);
    if (!clean) {
      return false;
    }
    return /^(auto)(\b|\s|-|\(|$)/i.test(clean) || /^gemini\s+auto(\b|\s|-|\(|$)/i.test(clean);
  }

  function detectSelectedModel() {
    for (const sel of SELECTORS.modelSwitcher) {
      const candidates = document.querySelectorAll(sel);
      for (const btn of candidates) {
        if (!isVisible(btn)) {
          continue;
        }
        const raw = (btn.innerText || btn.textContent || "").replace(/\s+/g, " ").trim();
        if (raw && raw.length <= 40 && !/^(send|stop|add|upload|tools|mic)$/i.test(raw)) {
          return raw;
        }
      }
    }
    // Fallback: inspect short visible menu/listbox buttons near the composer
    const composer = queryFirst(document, SELECTORS.composerArea, true);
    if (composer) {
      const buttons = composer.querySelectorAll('button[aria-haspopup], button[role="combobox"]');
      for (const btn of buttons) {
        if (!isVisible(btn)) {
          continue;
        }
        const raw = (btn.innerText || btn.textContent || "").replace(/\s+/g, " ").trim();
        if (
          raw &&
          raw.length <= 40 &&
          /(neon|helium|hydrogen|carbon|flash|pro|ultra|gemini|auto|thinking|high|low|fast)/i.test(raw)
        ) {
          return raw;
        }
      }
    }
    return null;
  }

  function isInsideMainChatContent(el) {
    if (!el || typeof el.closest !== "function") {
      return false;
    }
    return Boolean(
      el.closest("message-content .markdown, user-query, .user-query-container, rich-textarea, pre, code")
    );
  }

  function isHighDemandFallbackText(text) {
    if (!text) {
      return false;
    }
    const low = text.toLowerCase();
    const hasHighDemand = low.includes("high demand") || low.includes("heavy demand");
    const hasDiffModel =
      low.includes("different model") ||
      low.includes("another model") ||
      low.includes("other model") ||
      low.includes("fallback model") ||
      low.includes("switched to");
    const hasNoCount =
      low.includes("didn't count") ||
      low.includes("did not count") ||
      low.includes("does not count") ||
      low.includes("doesn't count") ||
      low.includes("not count toward") ||
      low.includes("not counted toward") ||
      low.includes("won't count toward");

    if (hasHighDemand && (hasDiffModel || hasNoCount || low.includes("usage limit") || low.includes("your limit") || low.includes("your quota"))) {
      return true;
    }
    if (
      low.includes("answered by a different model") ||
      low.includes("different model was used") ||
      low.includes("another model was used") ||
      low.includes("generated by a different model") ||
      low.includes("used a different model")
    ) {
      return true;
    }
    if (hasDiffModel && hasNoCount) {
      return true;
    }
    return false;
  }

  function isQuotaOrAutoSwitchText(text) {
    if (!text) {
      return false;
    }
    const low = text.toLowerCase();
    const phrases = [
      "reached your limit",
      "reached your usage limit",
      "you've reached the limit",
      "you have reached the limit",
      "hit your limit",
      "usage limit reached",
      "limit until",
      "limit resets",
      "limit will reset",
      "switched to auto",
      "switched to the auto",
      "using auto model",
      "fallback to auto",
      "fallen back to auto",
      "out of quota",
      "quota exhausted",
      "quota exceeded"
    ];
    for (const phrase of phrases) {
      if (low.includes(phrase)) {
        return true;
      }
    }
    return false;
  }

  function collectResponseMetadataNotices(latestResponseEl) {
    const snippets = [];
    if (!latestResponseEl) {
      return snippets;
    }

    // Collect text from visible non-markdown sub-elements inside the latest response (footers, disclaimers, captions)
    const nodes = latestResponseEl.querySelectorAll(
      '[role="note"], [role="status"], [role="alert"], footer, [class*="footer" i], [class*="disclaimer" i], [class*="notice" i], [class*="banner" i], [class*="caption" i], [class*="meta" i], [class*="fallback" i], [class*="demand" i], [class*="quota" i], [class*="limit" i], span, p, div'
    );
    for (const node of nodes) {
      if (!isVisible(node) || isInsideMainChatContent(node)) {
        continue;
      }
      // Prefer leaf-ish UI elements so we don't concatenate the entire response wrapper
      const raw = (node.innerText || "").replace(/\s+/g, " ").trim();
      if (raw && raw.length >= 16 && raw.length <= 360) {
        snippets.push(raw);
      }
    }

    // Also inspect immediate following sibling (in case disclaimer strip sits right after <model-response>)
    const sibling = latestResponseEl.nextElementSibling;
    if (sibling && isVisible(sibling) && sibling.tagName.toLowerCase() !== "user-query" && sibling.tagName.toLowerCase() !== "model-response") {
      const sibText = (sibling.innerText || "").replace(/\s+/g, " ").trim();
      if (sibText && sibText.length >= 16 && sibText.length <= 360) {
        snippets.push(sibText);
      }
    }

    // Last-resort tail check for Google's exact high-demand disclaimer sentence if rendered inside markdown footer
    const fullText = (latestResponseEl.innerText || "").replace(/\s+/g, " ").trim();
    if (fullText.length > 0) {
      snippets.push({ tailOnly: true, text: fullText.slice(-340) });
    }

    return snippets;
  }

  function collectPageNoticeTexts() {
    const snippets = [];
    const seen = new Set();
    const pushIfValid = (raw) => {
      const clean = (raw || "").replace(/\s+/g, " ").trim();
      if (clean && clean.length >= 12 && clean.length <= 380 && !seen.has(clean)) {
        seen.add(clean);
        snippets.push(clean);
      }
    };

    for (const sel of SELECTORS.noticeBanners) {
      let els = [];
      try {
        els = document.querySelectorAll(sel);
      } catch (_) {
        continue;
      }
      for (const el of els) {
        if (!isVisible(el) || isInsideMainChatContent(el)) {
          continue;
        }
        // Skip notices nested inside older model-response turns so past turns don't poison new prompts
        if (el.closest("model-response")) {
          continue;
        }
        pushIfValid(el.innerText);
      }
    }

    // Also scan compact non-input status text directly inside composer area (e.g., "Limit until 10:30 PM")
    const composer = queryFirst(document, SELECTORS.composerArea, true);
    if (composer) {
      const subNodes = composer.querySelectorAll("div, span, p");
      for (const el of subNodes) {
        if (!isVisible(el) || isInsideMainChatContent(el) || el.closest("button")) {
          continue;
        }
        if (el.children.length > 3) {
          continue;
        }
        pushIfValid(el.innerText);
      }
    }

    return snippets;
  }

  function checkModelFallback(latestResponseEl, expectedModel) {
    const currentModel = detectSelectedModel();

    if (currentModel && isAutoModel(currentModel)) {
      const expectedPart = expectedModel ? ` (expected '${expectedModel}')` : "";
      return {
        code: "MODEL_SWITCHED_TO_AUTO",
        expectedModel: expectedModel || null,
        actualModel: currentModel,
        detectedNotice: `Model selector is on '${currentModel}'`,
        message: `Gemini Web switched the model to '${currentModel}'${expectedPart} — usually because the quota limit was reached. Stopping immediately.`
      };
    }

    if (
      expectedModel &&
      currentModel &&
      !isAutoModel(expectedModel) &&
      normalizeModelName(currentModel) !== normalizeModelName(expectedModel)
    ) {
      return {
        code: "MODEL_CHANGED",
        expectedModel,
        actualModel: currentModel,
        detectedNotice: `Model changed from '${expectedModel}' to '${currentModel}'`,
        message: `Gemini Web model changed from '${expectedModel}' to '${currentModel}'. Stopping immediately so you can verify your tab.`
      };
    }

    // Inspect active response metadata/footer (for high-demand fallback notes right under the reply)
    if (latestResponseEl) {
      const respNotices = collectResponseMetadataNotices(latestResponseEl);
      for (const item of respNotices) {
        const txt = typeof item === "string" ? item : item.text;
        const tailOnly = typeof item === "object" && item.tailOnly;
        if (isHighDemandFallbackText(txt)) {
          return {
            code: "MODEL_HIGH_DEMAND_FALLBACK",
            expectedModel: expectedModel || null,
            actualModel: currentModel || null,
            detectedNotice: txt.slice(0, 220),
            message: `Gemini Web fell back to a different model due to high demand: "${txt.slice(0, 220)}". Stopping immediately.`
          };
        }
        if (!tailOnly && isQuotaOrAutoSwitchText(txt)) {
          return {
            code: "QUOTA_LIMIT_REACHED",
            expectedModel: expectedModel || null,
            actualModel: currentModel || null,
            detectedNotice: txt.slice(0, 220),
            message: `Gemini Web showed a quota/limit notice: "${txt.slice(0, 220)}". Stopping immediately.`
          };
        }
      }
    }

    // Inspect page-wide banners/toasts/composer footers outside chat body
    const pageNotices = collectPageNoticeTexts();
    for (const txt of pageNotices) {
      if (isHighDemandFallbackText(txt)) {
        return {
          code: "MODEL_HIGH_DEMAND_FALLBACK",
          expectedModel: expectedModel || null,
          actualModel: currentModel || null,
          detectedNotice: txt.slice(0, 220),
          message: `Gemini Web fell back to a different model due to high demand: "${txt.slice(0, 220)}". Stopping immediately.`
        };
      }
      if (isQuotaOrAutoSwitchText(txt)) {
        return {
          code: "QUOTA_LIMIT_REACHED",
          expectedModel: expectedModel || null,
          actualModel: currentModel || null,
          detectedNotice: txt.slice(0, 220),
          message: `Gemini Web showed a quota/limit notice: "${txt.slice(0, 220)}". Stopping immediately.`
        };
      }
    }

    return null;
  }

  function checkSafetyBlockers() {
    const href = window.location.href;
    if (href.includes("accounts.google.com") || href.includes("/signin")) {
      return {
        code: "AUTH_REQUIRED",
        message: "Google sign-in is required in the Gemini tab. Please sign in manually first."
      };
    }

    const captchaFrame = document.querySelector(
      'iframe[src*="recaptcha"], iframe[src*="captcha"], iframe[title*="challenge" i]'
    );
    if (captchaFrame && isVisible(captchaFrame)) {
      return {
        code: "CAPTCHA_DETECTED",
        message: "CAPTCHA detected on Gemini Web. Stopping immediately — please solve it in Firefox."
      };
    }

    const bodyText = (document.body ? document.body.innerText : "").slice(0, 4000).toLowerCase();
    const ratePhrases = [
      "unusual traffic from your computer network",
      "verify you are human",
      "too many requests"
    ];
    for (const phrase of ratePhrases) {
      if (bodyText.includes(phrase)) {
        const code = phrase.includes("human") || phrase.includes("traffic")
          ? "CAPTCHA_DETECTED"
          : "RATE_LIMITED";
        return {
          code,
          message: `Gemini Web showed a block/error notice ("${phrase}"). Stopping for safety.`
        };
      }
    }

    return null;
  }

  function checkNetworkOrStreamError(latestResponseEl) {
    if (navigator.onLine === false) {
      return {
        code: "NETWORK_ERROR",
        message: "Firefox reports the internet connection dropped (offline)."
      };
    }

    const networkPhrases = [
      "network error",
      "failed to connect",
      "you appear to be offline",
      "you're offline",
      "connection lost",
      "something went wrong",
      "there was an error",
      "error generating",
      "couldn't generate",
      "unable to reach",
      "request timed out"
    ];

    for (const sel of SELECTORS.errorToasts) {
      const toasts = document.querySelectorAll(sel);
      for (const toast of toasts) {
        if (!isVisible(toast)) {
          continue;
        }
        const txt = (toast.innerText || "").trim().toLowerCase();
        for (const phrase of networkPhrases) {
          if (txt.includes(phrase)) {
            return {
              code: "NETWORK_ERROR",
              message: `Gemini Web showed a connection/error banner: "${(toast.innerText || "").trim().slice(0, 140)}"`
            };
          }
        }
      }
    }

    if (latestResponseEl) {
      const respText = (latestResponseEl.innerText || "").trim().toLowerCase();
      for (const phrase of networkPhrases) {
        if (respText.includes(phrase) && respText.length < 280) {
          return {
            code: "STREAM_INTERRUPTED",
            message: `Gemini Web response errored or got cut off: "${(latestResponseEl.innerText || "").trim().slice(0, 140)}"`
          };
        }
      }
      const retryBtn = latestResponseEl.querySelector(
        'button[aria-label*="Retry" i], button[aria-label*="Try again" i]'
      );
      if (retryBtn && isVisible(retryBtn)) {
        return {
          code: "STREAM_INTERRUPTED",
          message: "Gemini Web showed a Retry button on this turn (stream interrupted)."
        };
      }
    }

    return null;
  }

  function getCodeBlockLanguage(preEl) {
    const codeEl = preEl.querySelector("code");
    if (codeEl && codeEl.className) {
      const m = codeEl.className.match(/language-([a-zA-Z0-9_+-]+)/);
      if (m) {
        return m[1];
      }
    }
    const wrapper = preEl.closest("code-block, .code-block, [class*='code-block']");
    if (wrapper) {
      const header = wrapper.querySelector(".code-block-decoration, [class*='header']");
      if (header) {
        const label = (header.textContent || "")
          .replace(/copy\s*code/gi, "")
          .replace(/use code with caution\.?/gi, "")
          .trim()
          .split(/\s+/)[0];
        if (label && label.length <= 24) {
          return label.toLowerCase();
        }
      }
    }
    return "";
  }

  function nodeToMarkdown(node, listDepth = 0) {
    if (!node) {
      return "";
    }
    if (node.nodeType === Node.TEXT_NODE) {
      return node.nodeValue || "";
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return "";
    }

    const el = node;
    const tag = el.tagName.toLowerCase();

    if (
      tag === "button" ||
      tag === "svg" ||
      tag === "style" ||
      tag === "script" ||
      el.classList.contains("code-block-decoration") ||
      el.getAttribute("aria-hidden") === "true"
    ) {
      return "";
    }

    if (tag === "br") {
      return "\n";
    }

    if (tag === "hr") {
      return "\n---\n\n";
    }

    if (tag === "pre") {
      const lang = getCodeBlockLanguage(el);
      const codeEl = el.querySelector("code");
      const raw = (codeEl ? codeEl.textContent : el.textContent) || "";
      const cleaned = raw.replace(/\r\n/g, "\n").replace(/\n+$/, "");
      return `\n\`\`\`${lang}\n${cleaned}\n\`\`\`\n\n`;
    }

    if (tag === "code") {
      const inline = (el.textContent || "").replace(/\s+/g, " ");
      return `\`${inline}\``;
    }

    const childrenMd = () => {
      let out = "";
      for (const child of el.childNodes) {
        out += nodeToMarkdown(child, listDepth);
      }
      return out;
    };

    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag[1]);
      return `\n${"#".repeat(level)} ${childrenMd().trim()}\n\n`;
    }

    if (tag === "p") {
      const text = childrenMd().trim();
      return text ? `${text}\n\n` : "";
    }

    if (tag === "strong" || tag === "b") {
      const text = childrenMd().trim();
      return text ? `**${text}**` : "";
    }

    if (tag === "em" || tag === "i") {
      const text = childrenMd().trim();
      return text ? `*${text}*` : "";
    }

    if (tag === "a") {
      const text = childrenMd().trim();
      const href = el.getAttribute("href") || "";
      return href ? `[${text || href}](${href})` : text;
    }

    if (tag === "blockquote") {
      const lines = childrenMd()
        .trim()
        .split("\n")
        .map((line) => `> ${line}`);
      return `\n${lines.join("\n")}\n\n`;
    }

    if (tag === "ul" || tag === "ol") {
      let idx = 1;
      let out = "\n";
      for (const child of el.children) {
        if (child.tagName.toLowerCase() === "li") {
          const indent = "  ".repeat(listDepth);
          const prefix = tag === "ol" ? `${idx}. ` : "- ";
          let liText = "";
          for (const sub of child.childNodes) {
            liText += nodeToMarkdown(sub, listDepth + 1);
          }
          liText = liText.trim().replace(/\n{2,}/g, "\n" + indent + "  ");
          out += `${indent}${prefix}${liText}\n`;
          idx += 1;
        }
      }
      return `${out}\n`;
    }

    if (tag === "table") {
      const rows = Array.from(el.querySelectorAll("tr"));
      if (rows.length === 0) {
        return "";
      }
      let out = "\n";
      rows.forEach((tr, rowIdx) => {
        const cells = Array.from(tr.children).map((td) =>
          (td.textContent || "").replace(/\s+/g, " ").trim()
        );
        out += `| ${cells.join(" | ")} |\n`;
        if (rowIdx === 0) {
          out += `| ${cells.map(() => "---").join(" | ")} |\n`;
        }
      });
      return `${out}\n`;
    }

    return childrenMd();
  }

  function extractLatestResponseMarkdown() {
    const responses = getModelResponses();
    if (responses.length === 0) {
      return "";
    }
    const last = responses[responses.length - 1];
    const body = queryFirst(last, SELECTORS.responseBody) || last;
    return nodeToMarkdown(body)
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function decodeBase64ToUint8Array(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }

  function countComposerPreviews() {
    const area = queryFirst(document, SELECTORS.composerArea) || document;
    let count = 0;
    for (const sel of SELECTORS.attachmentPreview) {
      count += area.querySelectorAll(sel).length;
    }
    return count;
  }

  async function attachFiles(attachments, inputEl) {
    if (!attachments || attachments.length === 0) {
      return "";
    }

    const dt = new DataTransfer();
    for (const att of attachments) {
      const bytes = decodeBase64ToUint8Array(att.dataBase64);
      const file = new File([bytes], att.name, {
        type: att.mimeType || "application/octet-stream"
      });
      dt.items.add(file);
    }

    const beforePreviews = countComposerPreviews();
    let methodUsed = "";

    const fileInput = queryFirst(document, SELECTORS.fileInput, false);
    if (fileInput) {
      try {
        fileInput.files = dt.files;
        fileInput.dispatchEvent(new Event("input", { bubbles: true }));
        fileInput.dispatchEvent(new Event("change", { bubbles: true }));
        methodUsed = "file-input";
      } catch (_) {
        // Fall through to drag-drop
      }
    }

    for (let i = 0; i < 12; i += 1) {
      if (countComposerPreviews() > beforePreviews) {
        await sleep(800);
        return `Attached ${attachments.length} file(s) via ${methodUsed}`;
      }
      await sleep(350);
    }

    const dropTarget = queryFirst(document, SELECTORS.composerArea) || inputEl;
    if (dropTarget) {
      for (const evtName of ["dragenter", "dragover", "drop"]) {
        const evt = new DragEvent(evtName, {
          bubbles: true,
          cancelable: true,
          dataTransfer: dt
        });
        dropTarget.dispatchEvent(evt);
      }
      methodUsed = "drag-drop";
    }

    // Generous wait for slow mobile data image upload thumbnails
    for (let i = 0; i < 30; i += 1) {
      if (countComposerPreviews() > beforePreviews) {
        await sleep(900);
        return `Attached ${attachments.length} file(s) via ${methodUsed}`;
      }
      await sleep(500);
    }

    return `Warning: tried attaching ${attachments.length} file(s) via ${methodUsed || "none"}, but upload preview was not detected within 15s.`;
  }

  async function insertPromptText(inputEl, text) {
    inputEl.focus();

    if (inputEl.tagName.toLowerCase() === "textarea") {
      inputEl.value = text;
      inputEl.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }

    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(inputEl);
    selection.removeAllRanges();
    selection.addRange(range);

    let inserted = false;
    try {
      inserted = document.execCommand("insertText", false, text);
    } catch (_) {
      inserted = false;
    }

    if (!inserted || !inputEl.innerText.trim()) {
      while (inputEl.firstChild) {
        inputEl.removeChild(inputEl.firstChild);
      }
      for (const line of text.split("\n")) {
        const p = document.createElement("p");
        if (line.length > 0) {
          p.textContent = line;
        } else {
          p.appendChild(document.createElement("br"));
        }
        inputEl.appendChild(p);
      }
      inputEl.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          cancelable: true,
          inputType: "insertText",
          data: text
        })
      );
    }

    await sleep(300);
  }

  function isButtonEnabled(btn) {
    if (!btn || !isVisible(btn)) {
      return false;
    }
    if (btn.disabled) {
      return false;
    }
    const ariaDisabled = btn.getAttribute("aria-disabled");
    return ariaDisabled !== "true";
  }

  function makeFallbackError(fb) {
    return {
      ok: false,
      model: fb.actualModel || null,
      expectedModel: fb.expectedModel || null,
      actualModel: fb.actualModel || null,
      detectedNotice: fb.detectedNotice || null,
      errorCode: fb.code,
      error: fb.message
    };
  }

  async function runPrompt(job) {
    const modelName = detectSelectedModel();
    const expectedModel = (job && typeof job.expectedModel === "string" && job.expectedModel.trim())
      ? job.expectedModel.trim()
      : modelName;

    if (navigator.onLine === false) {
      return {
        ok: false,
        model: modelName,
        errorCode: "NETWORK_ERROR",
        error: "Firefox is offline. Check your mobile data connection and try again."
      };
    }

    const blocker = checkSafetyBlockers();
    if (blocker) {
      return { ok: false, model: modelName, errorCode: blocker.code, error: blocker.message };
    }

    const preFallback = checkModelFallback(null, expectedModel);
    if (preFallback) {
      return makeFallbackError(preFallback);
    }

    const inputEl = queryFirst(document, SELECTORS.inputBox, true);
    if (!inputEl) {
      return {
        ok: false,
        model: modelName,
        errorCode: "SELECTOR_NOT_FOUND",
        error: "Could not find Gemini prompt input box on this page."
      };
    }

    if (queryFirst(document, SELECTORS.stopButton, true)) {
      return {
        ok: false,
        model: modelName,
        errorCode: "TAB_BUSY",
        error: "The selected Gemini tab is still generating a previous response."
      };
    }

    const prevUserCount = getUserQueries().length;
    const prevCount = getModelResponses().length;
    const prevLastMd = extractLatestResponseMarkdown();

    const attachmentStatus = await attachFiles(job.attachments || [], inputEl);

    if (job.prompt) {
      await insertPromptText(inputEl, job.prompt);
    }

    let sendBtn = null;
    for (let i = 0; i < 32; i += 1) {
      const candidate = queryFirst(document, SELECTORS.sendButton, true);
      if (isButtonEnabled(candidate)) {
        sendBtn = candidate;
        break;
      }
      await sleep(250);
    }

    if (!sendBtn) {
      return {
        ok: false,
        model: modelName,
        errorCode: "SEND_BUTTON_DISABLED",
        error: "Send button did not become active after inserting prompt."
      };
    }

    sendBtn.click();

    const timeoutMs = Math.max(45000, Number(job.timeoutSec || 480) * 1000);
    const startMs = Date.now();
    let started = false;
    let retriedSend = false;
    let lastText = prevLastMd;
    let lastChangedAt = Date.now();

    while (Date.now() - startMs < timeoutMs) {
      await sleep(450);

      const midBlocker = checkSafetyBlockers();
      if (midBlocker) {
        return {
          ok: false,
          model: modelName,
          errorCode: midBlocker.code,
          error: midBlocker.message
        };
      }

      const responses = getModelResponses();
      const latestRespEl = responses.length > 0 ? responses[responses.length - 1] : null;
      const isNewResponse = started && responses.length > prevCount;

      const midFallback = checkModelFallback(isNewResponse ? latestRespEl : null, expectedModel);
      if (midFallback) {
        return makeFallbackError(midFallback);
      }

      const netErr = checkNetworkOrStreamError(isNewResponse ? latestRespEl : null);
      if (netErr) {
        const partial = isNewResponse ? extractLatestResponseMarkdown() : "";
        return {
          ok: false,
          model: modelName,
          errorCode: netErr.code,
          error: netErr.message,
          partialMarkdown: partial || undefined
        };
      }

      const stopVisible = Boolean(queryFirst(document, SELECTORS.stopButton, true));
      const userCount = getUserQueries().length;
      const currentMd = extractLatestResponseMarkdown();

      if (!started) {
        if (
          stopVisible ||
          responses.length > prevCount ||
          userCount > prevUserCount ||
          (currentMd && currentMd !== prevLastMd)
        ) {
          started = true;
          lastText = currentMd;
          lastChangedAt = Date.now();
          continue;
        }

        const elapsedStart = Date.now() - startMs;
        // On slow/laggy UI, if input still holds text and Send is still enabled after 12s, retry click once
        if (!retriedSend && elapsedStart >= RETRY_SEND_AFTER_MS) {
          const curInput = queryFirst(document, SELECTORS.inputBox, true);
          const curSend = queryFirst(document, SELECTORS.sendButton, true);
          const stillHasDraft = curInput && (curInput.innerText || curInput.value || "").trim().length > 0;
          if (stillHasDraft && isButtonEnabled(curSend)) {
            retriedSend = true;
            curSend.click();
          }
        }

        if (elapsedStart >= SEND_START_TIMEOUT_MS) {
          return {
            ok: false,
            model: modelName,
            errorCode: "SEND_NOT_SUBMITTED",
            error: "Prompt did not submit or Gemini did not start responding within 45s (slow/dropped connection)."
          };
        }
        continue;
      }

      if (currentMd !== lastText) {
        lastText = currentMd;
        lastChangedAt = Date.now();
      }

      const stableMs = Date.now() - lastChangedAt;
      if (!stopVisible && stableMs >= STABILITY_MS) {
        // Final check right before accepting the response (catches late-rendered fallback footers)
        const finalFallback = checkModelFallback(responses.length > prevCount ? latestRespEl : null, expectedModel);
        if (finalFallback) {
          return makeFallbackError(finalFallback);
        }

        if (lastText.trim().length > 0 && (responses.length > prevCount || lastText !== prevLastMd)) {
          return {
            ok: true,
            model: detectSelectedModel() || modelName,
            markdown: lastText,
            attachmentStatus
          };
        }
        if (responses.length > prevCount && stableMs >= STABILITY_MS + 3000) {
          return {
            ok: false,
            model: modelName,
            errorCode: "STREAM_INTERRUPTED",
            error: "Gemini started a reply block but stopped without producing text (connection likely dropped)."
          };
        }
      }

      if (stopVisible && stableMs >= LINGERING_STOP_MS && lastText.trim().length > 0) {
        const finalFallback = checkModelFallback(responses.length > prevCount ? latestRespEl : null, expectedModel);
        if (finalFallback) {
          return makeFallbackError(finalFallback);
        }
        return {
          ok: true,
          model: detectSelectedModel() || modelName,
          markdown: lastText,
          attachmentStatus
        };
      }
    }

    const partialAtTimeout = started ? extractLatestResponseMarkdown() : "";
    return {
      ok: false,
      model: modelName,
      errorCode: "RESPONSE_TIMEOUT",
      error: "Timed out waiting for Gemini Web response to finish streaming.",
      partialMarkdown: partialAtTimeout && partialAtTimeout !== prevLastMd ? partialAtTimeout : undefined
    };
  }

  function checkTabReadiness(expectedModel) {
    const modelName = detectSelectedModel();
    if (navigator.onLine === false) {
      return { ok: false, model: modelName, message: "Firefox is offline (no internet connection)." };
    }
    const blocker = checkSafetyBlockers();
    if (blocker) {
      return { ok: false, model: modelName, message: blocker.message };
    }
    const fallback = checkModelFallback(null, expectedModel || null);
    if (fallback) {
      return {
        ok: false,
        model: modelName,
        errorCode: fallback.code,
        message: fallback.message
      };
    }
    const inputEl = queryFirst(document, SELECTORS.inputBox, true);
    const sendBtn = queryFirst(document, SELECTORS.sendButton, true);
    const stopBtn = queryFirst(document, SELECTORS.stopButton, true);
    const responses = getModelResponses();

    if (!inputEl) {
      return {
        ok: false,
        model: modelName,
        message: "Input box not found. Make sure a Gemini chat is open and logged in."
      };
    }

    const modelText = modelName ? `Model: ${modelName} | ` : "";
    return {
      ok: true,
      model: modelName,
      message: `Ready! ${modelText}Input box found, ${responses.length} reply block(s) visible${stopBtn ? " (currently generating)" : sendBtn ? ", Send button found" : ""}.`
    };
  }

  browser.runtime.onMessage.addListener((msg) => {
    if (!msg || typeof msg.type !== "string") {
      return Promise.resolve(null);
    }
    if (msg.type === "PING") {
      return Promise.resolve({ ok: true, model: detectSelectedModel() });
    }
    if (msg.type === "GET_MODEL") {
      return Promise.resolve({ ok: true, model: detectSelectedModel() });
    }
    if (msg.type === "CHECK_TAB") {
      return Promise.resolve(checkTabReadiness(msg.expectedModel || null));
    }
    if (msg.type === "RUN_PROMPT") {
      return runPrompt(msg.job);
    }
    return Promise.resolve(null);
  });
})();
