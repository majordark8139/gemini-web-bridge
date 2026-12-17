"use strict";

const BRIDGE_BASE = "http://127.0.0.1:8766";
const GEMINI_URL_PREFIX = "https://gemini.google.com/";
const ANTIGRAVITY_URL_PREFIX = "https://antigravity.google.com/";

const state = {
  bridgeEnabled: false,
  selectedTabId: null,
  selectedTabTitle: null,
  selectedModel: null,
  ramProtected: false,
  bridgeConnected: false,
  agyRunning: false,
  antigravityTabOpen: false,
  geminiTabs: [],
  busy: false,
  lastError: null
};

let pollLoopStarted = false;

function isGeminiUrl(url) {
  return typeof url === "string" && url.startsWith(GEMINI_URL_PREFIX);
}

function isAntigravityUrl(url) {
  return typeof url === "string" && url.startsWith(ANTIGRAVITY_URL_PREFIX);
}

async function savePrefs() {
  await browser.storage.local.set({
    bridgeEnabled: state.bridgeEnabled,
    selectedTabId: state.selectedTabId
  });
}

async function updateBadge() {
  let text = "OFF";
  let color = "#64748b";
  let title = "Gemini Web Bridge: Paused (OFF)";

  if (state.lastError) {
    text = "!";
    color = "#dc2626";
    title = `Gemini Web Bridge: Attention needed - ${state.lastError}`;
  } else if (!state.bridgeEnabled) {
    text = "OFF";
    color = "#64748b";
    title = "Gemini Web Bridge: Turned OFF";
  } else if (!state.bridgeConnected) {
    text = "SRV";
    color = "#d97706";
    title = "Gemini Web Bridge: Local Python server not running (start_bridge.bat)";
  } else if (!state.selectedTabId) {
    text = "?";
    color = "#d97706";
    title = "Gemini Web Bridge: Click to pick a Gemini tab";
  } else if (state.busy) {
    text = "...";
    color = "#2563eb";
    title = `Gemini Web Bridge: Running prompt on "${state.selectedTabTitle || "Gemini"}"`;
  } else {
    text = "ON";
    color = "#16a34a";
    const modelPart = state.selectedModel ? ` [${state.selectedModel}]` : "";
    title = `Gemini Web Bridge: Ready (${state.selectedTabTitle || "Gemini tab"}${modelPart})`;
  }

  try {
    await browser.browserAction.setBadgeText({ text });
    await browser.browserAction.setBadgeBackgroundColor({ color });
    await browser.browserAction.setTitle({ title });
  } catch (_) {
    // Ignore badge update issues during shutdown
  }
}

async function applyRamProtection(tabId, protect) {
  if (typeof tabId !== "number") {
    return false;
  }
  try {
    const updated = await browser.tabs.update(tabId, {
      autoDiscardable: !protect
    });
    return updated && updated.autoDiscardable === false;
  } catch (_) {
    return false;
  }
}

async function refreshTabSnapshot() {
  const allTabs = await browser.tabs.query({});
  const geminiTabs = [];
  let antigravityOpen = false;
  let selectedFound = null;

  for (const tab of allTabs) {
    if (isAntigravityUrl(tab.url)) {
      antigravityOpen = true;
    }
    if (isGeminiUrl(tab.url)) {
      const item = {
        id: tab.id,
        title: tab.title || "Google Gemini",
        url: tab.url,
        active: Boolean(tab.active),
        autoDiscardable: tab.autoDiscardable !== false
      };
      geminiTabs.push(item);
      if (tab.id === state.selectedTabId) {
        selectedFound = item;
      }
    }
  }

  state.antigravityTabOpen = antigravityOpen;
  state.geminiTabs = geminiTabs;

  if (state.selectedTabId !== null && !selectedFound) {
    state.selectedTabId = null;
    state.selectedTabTitle = null;
    state.selectedModel = null;
    state.ramProtected = false;
    await savePrefs();
  } else if (selectedFound) {
    state.selectedTabTitle = selectedFound.title;
    if (state.bridgeEnabled && selectedFound.autoDiscardable) {
      state.ramProtected = await applyRamProtection(selectedFound.id, true);
    } else {
      state.ramProtected = !selectedFound.autoDiscardable;
    }
    try {
      const ping = await browser.tabs.sendMessage(selectedFound.id, { type: "GET_MODEL" });
      if (ping && typeof ping.model === "string" && ping.model) {
        state.selectedModel = ping.model;
      }
    } catch (_) {
      // Content script may not be active yet until injected
    }
  } else {
    state.selectedTabTitle = null;
    state.selectedModel = null;
    state.ramProtected = false;
  }
}

