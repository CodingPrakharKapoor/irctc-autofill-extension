// IRCTC Tatkal Autofill — side panel logic (v2.3).
// Runs in Chrome's Side Panel context (the panel stays open across tab
// switches). Talks to the active IRCTC tab's content script via
// chrome.tabs.sendMessage. If the active tab isn't IRCTC, shows a hint.

const STORAGE_KEY = "irctcAutofillProfile";
const $ = (id) => document.getElementById(id);

let stations = [];        // [{c:"NDLS", n:"New Delhi", city:"New Delhi"}, ...]
let nameToCode = {};      // "new delhi" -> "NDLS" (lowercased name)
let cityToCodes = {};     // "mumbai" -> ["BCT", "LTT", ...] (lowercased city)
let codeToName = {};      // "NDLS" -> "New Delhi"
let passengers = [];
let trainNumbers = [];    // ["12951", "12259", ...]

// ---------------------------------------------------------------------------
// Status banner
// ---------------------------------------------------------------------------
function setStatus(msg, kind) {
  const el = $("status");
  el.textContent = msg;
  el.className = "status " + (kind || "info");
  el.classList.remove("hidden");
  clearTimeout(setStatus._t);
  setStatus._t = setTimeout(() => el.classList.add("hidden"), 6000);
}

// ---------------------------------------------------------------------------
// Tab communication: find the active IRCTC tab, send a message, return the
// response. If the content script hasn't loaded, inject it and retry once.
// ---------------------------------------------------------------------------
async function getActiveIrctcTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs && tabs[0];
  if (!tab || !tab.url || !/irctc\.co\.in/i.test(tab.url)) return null;
  return tab;
}

async function sendToTab(type, extra) {
  const tab = await getActiveIrctcTab();
  if (!tab) {
    setStatus("Open an IRCTC tab first — the panel stays open but needs an IRCTC page to act on.", "err");
    return null;
  }
  const profile = gatherProfile();
  const msg = Object.assign({ type, profile }, extra || {});
  try {
    return await chrome.tabs.sendMessage(tab.id, msg);
  } catch (e) {
    // Content script may not have loaded yet (page just navigated). Inject
    // it on demand and retry once.
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content.js"],
      });
      return await chrome.tabs.sendMessage(tab.id, msg);
    } catch (e2) {
      setStatus("Could not reach the IRCTC page. Refresh it and try again.", "err");
      return null;
    }
  }
}

async function pingPage() {
  const tab = await getActiveIrctcTab();
  if (!tab) {
    setStatus("Open an IRCTC tab to use the fill buttons.", "info");
    return;
  }
  try {
    const resp = await chrome.tabs.sendMessage(tab.id, { type: "PING_PAGE" });
    if (resp && resp.ok && resp.page && resp.page !== "unknown") {
      setStatus(`On ${resp.page} page.`, "info");
    }
  } catch (e) {
    // Content script not loaded yet — fine; will retry on next interaction.
  }
}

// ---------------------------------------------------------------------------
// Stations: load JSON, populate datalist, build lookup maps
// ---------------------------------------------------------------------------
async function loadStations() {
  try {
    const url = chrome.runtime.getURL("data/stations.json");
    const res = await fetch(url);
    stations = await res.json();
    const dl = $("stationsDL");
    const frag = document.createDocumentFragment();
    for (const s of stations) {
      const opt = document.createElement("option");
      opt.value = `${s.n} (${s.c})`;
      frag.appendChild(opt);
    }
    dl.appendChild(frag);
    for (const s of stations) {
      const nameKey = s.n.toLowerCase();
      const cityKey = (s.city || s.n).toLowerCase();
      nameToCode[nameKey] = s.c;
      codeToName[s.c.toUpperCase()] = s.n;
      if (!cityToCodes[cityKey]) cityToCodes[cityKey] = [];
      cityToCodes[cityKey].push(s.c);
    }
  } catch (e) {
    console.error("[sidebar] stations load failed", e);
    setStatus("Could not load station list.", "err");
  }
}

