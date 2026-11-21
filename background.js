// IRCTC Tatkal Autofill — background service worker (MV3).
//
// Uses Chrome's Side Panel API (Chrome 114+). The side panel is a browser-
// chrome-level panel that stays open when the user switches tabs — exactly
// the "persists across tabs" behaviour the user asked for.
//
// The panel itself (sidebar.html / sidebar.js) runs in the extension's own
// context. It talks to the IRCTC page's content script via
// chrome.tabs.sendMessage. This file just wires up the panel to open on
// toolbar click and keeps it open across tab changes.

// Open the side panel when the user clicks the toolbar icon, and allow it
// to stay open across tabs (the default is to close it on tab switch).
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((e) => console.error("[IRCTC Autofill] setPanelBehavior failed:", e));
});

// Some environments fire onInstalled only once per install; also set the
// behavior at service-worker startup so it persists across browser restarts.
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(() => {});

// When the user clicks the toolbar action while on a non-IRCTC tab, open
// IRCTC in a new tab so the panel has something to talk to. On an IRCTC
// tab, set the panel for that tab so it opens on click.
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || !tab.url || !/irctc\.co\.in/i.test(tab.url)) {
    chrome.tabs.create({ url: "https://www.irctc.co.in/nget/train-search" });
    return;
  }
  try {
    await chrome.sidePanel.open({ tabId: tab.id });
    await chrome.sidePanel.setOptions({
      tabId: tab.id,
      path: "sidebar.html",
      enabled: true,
    });
  } catch (e) {
    console.error("[IRCTC Autofill] could not open side panel:", e);
  }
});