function buildStatePayload() {
  return {
    bridgeEnabled: state.bridgeEnabled,
    selectedTabId: state.selectedTabId,
    selectedTabTitle: state.selectedTabTitle,
    selectedModel: state.selectedModel,
    ramProtected: state.ramProtected,
    antigravityTabOpen: state.antigravityTabOpen,
    geminiTabsCount: state.geminiTabs.length,
    lastError: state.lastError
  };
}

async function fetchJsonWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, Object.assign({}, options, { signal: controller.signal }));
    const data = await resp.json().catch(() => ({}));
    return { status: resp.status, data };
  } finally {
    clearTimeout(timer);
  }
}

async function pushStateNow() {
  await refreshTabSnapshot();
  await updateBadge();
  try {
    const { status, data } = await fetchJsonWithTimeout(
      `${BRIDGE_BASE}/state`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildStatePayload())
      },
      3000
    );
    if (status === 200) {
      state.bridgeConnected = true;
      state.agyRunning = Boolean(data.agyRunning);
    }
  } catch (_) {
    state.bridgeConnected = false;
    state.agyRunning = false;
  }
  await updateBadge();
}

async function ensureContentScript(tabId) {
  try {
    const pong = await browser.tabs.sendMessage(tabId, { type: "PING" });
    if (pong && pong.ok) {
      return;
    }
  } catch (_) {
    // Content script not loaded yet (e.g. tab was open prior to install)
  }
  await browser.tabs.executeScript(tabId, { file: "content.js" });
}

async function sendJobResult(result) {
  try {
    await fetchJsonWithTimeout(
      `${BRIDGE_BASE}/result`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(result)
      },
      10000
    );
  } catch (_) {
    // Bridge server may have restarted
  }
}

async function handleJob(job) {
  state.busy = true;
  await updateBadge();

  let result = {
    jobId: job.id,
    ok: false,
    errorCode: "EXTENSION_ERROR",
    error: "Failed to run job in Gemini tab."
  };

  try {
    await refreshTabSnapshot();
    if (!state.bridgeEnabled) {
      result.errorCode = "BRIDGE_PAUSED";
      result.error = "Bridge was turned OFF.";
    } else if (!state.selectedTabId) {
      result.errorCode = "NO_TAB_SELECTED";
      result.error = "Selected Gemini tab is no longer available.";
    } else {
      await ensureContentScript(state.selectedTabId);
      const tabReply = await browser.tabs.sendMessage(state.selectedTabId, {
        type: "RUN_PROMPT",
        job
      });
      if (tabReply && typeof tabReply === "object") {
        result = Object.assign({ jobId: job.id }, tabReply);
      }
    }
  } catch (err) {
    result.errorCode = "CONTENT_SCRIPT_ERROR";
    result.error = err && err.message ? err.message : String(err);
  } finally {
    state.busy = false;
  }

  if (
    !result.ok &&
    (result.errorCode === "CAPTCHA_DETECTED" ||
      result.errorCode === "AUTH_REQUIRED" ||
      result.errorCode === "RATE_LIMITED")
  ) {
    state.bridgeEnabled = false;
    state.lastError = result.error || result.errorCode;
    await savePrefs();
    await pushStateNow();
  } else if (result.ok) {
    state.lastError = null;
  }

  if (result && typeof result.model === "string" && result.model) {
    state.selectedModel = result.model;
  }

  await sendJobResult(result);
  await updateBadge();
}