function resolveStation(raw) {
  if (!raw) return null;
  const text = String(raw).trim();
  if (!text) return null;
  const m = text.match(/\(([A-Z0-9]{2,6})\)\s*$/i);
  if (m) {
    const code = m[1].toUpperCase();
    if (codeToName[code]) return code;
  }
  const up = text.toUpperCase();
  if (up.length >= 2 && up.length <= 6 && codeToName[up]) return up;
  const code = nameToCode[text.toLowerCase()];
  if (code) return code;
  const cityCodes = cityToCodes[text.toLowerCase()];
  if (cityCodes && cityCodes.length) return cityCodes[0];
  const lower = text.toLowerCase();
  for (const s of stations) {
    if (s.n.toLowerCase().startsWith(lower)) return s.c;
  }
  for (const city in cityToCodes) {
    if (city.startsWith(lower)) return cityToCodes[city][0];
  }
  return null;
}

function refreshStationBadges() {
  setBadge("srcCodeBadge", resolveStation($("srcName").value));
  setBadge("dstCodeBadge", resolveStation($("dstName").value));
}

function setBadge(id, code) {
  const el = $(id);
  if (code) {
    el.textContent = code;
    el.classList.remove("empty");
  } else {
    el.textContent = "?";
    el.classList.add("empty");
  }
}

// ---------------------------------------------------------------------------
// Date preview — IRCTC's p-calendar uses dateformat="dd/mm/yy"
// ---------------------------------------------------------------------------
function refreshDatePreview() {
  const v = $("jDate").value;
  if (!v) { $("jDatePretty").textContent = "—"; return; }
  const parts = v.split("-");
  if (parts.length !== 3) { $("jDatePretty").textContent = "—"; return; }
  const [y, m, d] = parts;
  $("jDatePretty").textContent = `${d}/${m}/${y}  (IRCTC: ${d}/${m}/${String(y).slice(-2)})`;
}

// ---------------------------------------------------------------------------
// Passenger rows
// ---------------------------------------------------------------------------
function renderPassengers() {
  const wrap = $("passengers");
  wrap.innerHTML = "";
  passengers.forEach((p, i) => {
    const row = document.createElement("div");
    row.className = "passenger-row";
    row.innerHTML = `
      <div class="row-head">
        <b>Passenger ${i + 1}</b>
        <button class="rm" data-i="${i}" type="button">remove</button>
      </div>
      <div class="grid2">
        <label class="lbl">Name
          <input data-f="name" value="${escapeAttr(p.name)}" placeholder="Full name" minlength="3" maxlength="16" pattern=".{3,16}" title="3 to 16 characters" autocomplete="off" />
        </label>
        <label class="lbl">Age
          <input data-f="age" value="${escapeAttr(p.age)}" placeholder="28" maxlength="3" inputmode="numeric" autocomplete="off" />
        </label>
        <label class="lbl">Gender
          <select data-f="gender">
            <option value="M">Male</option>
            <option value="F">Female</option>
            <option value="T">Transgender</option>
          </select>
        </label>
        <label class="lbl">Berth
          <select data-f="berth">
            <option value="">No preference</option>
            <option value="LB">Lower</option>
            <option value="UB">Upper</option>
            <option value="MB">Middle</option>
            <option value="SL">Side Lower</option>
            <option value="SU">Side Upper</option>
            <option value="WS">Window Seat</option>
          </select>
        </label>
      </div>
    `;
    row.querySelector('[data-f="gender"]').value = p.gender || "M";
    row.querySelector('[data-f="berth"]').value = p.berth || "";
    row.querySelectorAll("[data-f]").forEach((inp) => {
      const handler = () => {
        passengers[i][inp.dataset.f] = inp.value;
        scheduleSave();
      };
      inp.addEventListener("input", handler);
      inp.addEventListener("change", handler);
    });
    row.querySelector(".rm").addEventListener("click", () => {
      passengers.splice(i, 1);
      renderPassengers();
      scheduleSave();
    });
    wrap.appendChild(row);
  });
}

