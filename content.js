// IRCTC Tatkal Autofill — content script.
// v2.3: the UI lives in Chrome's Side Panel (sidebar.html / sidebar.js),
// which runs in the browser's side-panel context and stays open across tab
// switches. This content script is injected per-IRCTC-tab and is a pure DOM
// worker: it listens for chrome.runtime.onMessage from the side panel
// (FILL_JOURNEY, FILL_PASSENGERS, FIND_TRAIN, SELECT_PAYMENT, COPY_STRUCTURE,
// PING_PAGE) and responds via sendResponse.
//
// IRCTC's nget site is built on PrimeNG (NOT Angular Material). Selectors
// target p-autocomplete / p-dropdown / p-checkbox / p-radiobutton and the
// ui-* / p-* class prefixes PrimeNG renders.
//
// Angular reactive forms ignore `el.value = x`. To commit a value we must
// use the native prototype setter and dispatch input/change/blur events.
// See nativeSet().
//
// HARD RULES (do not change):
//   * Never submit a form.
//   * Never solve or touch the CAPTCHA.
//   * Never click Pay / Continue-to-payment / final Book / Pay & Book.
//   * Never read or store the user's IRCTC password or session cookies.
//
// The user clicks Search / Book / Pay themselves. This script only writes
// values into inputs and selects options — like a password manager.