async function pollLoop() {
  if (pollLoopStarted) {
    return;
  }
  pollLoopStarted = true;

  while (true) {
    try {
      await refreshTabSnapshot();
      await updateBadge();

      const { status, data } = await fetchJsonWithTimeout(
        `${BRIDGE_BASE}/poll`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildStatePayload())
        },
        28000
      );

      if (status === 200) {
        state.bridgeConnected = true;
        state.agyRunning = Boolean(data.agyRunning);
        await updateBadge();

        if (data.job) {
          await handleJob(data.job);
        }
      } else {
        state.bridgeConnected = false;
        state.agyRunning = false;
        await updateBadge();
        await new Promise((r) => setTimeout(r, 2500));
      }
    } catch (_) {
      state.bridgeConnected = false;
      state.agyRunning = false;
      await updateBadge();
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

async function selectGeminiTab(tabId) {
  const prevTabId = state.selectedTabId;
  if (prevTabId !== null && prevTabId !== tabId) {
    await applyRamProtection(prevTabId, false);
  }

  state.selectedTabId = tabId;
  if (tabId !== null) {
    state.ramProtected = await applyRamProtection(tabId, state.bridgeEnabled);
  } else {
    state.ramProtected = false;
  }

  await savePrefs();
  await pushStateNow();
}

browser.tabs.onRemoved.addListener(async (tabId) => {
  if (tabId === state.selectedTabId) {
    state.selectedTabId = null;
    state.selectedTabTitle = null;
    state.ramProtected = false;
    await savePrefs();
  }
  await pushStateNow();
});

browser.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (tabId === state.selectedTabId && (changeInfo.url || changeInfo.title)) {
    await pushStateNow();
  } else if (changeInfo.url && (isGeminiUrl(changeInfo.url) || isAntigravityUrl(changeInfo.url))) {
    await pushStateNow();
  }
});

browser.runtime.onMessage.addListener(async (msg) => {
  if (!msg || typeof msg.type !== "string") {
    return null;
  }

  if (msg.type === "GET_POPUP_STATE") {
    await pushStateNow();
    return Object.assign({}, state);
  }

  if (msg.type === "SET_ENABLED") {
    const enabled = Boolean(msg.enabled);
    state.bridgeEnabled = enabled;
    if (enabled) {
      state.lastError = null;
    }
    if (state.selectedTabId !== null) {
      state.ramProtected = await applyRamProtection(state.selectedTabId, enabled);
    }
    await savePrefs();
    await pushStateNow();
    return Object.assign({}, state);
  }

  if (msg.type === "SELECT_TAB") {
    const tabId = typeof msg.tabId === "number" ? msg.tabId : null;
    if (msg.enableBridge === true) {
      state.bridgeEnabled = true;
      state.lastError = null;
    }
    await selectGeminiTab(tabId);
    return Object.assign({}, state);
  }

  if (msg.type === "FOCUS_TAB") {
    if (typeof msg.tabId === "number") {
      const tab = await browser.tabs.update(msg.tabId, { active: true });
      if (tab && typeof tab.windowId === "number") {
        await browser.windows.update(tab.windowId, { focused: true });
      }
    }
    return { ok: true };
  }

  if (msg.type === "TEST_TAB") {
    const targetId = typeof msg.tabId === "number" ? msg.tabId : state.selectedTabId;
    if (!targetId) {
      return { ok: false, message: "Pick a Gemini tab first." };
    }
    try {
      await ensureContentScript(targetId);
      const check = await browser.tabs.sendMessage(targetId, { type: "CHECK_TAB" });
      if (check && typeof check.model === "string" && check.model && targetId === state.selectedTabId) {
        state.selectedModel = check.model;
        await pushStateNow();
      }
      return check;
    } catch (err) {
      return {
        ok: false,
        message: `Could not reach page script: ${err && err.message ? err.message : String(err)}`
      };
    }
  }

  if (msg.type === "CLEAR_ERROR") {
    state.lastError = null;
    await pushStateNow();
    return Object.assign({}, state);
  }

  return null;
});

async function init() {
  const saved = await browser.storage.local.get(["bridgeEnabled", "selectedTabId"]);
  state.bridgeEnabled = Boolean(saved.bridgeEnabled);
  state.selectedTabId = typeof saved.selectedTabId === "number" ? saved.selectedTabId : null;
  await refreshTabSnapshot();
  await updateBadge();
  pollLoop();
}

init();