function escapeAttr(s) {
  return String(s || "").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

$("addPassBtn").addEventListener("click", () => {
  if (passengers.length >= 6) {
    setStatus("IRCTC allows at most 6 passengers per ticket.", "err");
    return;
  }
  passengers.push({ name: "", age: "", gender: "M", berth: "" });
  renderPassengers();
  scheduleSave();
});

// ---------------------------------------------------------------------------
// Train number list
// ---------------------------------------------------------------------------
function renderTrainList() {
  const wrap = $("trainList");
  wrap.innerHTML = "";
  trainNumbers.forEach((num, i) => {
    const chip = document.createElement("span");
    chip.className = "train-chip";
    chip.innerHTML = `<span>${escapeAttr(num)}</span><button class="x" data-i="${i}" type="button" title="Remove">×</button>`;
    chip.querySelector(".x").addEventListener("click", () => {
      trainNumbers.splice(i, 1);
      renderTrainList();
      scheduleSave();
    });
    wrap.appendChild(chip);
  });
}

$("addTrainBtn").addEventListener("click", () => {
  const input = $("trainNoInput");
  let num = input.value.trim();
  if (!/^\d{1,5}$/.test(num)) {
    setStatus("Train number must be digits only (1–5 digits).", "err");
    return;
  }
  num = num.padStart(5, "0");
  if (trainNumbers.includes(num)) {
    setStatus(`${num} is already in the list.`, "info");
    input.value = "";
    return;
  }
  trainNumbers.push(num);
  input.value = "";
  renderTrainList();
  scheduleSave();
});

$("trainNoInput").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    $("addTrainBtn").click();
  }
});

// ---------------------------------------------------------------------------
// Save / load
// ---------------------------------------------------------------------------
function gatherProfile() {
  return {
    journey: {
      srcCode: resolveStation($("srcName").value) || "",
      srcName: $("srcName").value,
      dstCode: resolveStation($("dstName").value) || "",
      dstName: $("dstName").value,
      jDateISO: $("jDate").value,
      jClass: $("jClass").value,
      quota: $("quota").value,
    },
    trainFilter: {
      enabled: $("filterEnabled").checked,
      trainNumbers: trainNumbers.slice(),
    },
    passengers: passengers.map((p) => ({
      name: p.name.trim(),
      age: String(p.age).trim(),
      gender: p.gender,
      berth: p.berth,
    })),
    contact: {
      mobile: $("mobile").value.trim(),
      nationality: $("nationality").value,
    },
    options: {
      autoUpgrade: $("autoUpgrade").checked,
      confirmBerths: $("confirmBerths").checked,
      divyaangPref: $("divyaangPref").checked,
    },
    payment: {
      method: $("paymentMethod").value,
      upiApp: $("upiApp").value,
    },
    savedAt: new Date().toISOString(),
  };
}

function applyProfile(p) {
  if (!p) return;
  const j = p.journey || {};
  const restoreName = (code, fallback) => {
    if (code && codeToName[code.toUpperCase()]) {
      return `${codeToName[code.toUpperCase()]} (${code.toUpperCase()})`;
    }
    return fallback || code || "";
  };
  $("srcName").value = j.srcName || restoreName(j.srcCode, "");
  $("dstName").value = j.dstName || restoreName(j.dstCode, "");
  $("jDate").value = j.jDateISO || "";
  $("jClass").value = j.jClass || "3A";
  $("quota").value = j.quota || "TQ";

  const tf = p.trainFilter || {};
  $("filterEnabled").checked = !!tf.enabled;
  trainNumbers = Array.isArray(tf.trainNumbers)
    ? tf.trainNumbers.slice()
    : (tf.trainNo ? [String(tf.trainNo).padStart(5, "0")] : []);
  renderTrainList();

  passengers = Array.isArray(p.passengers)
    ? p.passengers.map((x) => ({
        name: x.name || "", age: x.age || "",
        gender: x.gender || "M", berth: x.berth || "",
      })) : [];
  if (passengers.length === 0) passengers.push({ name: "", age: "", gender: "M", berth: "" });
  renderPassengers();

  const c = p.contact || {};
  $("mobile").value = c.mobile || "";
  $("nationality").value = c.nationality || "91";

  const o = p.options || {};
  $("autoUpgrade").checked = !!o.autoUpgrade;
  $("confirmBerths").checked = !!o.confirmBerths;
  $("divyaangPref").checked = !!o.divyaangPref;

  const pay = p.payment || {};
  $("paymentMethod").value = pay.method || "BHIM_UPI";
  $("upiApp").value = pay.upiApp || "Paytm";

  refreshStationBadges();
  refreshDatePreview();
}