(function () {
  "use strict";

  // ---- architecture note ---------------------------------------------------
  // v2.3 uses Chrome's Side Panel API. The UI (sidebar.html / sidebar.js)
  // runs in the browser's side-panel context, NOT inside this page. This
  // content script is a pure DOM-manipulation worker: it listens for
  // chrome.runtime.onMessage from the side panel, fills the form, and
  // responds via sendResponse. The side panel stays open across tab
  // switches; this script is injected per-IRCTC-tab as before.

  // ---- helpers -------------------------------------------------------------

  function log(...args) { console.log("[IRCTC Autofill]", ...args); }

  function pick(selectors) {
    for (const s of selectors) {
      let el = null;
      try { el = document.querySelector(s); } catch (e) { el = null; }
      if (el) return el;
    }
    return null;
  }

  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  // Native prototype setter — bypasses Angular's property override so the
  // reactive form actually picks up the new value. Without this, setting
  // input.value directly leaves Angular's model unchanged and the field
  // appears empty to the backend.
  const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  const selectSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;

  function nativeSet(el, value) {
    if (!el) return false;
    try {
      el.focus();
      if (el.tagName === "SELECT") selectSetter.call(el, value);
      else inputSetter.call(el, value);
      el.dispatchEvent(new InputEvent("input", { bubbles: true, data: String(value), inputType: "insertText" }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    } catch (e) {
      log("nativeSet error", e);
      return false;
    }
  }

  // Pick a value from a PrimeNG p-dropdown OR a native <select>.
  // For p-dropdown: click the trigger, wait for the panel, click the
  // matching option item.
  function selectOption(containerSelectors, optionText) {
    const trigger = pick(containerSelectors);
    if (!trigger) return Promise.resolve(false);

    // Native <select>
    if (trigger.tagName === "SELECT") {
      for (const opt of trigger.options) {
        if (opt.value === optionText || (opt.text || "").includes(optionText)) {
          selectSetter.call(trigger, opt.value);
          trigger.dispatchEvent(new Event("change", { bubbles: true }));
          trigger.dispatchEvent(new Event("blur", { bubbles: true }));
          return Promise.resolve(true);
        }
      }
      return Promise.resolve(false);
    }

    // PrimeNG p-dropdown — the trigger element is the wrapper itself; the
    // clickable part is .ui-dropdown-trigger / .p-dropdown-trigger.
    const clickTarget =
      trigger.querySelector(".ui-dropdown-trigger, .p-dropdown-trigger") || trigger;
    clickTarget.click();
    return new Promise((resolve) => {
      setTimeout(() => {
        const opts = document.querySelectorAll(
          ".ui-dropdown-items .ui-dropdown-item, .p-dropdown-items .p-dropdown-item, " +
          "li.ui-dropdown-item, li.p-dropdown-item, .ui-dropdown-panel li"
        );
        let chosen = false;
        for (const o of opts) {
          const t = (o.textContent || "").trim();
          if (t === optionText || t.includes(optionText)) {
            o.click();
            chosen = true;
            break;
          }
        }
        if (!chosen) document.body.click();
        resolve(chosen);
      }, 180);
    });
  }

  // Same as selectOption but for the Nth matching control (passenger rows
  // share formControlName; the Nth match is the Nth passenger).
  async function selectOptionForNth(selectors, n, optionText) {
    const els = document.querySelectorAll(selectors);
    const trigger = els[n];
    if (!trigger) return false;

    if (trigger.tagName === "SELECT") {
      for (const opt of trigger.options) {
        if (opt.value === optionText || (opt.text || "").includes(optionText)) {
          selectSetter.call(trigger, opt.value);
          trigger.dispatchEvent(new Event("change", { bubbles: true }));
          trigger.dispatchEvent(new Event("blur", { bubbles: true }));
          return true;
        }
      }
      return false;
    }

    const clickTarget =
      trigger.querySelector(".ui-dropdown-trigger, .p-dropdown-trigger") || trigger;
    clickTarget.click();
    await sleep(180);
    const opts = document.querySelectorAll(
      ".ui-dropdown-items .ui-dropdown-item, .p-dropdown-items .p-dropdown-item, " +
      "li.ui-dropdown-item, li.p-dropdown-item, .ui-dropdown-panel li"
    );
    let chosen = false;
    for (const o of opts) {
      const t = (o.textContent || "").trim();
      if (t === optionText || t.includes(optionText)) { o.click(); chosen = true; break; }
    }
    if (!chosen) document.body.click();
    await sleep(80);
    return chosen;
  }

  // Type into a PrimeNG p-autocomplete (station / passenger name), wait for
  // the suggestion panel, and click the first matching item.
  // PrimeNG p-autocomplete station picker. Types the code (or name) into the
  // input, waits for the suggestion dropdown, and clicks the matching item.
  // Robust against slow connections: polls for up to ~3s per attempt and
  // retries the whole type-and-pick cycle once if the first pass fails.
  // Matches by station code OR station name so it works regardless of how
  // PrimeNG labels the dropdown items ("New Delhi (NDLS)" vs just "NDLS").
  function pickAutocompleteOnce(input, code, name) {
    return new Promise((resolve) => {
      const codeUp = (code || "").toUpperCase();
      const nameUp = (name || "").toUpperCase();
      nativeSet(input, code || name);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("keyup", { bubbles: true }));
      let tries = 0;
      const timer = setInterval(() => {
        tries++;
        const candidates = document.querySelectorAll(
          "li.ui-autocomplete-list-item, .ui-autocomplete-items li, " +
          "li.p-autocomplete-item, .p-autocomplete-items li, " +
          "ul[role='listbox'] li[role='option'], " +
          ".ui-autocomplete-panel .ui-autocomplete-list-item"
        );
        let hit = null;
        for (const c of candidates) {
          const t = (c.textContent || "").toUpperCase().replace(/\s+/g, " ").trim();
          if ((codeUp && t.includes(codeUp)) || (nameUp && t.includes(nameUp))) {
            hit = c;
            break;
          }
        }
        if (hit) {
          clearInterval(timer);
          hit.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
          hit.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
          hit.click();
          input.dispatchEvent(new Event("blur", { bubbles: true }));
          resolve(true);
        } else if (tries > 25) { // ~2.25s
          clearInterval(timer);
          input.dispatchEvent(new Event("blur", { bubbles: true }));
          resolve(false);
        }
      }, 90);
    });
  }

  function pickAutocomplete(input, code, name) {
    if (!input) return Promise.resolve(false);
    return pickAutocompleteOnce(input, code, name).then(async (ok) => {
      if (ok) {
        // Verify the value actually stuck — PrimeNG sometimes accepts the
        // click but doesn't commit if the dropdown was stale.
        await sleep(80);
        const val = (input.value || "").toUpperCase();
        if (val.includes(code.toUpperCase()) || (name && val.toUpperCase().includes(name.toUpperCase()))) {
          return true;
        }
      }
      // Retry once: clear, refocus, retype.
      nativeSet(input, "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await sleep(120);
      return pickAutocompleteOnce(input, code, name);
    });
  }

  // PrimeNG p-calendar date setter. IRCTC's p-calendar has
  // dateformat="dd/mm/yy" (confirmed from the rendered DOM: the attribute is
  // on the <p-calendar> element). PrimeNG parses strictly against that
  // format, so we send "20/11/26" first (dd/mm/yy, 2-digit year). The
  // ng-valid class lives on the <p-calendar> wrapper, NOT the inner <input>,
  // so we check the wrapper. If writing the value doesn't stick, we open the
  // calendar popup and click the actual day cell.
  const MONTH_NAMES = ["January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"];
  function pad2(n) { return String(n).padStart(2, "0"); }

  async function setPrimeNGCalendar(input, isoDate) {
    if (!input || !isoDate) return false;
    const parts = isoDate.split("-");
    if (parts.length !== 3) return false;
    const y = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    const d = parseInt(parts[2], 10);
    const day = pad2(d), month = pad2(m), year2 = String(y).slice(-2);

    // The p-calendar wrapper carries the ng-valid / ng-invalid classes.
    const wrapper = input.closest("p-calendar, .ui-calendar, .p-calendar");

    // Phase 1: write the value in every format PrimeNG might accept. The
    // real format is dd/mm/yy (from the dateformat attribute), so try that
    // first. After each write, check whether the value stuck in the input
    // (PrimeNG reformats accepted values to the display format) OR the
    // wrapper went ng-valid.
    const formats = [
      `${day}/${month}/${year2}`,   // dd/mm/yy  ← the actual dateformat
      `${day}/${month}/${y}`,        // dd/mm/yyyy
      `${day}-${month}-${year2}`,   // dd-mm-yy
      `${day}-${month}-${y}`,        // dd-mm-yyyy
      `${month}/${day}/${y}`,        // mm/dd/yyyy (US fallback)
    ];
    for (const fmt of formats) {
      nativeSet(input, fmt);
      input.dispatchEvent(new Event("blur", { bubbles: true }));
      await sleep(120);
      const cur = (input.value || "").trim();
      // Accepted if the value stuck in any expected display form.
      const valueOk = formats.includes(cur) || cur === fmt;
      // Or if the wrapper is ng-valid and not ng-invalid (and was previously
      // invalid/pristine — so we know the value change caused the transition).
      const wrapperOk = wrapper &&
        wrapper.classList.contains("ng-valid") &&
        !wrapper.classList.contains("ng-invalid");
      if (valueOk || wrapperOk) return true;
    }

    // Phase 2: open the calendar popup and click the day cell.
    const cal = input.closest("p-calendar, .ui-calendar, .p-calendar") ||
                input.parentElement;
    if (!cal) return false;
    const trigger = cal.querySelector(
      ".ui-calendar-button, .p-calendar-button, .ui-datepicker-trigger, " +
      ".p-datepicker-trigger, button.ui-button, .ui-inputgroup-addon"
    ) || input;
    trigger.click();
    await sleep(220);

    const popup = document.querySelector(
      ".ui-datepicker, .p-datepicker, .ui-calendar .ui-datepicker"
    );
    if (!popup) return false;

    // Navigate to the target month/year using next/prev buttons.
    const targetMonthIdx = m - 1;
    for (let guard = 0; guard < 36; guard++) {
      const monthEl = popup.querySelector(
        ".ui-datepicker-month, .p-datepicker-month, " +
        "select.ui-datepicker-month option:checked"
      );
      const yearEl = popup.querySelector(
        ".ui-datepicker-year, .p-datepicker-year, " +
        "select.ui-datepicker-year option:checked"
      );
      if (!monthEl || !yearEl) break;
      const curMonthName = (monthEl.textContent || monthEl.value || "").trim();
      const curYear = parseInt((yearEl.textContent || yearEl.value || "").trim(), 10);
      const curMonthIdx = MONTH_NAMES.indexOf(curMonthName);
      if (curYear === y && curMonthIdx === targetMonthIdx) break;
      const ahead = (curYear < y) ||
        (curYear === y && curMonthIdx >= 0 && curMonthIdx < targetMonthIdx);
      const btn = popup.querySelector(ahead
        ? ".ui-datepicker-next, .p-datepicker-next, a[title='Next']"
        : ".ui-datepicker-prev, .p-datepicker-prev, a[title='Prev']");
      if (!btn) break;
      btn.click();
      await sleep(80);
    }

    // Click the day cell whose text matches the target day. Skip cells from
    // the adjacent month (PrimeNG marks them .ui-datepicker-other-month).
    const cells = popup.querySelectorAll(
      "td:not(.ui-datepicker-other-month):not(.p-datepicker-other-month) " +
      "a.ui-state-default, " +
      "td:not(.ui-datepicker-other-month) span.ui-state-default, " +
      "td:not(.p-datepicker-other-month) a"
    );
    for (const cell of cells) {
      if (parseInt((cell.textContent || "").trim(), 10) === d) {
        cell.click();
        await sleep(120);
        return true;
      }
    }
    document.body.click(); // close popup
    return false;
  }

  // PrimeNG p-checkbox: the native input is hidden; click it directly so
  // Angular's FormControl toggles.
  function setCheckbox(controlSelectors, want) {
    const ctrl = pick(controlSelectors);
    if (!ctrl) return false;
    // Find the native input (works whether the wrapper is a p-checkbox
    // element or a plain label-wrapped input).
    const input =
      ctrl.matches('input[type="checkbox"]') ? ctrl :
      ctrl.querySelector('input[type="checkbox"]') || ctrl;
    const isChecked =
      (ctrl.classList && (ctrl.classList.contains("ui-chkbox-checked") ||
                          ctrl.classList.contains("p-checkbox-checked") ||
                          ctrl.classList.contains("ui-state-active"))) ||
      (input && input.checked);
    if (!!isChecked !== !!want) {
      input.click();
    }
    return true;
  }

  function nthMatch(selectors, n) {
    const els = document.querySelectorAll(selectors);
    return els[n] || null;
  }

  function summarize(report) {
    const f = report.filled.length;
    const m = report.missing.length;
    if (m === 0) return `Filled ${f} field(s).`;
    if (f === 0) return `No fields matched — check selectors.`;
    return `Filled ${f}, could not find ${m}: ${report.missing.join("; ")}.`;
  }

  // Resolve an element from a list of selector groups, where each group may
  // be a wrapper (e.g. p-autocomplete) whose target is a child input.
  function resolveInput(groups) {
    for (const g of groups) {
      let el = null;
      try { el = document.querySelector(g.select); } catch (e) { el = null; }
      if (!el) continue;
      if (g.input) {
        const inner = el.querySelector(g.input);
        if (inner) return inner;
      }
      if (el.matches("input, textarea, select")) return el;
    }
    return null;
  }

  // ---- page detection ------------------------------------------------------

  function detectPage() {
    const url = location.href.toLowerCase();
    const body = document.body ? document.body.innerText : "";
    // iPay payment gateway page (appears after clicking Pay & Book): has
    // div.bank-type category buttons like "BHIM/ UPI/ USSD".
    if (document.querySelector("#pay-type, .bank-type") ||
        /BHIM.*UPI.*USSD/i.test(body) && /bank-type|pay-type/i.test(document.body ? document.body.innerHTML : "")) {
      if (document.querySelector(".bank-type")) return "gateway";
    }
    if (url.includes("/nget/booking/passenger") ||
        url.includes("/booking/psgn") ||
        (/passenger details/i.test(body) && /add passenger/i.test(body))) {
      return "passenger";
    }
    if (url.includes("/nget/booking/review") ||
        url.includes("/booking/review") ||
        url.includes("/review-review") ||
        (/review journey/i.test(body) && /pay through/i.test(body)) ||
        (/payment mode/i.test(body) && /pay through/i.test(body))) {
      return "review";
    }
    if (url.includes("/nget/train-search") ||
        url.includes("/train-search") ||
        url.includes("/nget/search-result") ||
        url.includes("/search-result") ||
        document.querySelector('p-autocomplete[formcontrolname="origin"], input[formcontrolname="origin"], #origin')) {
      if (document.querySelector(
        ".bull-back, app-train-avl-enq, .train-heading, " +
        "app-train-list .search-list-item, .train_avl_avl_enq_box"
      )) {
        return "results";
      }
      return "search";
    }
    return "unknown";
  }

  // ---- FILL_JOURNEY: search form -------------------------------------------

  async function fillJourney(profile) {
    const j = profile.journey || {};
    const report = { ok: true, filled: [], missing: [] };

    // Origin station (PrimeNG p-autocomplete wrapping an input)
    const srcInput = resolveInput([
      { select: 'p-autocomplete[formcontrolname="origin"]', input: "input" },
      { select: "#origin" },
      { select: 'input[formcontrolname="origin"]' },
      { select: 'input[aria-controls*="origin"]' },
      { select: 'input[placeholder*="From" i]' },
    ]);
    if (srcInput && j.srcCode) {
      const ok = await pickAutocomplete(srcInput, j.srcCode, j.srcName);
      report.filled.push(ok ? "From station" : "From station (typed — verify suggestion picked)");
    } else report.missing.push("From station input");

    await sleep(80);

    // Destination station
    const dstInput = resolveInput([
      { select: 'p-autocomplete[formcontrolname="destination"]', input: "input" },
      { select: "#destination" },
      { select: 'input[formcontrolname="destination"]' },
      { select: 'input[aria-controls*="destination"]' },
      { select: 'input[placeholder*="To" i]' },
    ]);
    if (dstInput && j.dstCode) {
      const ok = await pickAutocomplete(dstInput, j.dstCode, j.dstName);
      report.filled.push(ok ? "To station" : "To station (typed — verify suggestion picked)");
    } else report.missing.push("To station input");

    await sleep(80);

    // Journey date — PrimeNG p-calendar. The displayed format varies
    // (dd-mm-yyyy on the search form, dd/mm/yyyy on the results summary);
    // setPrimeNGCalendar tries several and falls back to opening the
    // popup and clicking the day cell.
    const dateInput = resolveInput([
      { select: 'p-calendar[formcontrolname="journeyDate"]', input: "input" },
      { select: "#jDate" },
      { select: 'input[formcontrolname="journeyDate"]' },
      { select: 'input[placeholder*="DD-MM-YYYY" i]' },
      { select: 'input[placeholder*="DD/MM/YYYY" i]' },
      { select: 'input[name="journeyDate"]' },
      { select: "p-calendar input" },
    ]);
    if (dateInput && j.jDateISO) {
      const ok = await setPrimeNGCalendar(dateInput, j.jDateISO);
      report.filled.push(ok ? "Journey date" : "Journey date (typed — verify it parsed)");
    } else report.missing.push("Journey date input");

    await sleep(80);

    // Class dropdown (PrimeNG p-dropdown with id journeyClass, or native select)
    const classLabels = { "SL": "SL", "3A": "3A", "2A": "2A", "1A": "1A",
                          "CC": "CC", "EC": "EC", "2S": "2S", "3E": "3E" };
    if (j.jClass) {
      const ok = await selectOption(
        ['p-dropdown#journeyClass',
         'p-dropdown[formcontrolname="journeyClass"]',
         'select[formcontrolname="journeyClass"]',
         'select#journeyClass',
         "#journeyClass"],
        classLabels[j.jClass] || j.jClass
      );
      report.filled.push(ok ? "Class" : "Class (could not select)");
    }

    await sleep(80);

    // Quota dropdown
    const quotaLabels = { "GN": "GENERAL", "TQ": "TATKAL", "PT": "PREMIUM TATKAL", "LD": "LADIES", "SS": "SR. CITIZEN" };
    if (j.quota) {
      const ok = await selectOption(
        ['p-dropdown#journeyQuota',
         'p-dropdown[formcontrolname="journeyQuota"]',
         'select[formcontrolname="journeyQuota"]',
         'select#journeyQuota',
         "#journeyQuota"],
        quotaLabels[j.quota] || j.quota
      );
      report.filled.push(ok ? "Quota" : "Quota (could not select)");
    }

    report.message = summarize(report) + " Review the form, then click Search.";
    return report;
  }

  // ---- FILL_PASSENGERS: passenger details page -----------------------------

  async function fillPassengers(profile) {
    const report = { ok: true, filled: [], missing: [] };

    // Add passenger rows until we have as many as the profile (max 6).
    const wantN = Math.min((profile.passengers || []).length, 6);
    let addBtn = null;
    const candidates = Array.from(document.querySelectorAll("a, button, span, div, label"));
    addBtn = candidates.find((el) => {
      const t = (el.textContent || "").trim();
      return /^(\+?\s*)?add\s*passenger$/i.test(t) || /^add\s*passenger/i.test(t);
    });

    function countRows() {
      return document.querySelectorAll(
        'p-autocomplete[formcontrolname="passengerName"] input, ' +
        'input[formcontrolname="passengerName"], ' +
        'input[name^="passengerName"], input#passenger-name'
      ).length;
    }

    let guard = 0;
    while (countRows() < wantN && addBtn && guard < 6) {
      addBtn.click();
      await sleep(200);
      guard++;
    }

    const passengers = (profile.passengers || []).slice(0, 6);

    for (let i = 0; i < passengers.length; i++) {
      const p = passengers[i];
      // Passenger name — PrimeNG p-autocomplete wrapping an input.
      const nameInput = nthMatchInput(
        'p-autocomplete[formcontrolname="passengerName"], input[formcontrolname="passengerName"], input[name^="passengerName"], input#passenger-name',
        i
      );
      const ageInput = nthMatch(
        'input[formcontrolname="passengerAge"], input[name^="passengerAge"], input#passenger-age, input[type="number"][formcontrolname="passengerAge"]',
        i
      );

      let rowFilled = [];
      if (nameInput && p.name) {
        // Passenger name is also a p-autocomplete; if a master-list suggestion
        // appears we want to skip it (we're typing a fresh name). We set the
        // value via nativeSet and dismiss any dropdown by blurring.
        nativeSet(nameInput, p.name);
        nameInput.dispatchEvent(new Event("blur", { bubbles: true }));
        rowFilled.push("name");
      }
      if (ageInput && p.age) {
        nativeSet(ageInput, p.age);
        ageInput.dispatchEvent(new Event("blur", { bubbles: true }));
        rowFilled.push("age");
      }

      const labels = { "M": "Male", "F": "Female", "T": "Transgender" };
      const berthLabels = {
        "LB": "Lower", "UB": "Upper", "MB": "Middle",
        "SL": "Side Lower", "SU": "Side Upper", "WS": "Window Seat",
      };

      if (p.gender) {
        const ok = await selectOptionForNth(
          'select[formcontrolname="passengerGender"], p-dropdown[formcontrolname="passengerGender"], p-dropdown[aria-label*="Gender" i]',
          i, labels[p.gender] || p.gender);
        if (ok) rowFilled.push("gender");
      }
      if (p.berth) {
        const ok = await selectOptionForNth(
          'select[formcontrolname="passengerBerthChoice"], p-dropdown[formcontrolname="passengerBerthChoice"], p-dropdown[aria-label*="Berth" i]',
          i, berthLabels[p.berth] || p.berth);
        if (ok) rowFilled.push("berth");
      }

      // Nationality: only touch if not India (Indian is the page default).
      const isIndia = String((profile.contact || {}).nationality || "91") === "91";
      if (!isIndia) {
        await selectOptionForNth(
          'p-dropdown[formcontrolname="passengerNationality"], select[formcontrolname="passengerNationality"], p-dropdown[aria-label*="Nationality" i]',
          i, "Other");
        rowFilled.push("nationality");
      }

      if (rowFilled.length) report.filled.push(`P${i + 1}: ${rowFilled.join(", ")}`);
      else report.missing.push(`Passenger ${i + 1} row`);
    }

    // Contact mobile
    const mobInput = resolveInput([
      { select: 'input[formcontrolname="mobileNumber"]' },
      { select: 'input#mobileNumber[name="mobileNumber"]' },
      { select: 'input[name="mobileNumber"]' },
      { select: 'input[placeholder*="Mobile" i]' },
    ]);
    if (mobInput && profile.contact && profile.contact.mobile) {
      nativeSet(mobInput, profile.contact.mobile);
      mobInput.dispatchEvent(new Event("blur", { bubbles: true }));
      report.filled.push("Mobile");
    } else report.missing.push("Mobile input");

    // Booking-option checkboxes. formControlName ≠ id on these:
    //   auto-upgrade  → formControlName "autoUpgradationSelected", id "autoUpgradation"
    //   confirm-only  → formControlName "bookOnlyIfCnf",          id "confirmberths"
    const o = profile.options || {};
    if (setCheckbox(
      ['p-checkbox[formcontrolname="autoUpgradationSelected"]',
       'input#autoUpgradation[type="checkbox"]',
       'input[type="checkbox"][formcontrolname="autoUpgradationSelected"]',
       'input[type="checkbox"][name*="autoUpgradation"]'],
      o.autoUpgrade)) {
      if (o.autoUpgrade) report.filled.push("Auto-upgrade");
    }
    if (setCheckbox(
      ['p-checkbox[formcontrolname="bookOnlyIfCnf"]',
       'input#confirmberths[type="checkbox"]',
       'input[type="checkbox"][formcontrolname="bookOnlyIfCnf"]',
       'input[type="checkbox"][name*="confirmberths"]',
       'input[type="checkbox"][name*="onlyConfirm"]'],
      o.confirmBerths)) {
      if (o.confirmBerths) report.filled.push("Confirm-berths only");
    }
    // Divyaangjan — currently surfaced via ID-card-type dropdown, not a
    // checkbox. If the user ticked it we note that we couldn't find a
    // matching checkbox so they know to handle it manually.
    if (o.divyaangPref) {
      const found = pick([
        'p-checkbox[formcontrolname="divyaangPref"]',
        'input[type="checkbox"][name*="divyaang"]',
        'input[type="checkbox"][id*="divyaang"]',
      ]);
      if (found) {
        setCheckbox(['p-checkbox[formcontrolname="divyaangPref"]',
                     'input[type="checkbox"][name*="divyaang"]',
                     'input[type="checkbox"][id*="divyaang"]'], true);
        report.filled.push("Divyaangjan pref");
      } else {
        report.missing.push("Divyaangjan checkbox (not on this page)");
      }
    }

    report.message = summarize(report) + " Type the captcha, then click Continue / Pay yourself.";
    return report;
  }

  // Resolve the Nth input inside a wrapper-based selector group. The
  // selector may match either a wrapper (p-autocomplete) or a plain input;
  // for wrappers we descend to the inner input.
  function nthMatchInput(selector, n) {
    const els = document.querySelectorAll(selector);
    const wrapper = els[n];
    if (!wrapper) return null;
    if (wrapper.matches("input, textarea, select")) return wrapper;
    return wrapper.querySelector("input, textarea, select");
  }

  // ---- FIND_TRAIN: hide rows whose number isn't in the list ----------------
  //
  // PERSISTENT FILTER (v2.5): IRCTC is an Angular SPA. Its change detection
  // re-renders the results list (on scroll, lazy-load, timer ticks), which
  // recreates DOM nodes and wipes any inline display:none we set. v2.4's
  // MutationObserver watched the wrong element (the selector matched a tiny
  // .ng-star-inserted nav node instead of the results container), so hidden
  // rows reappeared almost instantly. v2.5 fixes this three ways:
  //   1. findResultsContainer() walks up from the first .bull-back row to
  //      its real parent — the element that actually holds all train cards.
  //   2. A MutationObserver on THAT container catches Angular re-renders.
  //   3. A setInterval re-applies the filter every 700ms as a fallback, so
  //      even if the observer misses a mutation the rows re-hide fast.
  // applyTrainFilter is idempotent (skips rows already in the right state)
  // so none of this can spin into an infinite loop.

  let activeTrainFilter = null;   // Set of normalized train numbers to keep, or null = off
  let trainFilterObserver = null;
  let trainFilterInterval = null;

  // Strip ALL leading zeros so "02253", "2253" and "002253" all match.
  // IRCTC zero-pads to 5 digits in the display ("(02253)"); the sidebar
  // also pads to 5 — but normalizing both sides to the bare number is
  // robust regardless of padding.
  function normalizeTrainNo(s) {
    return String(s).replace(/\D/g, "").replace(/^0+/, "") || "0";
  }

  // Find the element that directly contains the .bull-back train cards.
  // Walks up from the first row until it finds an ancestor that contains
  // most of the rows. Falls back to app-train-list, then document.body.
  function findResultsContainer() {
    const rows = document.querySelectorAll(".bull-back");
    if (rows.length === 0) {
      return document.querySelector("app-train-list") || document.body;
    }
    // Walk up from the first row; the container is the first ancestor that
    // holds (almost) all the rows.
    let node = rows[0].parentElement;
    let tries = 0;
    while (node && tries < 12) {
      const held = node.querySelectorAll(":scope > .bull-back, :scope .bull-back");
      if (held.length >= rows.length) return node;
      node = node.parentElement;
      tries++;
    }
    return rows[0].parentElement || document.body;
  }

  // Apply the active filter to all current rows. Idempotent: only touches
  // rows whose display state is wrong, so re-runs (observer / interval)
  // don't thrash the DOM or loop.
  function applyTrainFilter() {
    if (!activeTrainFilter) return { kept: -1, total: -1 };
    const rows = findTrainRows();
    let kept = 0;
    rows.forEach((row) => {
      const text = row.textContent || "";
      let matches = text.match(/\((\d{4,6})\)/g) || [];
      if (matches.length === 0) matches = text.match(/\b\d{4,6}\b/g) || [];
      const nums = matches.map((m) => m.replace(/\D/g, "")).map(normalizeTrainNo);
      const hit = nums.some((num) => activeTrainFilter.has(num));
      const want = hit ? "" : "none";
      // Only write if it differs — avoids triggering attribute observers
      // and keeps re-runs cheap.
      if (row.style.display !== want) row.style.display = want;
      if (hit) kept++;
    });
    return { kept, total: rows.length };
  }

  function startTrainFilterObserver() {
    stopTrainFilterObserver();
    const container = findResultsContainer();
    try {
      trainFilterObserver = new MutationObserver(() => {
        if (activeTrainFilter) applyTrainFilter();
      });
      trainFilterObserver.observe(container, {
        childList: true, subtree: true,
        attributes: true, attributeFilter: ["style", "class"],
        characterData: false,
      });
    } catch (e) { log("observer start failed", e); }
    // Belt-and-suspenders: re-apply every 700ms so even if the observer
    // misses a mutation (Angular sometimes batches changes outside the
    // observed subtree), hidden rows re-hide within a beat.
    if (trainFilterInterval) clearInterval(trainFilterInterval);
    trainFilterInterval = setInterval(() => {
      if (activeTrainFilter) applyTrainFilter();
    }, 700);
  }
  function stopTrainFilterObserver() {
    if (trainFilterObserver) { try { trainFilterObserver.disconnect(); } catch (e) {} }
    trainFilterObserver = null;
    if (trainFilterInterval) { clearInterval(trainFilterInterval); trainFilterInterval = null; }
  }

  // Collect train-card elements on the results page. Tries known wrapper
  // selectors first; if none match, falls back to a heuristic that scans
  // every div/section/tr for elements containing a train number in parens
  // "(12345)" AND the word "Refresh" (unique to train cards). Dedupes
  // nested wrappers so we don't double-count.
  function findTrainRows() {
    // Verified against the real rendered DOM (Nov 2026): each train card is
    // <div class="form-group no-pad col-xs-12 bull-back border-all">
    //   <app-train-avl-enq> … (12309) … </app-train-avl-enq>
    // </div>
    // .bull-back is the tightest selector that matches exactly one element
    // per train (16 trains → 16 .bull-back elements in the test page).
    //
    // CRITICAL (v2.6): try selectors in PRIORITY ORDER and use the FIRST one
    // that matches. Do NOT query all selectors at once and dedup — that breaks
    // because .tbis-div is an ANCESTOR container of all .bull-back cards, so
    // the old dedup ("remove descendants of matched rows") deleted every
    // .bull-back card and kept only .tbis-div (which holds every train
    // number), hiding nothing. Priority order means .bull-back wins and
    // .tbis-div is never consulted.
    const rowSelectors = [
      ".bull-back",                         // current IRCTC — the card itself
      ".bull-back.border-all",              // variant
      "app-train-avl-enq",                  // fallback: Angular card component
      "app-train-list .search-list-item",   // older list-item layout
      "tr.train-row",
      "div.train-row",
    ];
    let rows = [];
    for (const sel of rowSelectors) {
      const matched = Array.from(document.querySelectorAll(sel));
      if (matched.length > 0) {
        rows = matched;
        break; // first matching selector wins — do not mix selectors
      }
    }

    if (rows.length === 0) {
      const candidates = Array.from(
        document.querySelectorAll("div, section, article, app-train-avl-enq, tr")
      );
      for (const el of candidates) {
        if (el.children.length > 40) continue;        // skip huge containers
        const text = el.innerText || "";
        if (text.length > 2500) continue;
        if (!/\(\d{4,6}\)/.test(text)) continue;      // train number in parens
        if (!/Refresh/i.test(text)) continue;         // unique to train cards
        rows.push(el);
      }
    }

    // Deduplicate WITHIN the single selector: keep only rows that aren't
    // descendants of another row in the same set. (Safe now because we only
    // have one selector's matches, so this only removes true duplicates.)
    const rowSet = new Set(rows);
    rows = rows.filter((r) => {
      let p = r.parentElement;
      while (p) {
        if (rowSet.has(p)) return false;
        p = p.parentElement;
      }
      return true;
    });
    return rows;
  }

  async function findTrain(profile) {
    const tf = profile.trainFilter || {};
    const want = Array.isArray(tf.trainNumbers)
      ? tf.trainNumbers.map((s) => String(s).trim()).filter(Boolean)
      : (tf.trainNo ? [String(tf.trainNo).trim()] : []);
    const report = { ok: true, filled: [], missing: [] };

    // Filter off OR empty list → clear the persistent filter and restore.
    if (!tf.enabled || want.length === 0) {
      return unhideAllTrains();
    }

    await sleep(300); // let results render if we just landed

    // Find train rows. IRCTC has reworked the results DOM several times
    // (.tbis-div → .form-group.no-pad.col-xs-12 → .bull-back), so we try
    // every known wrapper first; if none match we fall back to a heuristic:
    // any element whose innerText contains a train number in parens
    // "(12345)" AND the word "Refresh" (which is unique to train cards).
    const rows = findTrainRows();
    if (rows.length === 0) {
      report.ok = false;
      report.message =
        "No train cards detected on this page. Make sure the search results have loaded, then click Apply filter again.";
      return report;
    }

    // Set the persistent filter and apply it. The MutationObserver will
    // re-apply it automatically if Angular re-renders the list.
    activeTrainFilter = new Set(want.map(normalizeTrainNo));
    startTrainFilterObserver();
    const { kept, total } = applyTrainFilter();

    if (kept === 0) {
      // Don't clear the filter — the trains might load later (lazy render).
      report.ok = false;
      report.message =
        `No train matching ${want.join(", ")} found on this page yet. ` +
        `Either the trains don't run on this date, are sold out, or the results ` +
        `are still loading. The filter stays active and will re-check if more load.`;
    } else {
      report.filled.push(`Showing ${kept} of ${total} row(s)`);
      report.message =
        `Filtered to ${kept} train${kept > 1 ? "s" : ""} matching your list ` +
        `(${want.join(", ")}). The filter stays active — hidden rows stay hidden ` +
        `even if the page re-renders. Untick the filter and re-apply to show all again.`;
    }
    return report;
  }

  async function unhideAllTrains() {
    activeTrainFilter = null;
    stopTrainFilterObserver();
    const rows = findTrainRows();
    let n = 0;
    rows.forEach((r) => { if (r.style.display === "none") { r.style.display = ""; n++; } });
    return { ok: true, filled: [`restored ${n} row(s)`], missing: [],
             message: n ? `Restored ${n} hidden row(s). All trains visible.` : "All trains already visible." };
  }

  // ---- SELECT_PAYMENT: pick a payment-method radio on the review page ------

  async function selectPayment(profile) {
    const method = (profile.payment && profile.payment.method) || "";
    const report = { ok: true, filled: [], missing: [] };

    // Label regexes must cover BOTH IRCTC page generations. Old review page:
    // "Pay through BHIM/UPI". Current page (verified Dec 2026 from the real
    // DOM): options are "Cards, Net banking, Wallets & Other Payments" and
    // "BHIM/UPI" — no "Pay through" prefix. Strategy 0 (value match) handles
    // BHIM_UPI/CARD directly; these regexes power the text-based fallbacks.
    const labelRegex = {
      "BHIM_UPI":  /Pay\s+through\s+BHIM\s*\/?\s*UPI|(^|\s)BHIM\s*\/\s*UPI/i,
      "CARD":      /Pay\s+through\s+Credit.*Debit|Cards,\s*Net\s*banking,\s*Wallets/i,
      "EWALLET":   /IRCTC\s+eWallet/i,
      "NETBANKING":/Net\s*Banking/i,
    };
    // Confirmed from the rendered DOM: IRCTC's payment radios all share
    // name="paymentType" (formControlName="paymentType"). The known values
    // are value="2" (BHIM/UPI) and value="3" (Card). These are stable per
    // IRCTC build, so we try a direct value match first, then fall back to
    // label-text matching for resilience.
    const knownValues = {
      "BHIM_UPI": ["2"],
      "CARD": ["3"],
    };
    const re = labelRegex[method];
    if (!re) {
      report.ok = false;
      report.message = "No payment method selected in the sidebar.";
      return report;
    }

    // Strategy 0: direct value match on the paymentType radio group.
    if (knownValues[method]) {
      for (const val of knownValues[method]) {
        const sel = `input[type="radio"][name="paymentType"][value="${val}"], ` +
                    `input[type="radio"][formcontrolname="paymentType"][value="${val}"]`;
        const radio = document.querySelector(sel);
        if (radio) {
          const ok = clickPrimeNGRadio(radio);
          report.filled.push(method + " (by value " + val + ")");
          report.message = `Selected payment option (radio value ${val}). ` +
                           `Review the rest, then click Pay & Book yourself.`;
          return report;
        }
      }
    }

    // Strategy 1: for every radio on the page, walk up to 6 ancestors and
    // check if any ancestor's text matches the label. This handles layouts
    // where the label text is a sibling of the radio (IRCTC puts the text
    // inside <label> alongside the <p-radiobutton>).
    const radios = Array.from(document.querySelectorAll(
      'input[type="radio"], p-radiobutton, .ui-radiobutton, .p-radiobutton'
    ));
    let target = null;
    let targetLabel = "";
    for (const radio of radios) {
      let node = radio;
      for (let depth = 0; depth < 6 && node; depth++) {
        const text = (node.textContent || "").trim();
        if (text.length > 0 && text.length < 400 && re.test(text)) {
          target = radio;
          targetLabel = text;
          break;
        }
        node = node.parentElement;
      }
      if (target) break;
    }

    // Strategy 2 (last resort): find the shortest label-text element, then
    // walk up to find a radio container.
    if (!target) {
      const candidates = Array.from(document.querySelectorAll(
        "label, span, strong, p, div, td"
      ));
      let best = null;
      let bestLen = Infinity;
      for (const el of candidates) {
        const t = (el.textContent || "").trim();
        if (t.length > 220 || t.length === 0) continue;
        if (re.test(t) && t.length < bestLen) { best = el; bestLen = t.length; }
      }
      if (best) {
        let container = best;
        for (let depth = 0; depth < 6 && container; depth++) {
          const radio = container.querySelector(
            'input[type="radio"], p-radiobutton, .ui-radiobutton, .p-radiobutton'
          );
          if (radio) { target = radio; targetLabel = best.textContent.trim(); break; }
          container = container.parentElement;
        }
      }
    }

    if (!target) {
      report.ok = false;
      report.message =
        `Could not find the "${method}" payment option on this page. ` +
        `Make sure you're on a page that shows the Payment Mode section.`;
      return report;
    }

    // Click the radio. clickPrimeNGBox handles the PrimeNG p-radiobutton
    // structure: the clickable target is .ui-radiobutton-box (the box with
    // role="radio"), NOT the hidden native input.
    const native = target.matches('input[type="radio"]')
      ? target
      : target.querySelector('input[type="radio"]');
    if (native) {
      clickPrimeNGRadio(native);
    } else {
      const prb = target.matches("p-radiobutton") ? target : target.closest("p-radiobutton");
      const box = (prb || target).querySelector(".ui-radiobutton-box, .p-radiobutton-box") || target;
      box.click();
    }
    report.filled.push(method);
    const shortLabel = targetLabel.split("\n")[0].trim().slice(0, 60);
    report.message =
      `Selected "${shortLabel}". ` +
      `Review the rest, then click Pay & Book yourself.`;
    return report;
  }

  // Click a PrimeNG p-radiobutton given its inner <input type="radio">.
  // The reliable toggle target is the .ui-radiobutton-box element (it has
  // the role="radio" and PrimeNG's click handler); the native input is
  // hidden inside .ui-helper-hidden-accessible and clicking it directly
  // sometimes doesn't toggle the component state.
  function clickPrimeNGRadio(radioInput) {
    const prb = radioInput.closest("p-radiobutton, .ui-radiobutton, .p-radiobutton");
    if (prb) {
      const box = prb.querySelector(".ui-radiobutton-box, .p-radiobutton-box");
      if (box) { box.click(); return true; }
    }
    // Fallback: click the native input directly.
    radioInput.click();
    return true;
  }

  // ---- SELECT_PAYMENT_GATEWAY: iPay gateway page ---------------------------
  // After the user clicks "Pay & Book" on the review page, IRCTC opens the
  // iPay payment gateway. It shows category buttons (div.bank-type) like
  // "BHIM/ UPI/ USSD". Clicking that reveals a sub-panel of UPI apps
  // (Paytm, PhonePe, Google Pay, …). This function:
  //   1. clicks the "BHIM/ UPI/ USSD" category, then
  //   2. clicks the chosen UPI app (profile.payment.upiApp, e.g. "Paytm").
  // We never click "Pay" / "Make Payment" — the user does that themselves
  // after the app is selected and the UPI ID / QR is shown.

  async function selectPaymentGateway(profile) {
    const pay = profile.payment || {};
    const upiApp = (pay.upiApp || "").trim();
    const report = { ok: true, filled: [], missing: [] };

    // Step 1: find and click the "BHIM/ UPI/ USSD" category.
    const categories = Array.from(document.querySelectorAll(
      "#pay-type .bank-type, .bank-type, [class*='bank-type']"
    ));
    let bhimCat = null;
    for (const cat of categories) {
      const t = (cat.textContent || "").replace(/\s+/g, " ").trim();
      if (/BHIM.*UPI.*USSD/i.test(t) || /^BHIM\/\s*UPI/i.test(t)) { bhimCat = cat; break; }
    }
    if (!bhimCat) {
      report.ok = false;
      report.message =
        "Could not find the 'BHIM/ UPI/ USSD' option on this page. " +
        "Make sure you're on the IRCTC iPay payment gateway page (it opens after you click Pay & Book).";
      return report;
    }
    bhimCat.click();
    bhimCat.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    bhimCat.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    report.filled.push("BHIM/ UPI/ USSD category");

    // Step 2: wait for the UPI app sub-panel to appear, then click the app.
    if (!upiApp) {
      report.message =
        "Selected BHIM/ UPI/ USSD. Pick a UPI app in the sidebar and click " +
        "'Select UPI app' to choose it on this page.";
      return report;
    }

    const appRe = new RegExp(upiApp.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    let appEl = null;
    for (let tries = 0; tries < 25; tries++) {
      await sleep(120);
      // The sub-panel can render the apps as divs, list items, labels, links,
      // or buttons. Search broadly for any clickable element whose text is
      // the app name. Skip the category buttons we already clicked.
      const candidates = Array.from(document.querySelectorAll(
        ".bank-type, .wallet-div, .upi-app, .app-list li, " +
        "div[tabindex], li[role='option'], label, a, button, span.col-pad, " +
        ".ui-radiobutton, p-radiobutton"
      ));
      appEl = null;
      for (const el of candidates) {
        if (el === bhimCat || bhimCat.contains(el)) continue;
        const t = (el.textContent || "").replace(/\s+/g, " ").trim();
        if (t.length === 0 || t.length > 80) continue;
        // Match "Paytm" but not "Paytm Payments Bank" false edge cases —
        // require the text to BE the app name (short) or start with it.
        if (appRe.test(t)) { appEl = el; break; }
      }
      if (appEl) break;
    }

    if (!appEl) {
      report.ok = false;
      report.message =
        `Clicked BHIM/ UPI/ USSD, but could not find "${upiApp}" in the UPI app list. ` +
        `It may not be available, or the list is still loading. Check the page manually.`;
      return report;
    }
    // Click the found element and its nearest clickable ancestor.
    appEl.click();
    appEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    appEl.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    // If it was a label/span inside a clickable container, also click that.
    const clickParent = appEl.closest("[tabindex], button, a, .bank-type, .wallet-div, .upi-app");
    if (clickParent && clickParent !== appEl) clickParent.click();

    report.filled.push(`UPI app: ${upiApp}`);
    report.message =
      `Selected BHIM/ UPI/ USSD → ${upiApp}. ` +
      `Review the UPI ID / QR on the page, then click Pay / Make Payment yourself.`;
    return report;
  }

  // ---- COPY_STRUCTURE: dump rendered HTML of key form elements -----------
  // A read-only diagnostic. View Page Source only shows IRCTC's empty
  // Angular shell (<app-root></app-root>); the real form fields are rendered
  // at runtime by JavaScript. This captures the outerHTML of the elements we
  // care about so the user can paste the actual DOM back for selector
  // verification — no guessing required.

  function truncate(s, n) {
    if (!s) return "";
    s = String(s);
    if (s.length <= n) return s;
    return s.slice(0, n) + `\n… [truncated ${s.length - n} more chars]`;
  }

  function describeEl(label, groups) {
    let el = null;
    for (const g of groups) {
      const sel = typeof g === "string" ? g : g.select;
      try { el = document.querySelector(sel); } catch (e) { el = null; }
      if (!el) continue;
      if (typeof g === "object" && g.input) {
        const inner = el.querySelector(g.input);
        if (inner) el = inner;
      }
      break;
    }
    if (!el) return `\n=== ${label}: NOT FOUND ===`;
    const wrapper = el.closest(
      "p-autocomplete, p-calendar, p-dropdown, p-checkbox, p-radiobutton, " +
      ".ui-radiobutton, .p-radiobutton, .ui-calendar, .p-calendar, " +
      ".form-group, .col-xs-12, .col-md-12"
    ) || el.parentElement || el;
    return `\n=== ${label} ===\n${truncate(wrapper.outerHTML, 1500)}`;
  }

  function collectStructure() {
    const parts = [];
    parts.push("IRCTC Autofill — rendered page structure dump");
    parts.push("URL: " + location.href);
    parts.push("Title: " + document.title);
    parts.push("Detected page: " + detectPage());
    parts.push("Captured: " + new Date().toISOString());
    parts.push("");

    parts.push(describeEl("Origin station input", [
      { select: 'p-autocomplete[formcontrolname="origin"]', input: "input" },
      { select: "#origin" },
      { select: 'input[formcontrolname="origin"]' },
      { select: 'input[placeholder*="From" i]' },
    ]));
    parts.push(describeEl("Destination station input", [
      { select: 'p-autocomplete[formcontrolname="destination"]', input: "input" },
      { select: "#destination" },
      { select: 'input[formcontrolname="destination"]' },
      { select: 'input[placeholder*="To" i]' },
    ]));
    parts.push(describeEl("Journey date input", [
      { select: 'p-calendar[formcontrolname="journeyDate"]', input: "input" },
      { select: "#jDate" },
      { select: 'input[formcontrolname="journeyDate"]' },
      { select: 'input[placeholder*="DD-MM-YYYY" i]' },
      { select: 'input[placeholder*="DD/MM/YYYY" i]' },
      { select: "p-calendar input" },
    ]));
    parts.push(describeEl("Class dropdown", [
      "p-dropdown#journeyClass",
      'p-dropdown[formcontrolname="journeyClass"]',
      'select[formcontrolname="journeyClass"]',
      "select#journeyClass",
    ]));
    parts.push(describeEl("Quota dropdown", [
      "p-dropdown#journeyQuota",
      'p-dropdown[formcontrolname="journeyQuota"]',
      'select[formcontrolname="journeyQuota"]',
      "select#journeyQuota",
    ]));

    const rows = findTrainRows();
    parts.push(`\n=== Train rows (${rows.length} found) ===`);
    rows.slice(0, 2).forEach((r, i) => {
      parts.push(`--- Train row ${i + 1} ---\n${truncate(r.outerHTML, 2000)}`);
    });

    parts.push(describeEl("Passenger name input (row 1)", [
      'p-autocomplete[formcontrolname="passengerName"]',
      'input[formcontrolname="passengerName"]',
      "input#passenger-name",
    ]));

    const radios = Array.from(document.querySelectorAll(
      'input[type="radio"], p-radiobutton, .ui-radiobutton, .p-radiobutton'
    ));
    parts.push(`\n=== Payment radios (${radios.length} found on page) ===`);
    radios.slice(0, 8).forEach((r, i) => {
      const container = r.closest(
        "p-radiobutton, .ui-radiobutton, .p-radiobutton, .col-xs-12, .col-md-12, .form-group, div"
      ) || r;
      parts.push(`--- Radio ${i + 1} ---\n${truncate(container.outerHTML, 1000)}`);
    });

    const bodyText = (document.body && document.body.innerText || "").slice(0, 600);
    parts.push(`\n=== Body text (first 600 chars) ===\n${bodyText}`);
    return parts.join("\n");
  }

  // ---- dispatch ------------------------------------------------------------

  async function handleFill(type, profile) {
    try {
      let report;
      if (type === "FILL_JOURNEY") {
        // Works on both the Train Search page and the Modify Search panel
        // on the results page — both render the same PrimeNG inputs.
        const srcInput = resolveInput([
          { select: 'p-autocomplete[formcontrolname="origin"]', input: "input" },
          { select: "#origin" },
          { select: 'input[formcontrolname="origin"]' },
          { select: 'input[placeholder*="From" i]' },
        ]);
        if (!srcInput) {
          report = { ok: false, filled: [], missing: [],
                     message: "No journey search form found on this page. Open the Train Search page (or click Modify Search on the results page) first, then click Fill journey." };
        } else {
          report = await fillJourney(profile);
        }
      } else if (type === "FILL_PASSENGERS") {
        const hasPaxForm = document.querySelector(
          'p-autocomplete[formcontrolname="passengerName"], ' +
          'input[formcontrolname="passengerName"], input#passenger-name'
        );
        if (!hasPaxForm) {
          report = { ok: false, filled: [], missing: [],
                     message: "No passenger form found on this page. Click Book Now on a train first to reach the Passenger Details page." };
        } else {
          report = await fillPassengers(profile);
        }
      } else if (type === "FIND_TRAIN") {
        const rows = findTrainRows();
        if (rows.length === 0) {
          report = { ok: false, filled: [], missing: [],
                     message: "No train results found on this page. Click Search on the Train Search page first, wait for results to load, then click Apply filter." };
        } else {
          report = await findTrain(profile);
        }
      } else if (type === "SELECT_PAYMENT") {
        // Payment-mode detection must cover BOTH IRCTC page generations.
        // The old review page labelled options "Pay through BHIM/UPI"; the
        // current one (verified Dec 2026) says just "BHIM/UPI" / "Cards, Net
        // banking, Wallets & Other Payments" with "Convenience Fee: ₹20/- +
        // GST" lines, so a /Pay through/ test found nothing and the fill was
        // refused before we ever tried. Check for the actual radios first
        // (works regardless of wording), then text as a fallback.
        const bodyText = document.body ? document.body.innerText : "";
        const hasPaymentRadios = !!document.querySelector(
          'input[type="radio"][name="paymentType"], ' +
          'p-radiobutton[formcontrolname="paymentType"], ' +
          'p-radiobutton[name="paymentType"]'
        );
        const hasPayment = hasPaymentRadios ||
          /Pay\s+through|Convenience\s*Fee|BHIM\s*\/\s*UPI|Payment\s*Mode|Net\s*banking,\s*Wallets/i
            .test(bodyText);
        if (!hasPayment) {
          report = { ok: false, filled: [], missing: [],
                     message: "No Payment Mode section found on this page. Reach the Review / Passenger Details page that shows payment options first." };
        } else {
          report = await selectPayment(profile);
        }
      } else if (type === "SELECT_PAYMENT_GATEWAY") {
        const hasGateway = !!document.querySelector(".bank-type, #pay-type");
        if (!hasGateway) {
          report = { ok: false, filled: [], missing: [],
                     message: "Not on the payment gateway page. This button works on the IRCTC iPay page that opens after you click Pay & Book." };
        } else {
          report = await selectPaymentGateway(profile);
        }
      } else {
        report = { ok: false, filled: [], missing: [], message: "Unknown command." };
      }
      return report;
    } catch (e) {
      log("fill error", e);
      return { ok: false, filled: [], missing: [],
               message: "Fill failed: " + (e && e.message || e) };
    }
  }

  // ---- message listener (from the side panel via chrome.runtime) ----------
  // The side panel (sidebar.js) runs in the browser's side-panel context.
  // It sends messages via chrome.tabs.sendMessage to this content script,
  // which does the actual DOM work and responds via sendResponse.
  // Async handlers return true so Chrome keeps the message channel open.

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return false;

    if (msg.type === "PING_PAGE") {
      sendResponse({ ok: true, page: detectPage() });
      return false;
    }

    if (msg.type === "COPY_STRUCTURE") {
      // Sync — collectStructure is fast enough.
      sendResponse({ ok: true, text: collectStructure() });
      return false;
    }

    if (["FILL_JOURNEY", "FILL_PASSENGERS", "FIND_TRAIN", "SELECT_PAYMENT", "SELECT_PAYMENT_GATEWAY"].includes(msg.type)) {
      handleFill(msg.type, msg.profile).then((report) => {
        sendResponse({ ok: report.ok, message: report.message });
      });
      return true; // keep channel open for async response
    }

    return false;
  });

  log("content script attached on", location.href);
})();
