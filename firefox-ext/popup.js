"use strict";

const toggleBridgeBtn = document.getElementById("toggleBridgeBtn");
const errorBanner = document.getElementById("errorBanner");
const errorText = document.getElementById("errorText");
const clearErrorBtn = document.getElementById("clearErrorBtn");
const bridgeStatus = document.getElementById("bridgeStatus");
const agyStatus = document.getElementById("agyStatus");
const agTabStatus = document.getElementById("agTabStatus");
const tabsList = document.getElementById("tabsList");
const testTabBtn = document.getElementById("testTabBtn");
const testResultText = document.getElementById("testResultText");
const footerHint = document.getElementById("footerHint");

let currentState = null;

function setPill(el, text, cls) {
  el.textContent = text;
  el.className = `pill ${cls}`;
}

function clearElement(el) {
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

function isAutoModel(name) {
  if (typeof name !== "string") {
    return false;
  }
  const clean = name.replace(/\s+/g, " ").trim().toLowerCase();
  return /^(auto)(\b|\s|-|\(|$)/i.test(clean) || /^gemini\s+auto(\b|\s|-|\(|$)/i.test(clean);
}

function modelsMatch(a, b) {
  if (!a || !b) {
    return true;
  }
  return a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();
}

function renderState(st) {
  currentState = st;

  if (st.bridgeEnabled) {
    toggleBridgeBtn.textContent = "ON";
    toggleBridgeBtn.className = "toggle-btn on";
  } else {
    toggleBridgeBtn.textContent = "OFF";
    toggleBridgeBtn.className = "toggle-btn off";
  }

  if (st.lastError) {
    errorBanner.classList.remove("hidden");
    errorText.textContent = st.lastError;
  } else {
    errorBanner.classList.add("hidden");
    errorText.textContent = "";
  }

  if (st.bridgeConnected) {
    setPill(bridgeStatus, "Connected", "ok");
  } else {
    setPill(bridgeStatus, "Offline (run start_bridge.bat)", "bad");
  }

  if (!st.bridgeConnected) {
    setPill(agyStatus, "Unknown", "warn");
  } else if (st.agyRunning) {
    setPill(agyStatus, "Running", "ok");
  } else {
    setPill(agyStatus, "Not Detected", "warn");
  }

  if (st.antigravityTabOpen) {
    setPill(agTabStatus, "Open", "ok");
  } else {
    setPill(agTabStatus, "Not Found", "warn");
  }

  clearElement(tabsList);

  if (!st.geminiTabs || st.geminiTabs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "hint";
    empty.textContent = "No gemini.google.com tabs open. Open Gemini in a tab first.";
    tabsList.appendChild(empty);
  } else {
    for (const tab of st.geminiTabs) {
      const isSelected = tab.id === st.selectedTabId;

      const card = document.createElement("div");
      card.className = isSelected ? "tab-item selected" : "tab-item";

      const title = document.createElement("div");
      title.className = "tab-title";
      title.textContent = tab.title || "Google Gemini";
      card.appendChild(title);

      const meta = document.createElement("div");
      meta.className = "tab-meta";

      const badges = document.createElement("div");
      badges.className = "tab-badges";
      if (isSelected) {
        const activeBadge = document.createElement("span");
        activeBadge.className = "pill ok";
        activeBadge.textContent = !tab.autoDiscardable ? "Selected + RAM Locked" : "Selected";
        badges.appendChild(activeBadge);

        if (st.selectedModel) {
          const isAuto = isAutoModel(st.selectedModel);
          const isMismatch = st.expectedModel && !modelsMatch(st.selectedModel, st.expectedModel);
          const modelBadge = document.createElement("span");
          modelBadge.className = isAuto || isMismatch ? "pill bad" : "pill warn";
          if (isAuto) {
            modelBadge.textContent = `${st.selectedModel} (BLOCKED)`;
          } else if (isMismatch) {
            modelBadge.textContent = `${st.selectedModel} (expected ${st.expectedModel})`;
          } else {
            modelBadge.textContent = st.selectedModel;
          }
          badges.appendChild(modelBadge);
        }
      } else {
        const idLabel = document.createElement("span");
        idLabel.textContent = tab.active ? "Current tab" : "Open tab";
        badges.appendChild(idLabel);
      }
      meta.appendChild(badges);

      const actions = document.createElement("div");
      actions.className = "tab-actions";

      const focusBtn = document.createElement("button");
      focusBtn.type = "button";
      focusBtn.className = "small-btn";
      focusBtn.textContent = "View";
      focusBtn.addEventListener("click", async () => {
        await browser.runtime.sendMessage({ type: "FOCUS_TAB", tabId: tab.id });
      });
      actions.appendChild(focusBtn);

      const pickBtn = document.createElement("button");
      pickBtn.type = "button";
      pickBtn.className = isSelected ? "small-btn" : "small-btn primary";
      pickBtn.textContent = isSelected ? "Selected" : "Use This Tab";
      pickBtn.disabled = isSelected;
      pickBtn.addEventListener("click", async () => {
        const updated = await browser.runtime.sendMessage({
          type: "SELECT_TAB",
          tabId: tab.id,
          enableBridge: true
        });
        renderState(updated);
      });
      actions.appendChild(pickBtn);

      if (
        isSelected &&
        st.selectedModel &&
        !isAutoModel(st.selectedModel) &&
        st.expectedModel &&
        !modelsMatch(st.selectedModel, st.expectedModel)
      ) {
        const repinBtn = document.createElement("button");
        repinBtn.type = "button";
        repinBtn.className = "small-btn primary";
        repinBtn.textContent = `Pin ${st.selectedModel}`;
        repinBtn.addEventListener("click", async () => {
          const updated = await browser.runtime.sendMessage({ type: "REPIN_MODEL" });
          renderState(updated);
        });
        actions.appendChild(repinBtn);
      }

      meta.appendChild(actions);
      card.appendChild(meta);
      tabsList.appendChild(card);
    }
  }

  if (!st.bridgeConnected) {
    footerHint.textContent = "Ready when bridge runs (ask agent to use gemini-web-bridge).";
  } else if (!st.bridgeEnabled) {
    footerHint.textContent = "Bridge is paused. Click OFF or Use This Tab to enable.";
  } else if (!st.selectedTabId) {
    footerHint.textContent = "Click 'Use This Tab' on your Gemini chat tab.";
  } else {
    footerHint.textContent = "Ready! Ask your Antigravity model to use gemini-web-bridge.";
  }
}

toggleBridgeBtn.addEventListener("click", async () => {
  if (!currentState) {
    return;
  }
  const updated = await browser.runtime.sendMessage({
    type: "SET_ENABLED",
    enabled: !currentState.bridgeEnabled
  });
  renderState(updated);
});

clearErrorBtn.addEventListener("click", async () => {
  const updated = await browser.runtime.sendMessage({ type: "CLEAR_ERROR" });
  renderState(updated);
});

testTabBtn.addEventListener("click", async () => {
  testResultText.className = "hint";
  testResultText.textContent = "Testing selected Gemini tab...";
  const res = await browser.runtime.sendMessage({ type: "TEST_TAB" });
  testResultText.className = res && res.ok ? "hint ok" : "hint bad";
  testResultText.textContent = (res && res.message) || "Test failed.";
  const refreshed = await browser.runtime.sendMessage({ type: "GET_POPUP_STATE" });
  if (refreshed) {
    renderState(refreshed);
  }
});

async function load() {
  const st = await browser.runtime.sendMessage({ type: "GET_POPUP_STATE" });
  if (st) {
    renderState(st);
  }
}

load();