function saveNow(cb) {
  const profile = gatherProfile();
  try {
    chrome.storage.local.set({ [STORAGE_KEY]: profile }, () => {
      markSaved();
      cb && cb(profile);
    });
  } catch (e) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
      markSaved();
      cb && cb(profile);
    } catch (e2) {
      console.error("[sidebar] save failed", e2);
    }
  }
}

let saveTimer = null;
function scheduleSave() {
  markDirty();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveNow(), 500);
}
function markDirty() {
  const el = $("savedTag");
  el.textContent = "Saving…";
  el.className = "saved-tag dirty";
}
function markSaved() {
  const el = $("savedTag");
  el.textContent = "All changes saved";
  el.className = "saved-tag saved";
}

function loadProfile(cb) {
  try {
    chrome.storage.local.get([STORAGE_KEY], (res) => {
      if (res && res[STORAGE_KEY]) cb(res[STORAGE_KEY]);
      else {
        const ls = localStorage.getItem(STORAGE_KEY);
        cb(ls ? JSON.parse(ls) : null);
      }
    });
  } catch (e) {
    const ls = localStorage.getItem(STORAGE_KEY);
    cb(ls ? JSON.parse(ls) : null);
  }
}

// ---------------------------------------------------------------------------
// Fill actions — shared by the main section buttons AND the small "Fill"
// buttons on collapsed section headers. triggerFill(action) saves the
// profile first, then sends the message to the active IRCTC tab.
// ---------------------------------------------------------------------------
async function triggerFill(action) {
  if (action === "FILL_JOURNEY") {
    saveNow(async () => {
      const src = resolveStation($("srcName").value);
      const dst = resolveStation($("dstName").value);
      if (!src || !dst) {
        setStatus("Pick both stations from the dropdown first.", "err");
        return;
      }
      if (!$("jDate").value) {
        setStatus("Pick a journey date.", "err");
        return;
      }
      setStatus("Filling journey on the IRCTC tab…", "info");
      const resp = await sendToTab("FILL_JOURNEY");
      if (resp) {
        if (resp.ok) setStatus(resp.message || "Filled. Review, then continue.", "ok");
        else setStatus(resp.message || "Some fields were not found.", "err");
      }
    });
  } else if (action === "FIND_TRAIN") {
    saveNow(async () => {
      if (!$("filterEnabled").checked) {
        const resp = await sendToTab("FIND_TRAIN");
        if (resp) setStatus(resp.message || "Showing all trains again.", "info");
        else setStatus("Showing all trains again.", "info");
        return;
      }
      if (trainNumbers.length === 0) {
        setStatus("Add at least one train number to the list first.", "err");
        return;
      }
      setStatus("Filtering results to your trains…", "info");
      const resp = await sendToTab("FIND_TRAIN");
      if (resp) {
        if (resp.ok) setStatus(resp.message || "Filtered.", "ok");
        else setStatus(resp.message || "Could not filter.", "err");
      }
    });
  } else if (action === "FILL_PASSENGERS") {
    saveNow(async () => {
      const hasName = passengers.some((p) => p.name);
      if (!hasName) {
        setStatus("Add at least one passenger name first.", "err");
        return;
      }
      const bad = passengers.find((p) => p.name && (p.name.trim().length < 3 || p.name.trim().length > 16));
      if (bad) {
        setStatus(`"${bad.name.trim()}" is ${bad.name.trim().length} chars — IRCTC needs 3 to 16 characters per name.`, "err");
        return;
      }
      setStatus("Filling passengers on the IRCTC tab…", "info");
      const resp = await sendToTab("FILL_PASSENGERS");
      let paxOk = resp && resp.ok;
      let msg = resp ? (resp.message || (paxOk ? "Passengers filled." : "Some fields not found.")) : "No response.";
      // The payment method lives in this section now, so also select it if
      // the user chose one — "everything entered" gets filled in one click.
      const method = $("paymentMethod").value;
      if (method) {
        setStatus("Passengers done — selecting payment method…", "info");
        const pay = await sendToTab("SELECT_PAYMENT");
        if (pay && pay.ok) {
          msg += " Payment method selected.";
          paxOk = paxOk && true;
        } else {
          msg += " (Payment method not found on this page — you may be on the wrong page.)";
        }
      }
      setStatus(msg, paxOk ? "ok" : "err");
    });
  } else if (action === "SELECT_PAYMENT") {
    saveNow(async () => {
      const method = $("paymentMethod").value;
      if (!method) {
        setStatus("Pick a payment method in the dropdown first.", "err");
        return;
      }
      setStatus("Selecting payment method on the IRCTC tab…", "info");
      const resp = await sendToTab("SELECT_PAYMENT");
      if (resp) {
        if (resp.ok) setStatus(resp.message || "Selected.", "ok");
        else setStatus(resp.message || "Could not select.", "err");
      }
    });
  } else if (action === "SELECT_PAYMENT_GATEWAY") {
    saveNow(async () => {
      const upiApp = $("upiApp").value;
      if (!upiApp) {
        setStatus("Pick a UPI app in the dropdown first.", "err");
        return;
      }
      setStatus("Clicking BHIM/UPI/USSD then " + upiApp + " on the gateway…", "info");
      const resp = await sendToTab("SELECT_PAYMENT_GATEWAY");
      if (resp) {
        if (resp.ok) setStatus(resp.message || "Selected.", "ok");
        else setStatus(resp.message || "Could not select.", "err");
      }
    });
  }
}

// Main section buttons.
$("fillJourneyBtn").addEventListener("click", () => triggerFill("FILL_JOURNEY"));
$("findTrainBtn").addEventListener("click", () => triggerFill("FIND_TRAIN"));
$("fillPaxBtn").addEventListener("click", () => triggerFill("FILL_PASSENGERS"));
$("payBtn").addEventListener("click", () => triggerFill("SELECT_PAYMENT"));
$("payGatewayBtn").addEventListener("click", () => triggerFill("SELECT_PAYMENT_GATEWAY"));

// Collapsed-header Fill buttons — trigger the section's fill action without
// expanding the section. stopPropagation so the sec-head toggle doesn't fire.
document.querySelectorAll(".sec-fill").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    e.preventDefault();
    const action = btn.getAttribute("data-action");
    if (action) triggerFill(action);
  });
});

$("exportBtn").addEventListener("click", () => {
  const profile = gatherProfile();
  const blob = new Blob([JSON.stringify(profile, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "irctc-autofill-profile.json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
});

// ---------------------------------------------------------------------------
// Diagnostics: "Copy page structure" button
// ---------------------------------------------------------------------------
$("dumpBtn").addEventListener("click", async () => {
  setStatus("Reading page structure…", "info");
  const resp = await sendToTab("COPY_STRUCTURE");
  if (resp && resp.ok) {
    showDump(resp.text || "");
    setStatus("Page structure captured — copy it from the panel.", "ok");
  } else if (resp) {
    setStatus(resp.message || "Could not read page structure.", "err");
  }
});

function showDump(text) {
  $("dumpText").value = text || "(empty)";
  $("dumpHint").textContent = "Then close this panel.";
  $("dumpModal").classList.remove("hidden");
}

$("dumpCloseBtn").addEventListener("click", () => {
  $("dumpModal").classList.add("hidden");
});

$("dumpCopyBtn").addEventListener("click", async () => {
  const text = $("dumpText").value;
  try {
    await navigator.clipboard.writeText(text);
    $("dumpHint").textContent = "Copied! Paste it back to me.";
  } catch (e) {
    $("dumpHint").textContent = "Clipboard blocked — click in the box, Ctrl+A, Ctrl+C.";
    $("dumpText").focus();
    $("dumpText").select();
  }
});

// ---------------------------------------------------------------------------
// Auto-save on every field change
// ---------------------------------------------------------------------------
["srcName", "dstName", "jDate", "jClass", "quota", "filterEnabled",
 "mobile", "nationality", "autoUpgrade", "confirmBerths", "divyaangPref",
 "paymentMethod", "upiApp"].forEach((id) => {
  const el = $(id);
  if (!el) return;
  const handler = () => {
    if (id === "srcName" || id === "dstName") refreshStationBadges();
    if (id === "jDate") refreshDatePreview();
    scheduleSave();
  };
  el.addEventListener("input", handler);
  el.addEventListener("change", handler);
});

// ---------------------------------------------------------------------------
// Collapsible sections: click a section header to collapse/expand its body.
// State is saved to chrome.storage so collapsed sections stay collapsed
// across panel reopens.
// ---------------------------------------------------------------------------
const COLLAPSE_KEY = "irctcAutofillCollapsed";

function wireCollapsible() {
  const heads = document.querySelectorAll(".sec-head");
  heads.forEach((head) => {
    head.addEventListener("click", () => {
      const card = head.closest(".card");
      if (!card) return;
      const collapsed = card.getAttribute("data-collapsed") === "true";
      const next = !collapsed;
      card.setAttribute("data-collapsed", String(next));
      head.setAttribute("aria-expanded", String(!next));
      saveCollapseState();
    });
  });
}

function saveCollapseState() {
  const state = {};
  document.querySelectorAll(".card").forEach((card) => {
    if (card.id) state[card.id] = card.getAttribute("data-collapsed") === "true";
  });
  try { chrome.storage.local.set({ [COLLAPSE_KEY]: state }); } catch (e) {}
}

function restoreCollapseState(cb) {
  try {
    chrome.storage.local.get([COLLAPSE_KEY], (res) => {
      const state = (res && res[COLLAPSE_KEY]) || {};
      document.querySelectorAll(".card").forEach((card) => {
        if (card.id && state[card.id] !== undefined) {
          const c = state[card.id];
          card.setAttribute("data-collapsed", String(c));
          const head = card.querySelector(".sec-head");
          if (head) head.setAttribute("aria-expanded", String(!c));
        }
      });
      cb && cb();
    });
  } catch (e) { cb && cb(); }
}

wireCollapsible();

// ---------------------------------------------------------------------------
// Tab switching: re-ping the page status when the user switches tabs or
// navigates within a tab. The panel itself stays open (Chrome side panel).
// ---------------------------------------------------------------------------
chrome.tabs.onActivated.addListener(() => { pingPage(); });
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === "complete" && tab && /irctc\.co\.in/i.test(tab.url || "")) {
    pingPage();
  }
});

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------
(async function init() {
  try {
    $("brandIcon").src = chrome.runtime.getURL("icons/icon48.png");
  } catch (e) { /* ignore */ }

  await loadStations();
  loadProfile((p) => {
    applyProfile(p || {});
    if (!p) {
      passengers.push({ name: "", age: "", gender: "M", berth: "" });
      renderPassengers();
    }
    markSaved();
  });
  // Restore which sections the user collapsed last time.
  restoreCollapseState();
  // Ask the active tab which page it's on.
  pingPage();
})();
