# IRCTC Tatkal Autofill (v2.6.3 — BHIM/UPI selection works on the new page)

A Chrome extension that fills IRCTC passenger and journey forms with one click.
v2.6.3 fixes payment-method selection on IRCTC's current Review page: the
extension refused to act because its page check looked for the old "Pay
through" wording, which the new page ("BHIM/UPI" / "Cards, Net banking,
Wallets & Other Payments") doesn't contain.
are tried in priority order and the first match wins.
The panel stays open across tabs (v2.3 Side Panel API).
then switch between IRCTC tabs freely; the panel follows you and fills
whichever tab is active. Whatever you type is auto-saved to
`chrome.storage.local` and survives panel close / page refresh / browser
restart.

You stay logged in, you solve the CAPTCHA, you click Book and pay yourself.
The extension only writes saved values into form fields — it never submits,
never touches the CAPTCHA, never reads your password, never automates payment.

> Designed to pair with the Tatkal Telegram monitor in `../tatkal-kit/`.
> The monitor pings you at 09:55; you open IRCTC, click the toolbar icon to
> open the sidebar, click the relevant Fill button, type the captcha, click
> Book, pay.

---

## What changed in v2.6.3

- **BHIM/UPI (and Cards) now selectable on the current IRCTC Review page.**
  Root cause found in `content.js`'s message router: before running payment
  selection it checked `/Pay\s+through/i` against the page text, and that
  wording only exists on the OLD review page. IRCTC's current page (verified
  from the real DOM, Dec 2026) shows the two options as "Cards, Net banking,
  Wallets & Other Payments — Convenience Fee: ₹30/- + GST" and "BHIM/UPI —
  Convenience Fee: ₹20/- + GST", with no "Pay through" anywhere — so the fill
  was refused with "No Payment Mode section found…" before the click was ever
  attempted. The check now looks for the actual `paymentType` radios first
  (works regardless of wording) and falls back to text matching for both
  page generations. The label fallback regexes inside `selectPayment` were
  also updated ("BHIM/UPI", "Cards, Net banking, Wallets…") alongside the
  old "Pay through …" forms. Value mapping confirmed from the DOM:
  `paymentType value="2"` = BHIM/UPI (₹20), `value="3"` = Cards (₹30).
  Verified end-to-end in a real browser with a faithful PrimeNG RadioButton
  mock on the actual page HTML: old check fails (the bug), new check passes,
  the `ui-radiobutton-box` of the BHIM/UPI radio is clicked, `aria-checked`
  flips to true, the native input checks, Cards deselects and the reactive-
  form model lands on "2".

## What changed in v2.6.2

- **Bigger, easier-to-click buttons.** Every clickable button was enlarged so
  it's a more comfortable target, especially on a narrow side panel. The
  collapsed-section Fill pills (the small ones you click most) nearly doubled
  in height — 17px → 28px — with a larger 12.5px label. Primary, secondary and
  ghost buttons now have a `min-height: 42px` (was ~37px) and a 14px label
  (was 13px). Icon buttons grew 34px → 38px with a 20px glyph, and mini
  buttons 5/10px padding → 7/12px. Verified in a real browser at 380px panel
  width: no horizontal overflow, all buttons render at the new sizes.

## What changed in v2.6.1

- **No more notification jiggle.** When a fill action showed a status banner
  ("Filled 2 of 3 passenger fields…"), the banner pushed the whole panel down
  while it was visible and let everything snap back up when it faded after 6
  seconds. Hovering between Fill buttons felt like the buttons were bouncing
  up and down. The bar used `display: none` when hidden, which removed it from
  the layout entirely. v2.6.1 turns it into a **fixed 34px strip that is always
  in the layout**: when there's nothing to say it uses `visibility: hidden`
  (keeps the box, hides the content) instead of `display: none`, and
  `line-height: 1.2` is pinned so the bar is exactly 34px whether a message is
  showing or not. Verified in a real browser: the element below the status bar
  stays at 90.2px in all three states (hidden → shown → hidden) — **0.0px shift.**
  Notifications still appear and still fade; they just no longer move anything.

## What changed in v2.6

- **Train filter — the real fix.** v2.5's hiding mechanism was correct (a browser
  test against your actual results page confirmed `display:none` on `.bull-back`
  hides the card perfectly), but `findTrainRows()` was returning the **wrong
  elements**. The selector list queried `.bull-back` **and** `.tbis-div` at the
  same time, then deduped by removing any row that was a descendant of another
  matched row. The problem: `.tbis-div` is the **ancestor container** that wraps
  all 16 `.bull-back` cards. So the dedup deleted every card and kept only
  `.tbis-div` — which contains every train number including yours, so it was
  "kept", and nothing got hidden. You saw "Filtered to 1 train" but all 16
  trains stayed visible. v2.6 tries selectors in **priority order** and uses
  the **first one that matches** (`.bull-back` wins, 16 cards, `.tbis-div` is
  never consulted). Verified in a real browser: 16 rows found, 15 hidden, only
  your train visible, `body.innerText` contains just your train number.

## What changed in v2.5

- **Fill button on collapsed headers** — every section header now has a small
  blue "Fill" pill button on the right that appears **only when the section is
  collapsed**. Click it to trigger that section's fill action without expanding.
  Collapse the sections you've filled in, then click Fill on each collapsed
  header to go column-by-column with zero clutter.
- **Train filter — properly fixed.** v2.4's MutationObserver watched the wrong
  element (the selector `.ng-star-inserted` matched a tiny nav node, not the
  results container), so hidden rows reappeared the moment Angular re-rendered.
  v2.5's `findResultsContainer()` walks up from the first `.bull-back` row to
  its real parent — the element that actually holds all 48 train cards — and
  observes THAT. Plus a `setInterval` re-applies the filter every 700ms as a
  fallback, and `applyTrainFilter` is now idempotent (skips rows already in
  the right state) so none of this loops. Also normalises train numbers by
  stripping ALL leading zeros, so a user-entered `2253` matches IRCTC's
  zero-padded display `(02253)`.
- **Payment method moved into Passenger Details** — the "Pay through BHIM/UPI"
  dropdown and "Select on Review Page" button now live inside the Passenger
  Details section (the payment radio appears on the passenger page too). The
  UPI gateway step is its own section ("UPI Payment Gateway"). Clicking the
  Passenger section's Fill (main or collapsed) fills passengers AND selects
  the payment method in one go.
- **Passenger name 3–16 chars** — IRCTC rejects names shorter than 3 or longer
  than 16 characters. The name input now has `minlength="3" maxlength="16"` and
  a validation check that warns before sending an invalid name.

## What changed in v2.4

- **Collapsible sections** — the panel is now four cards you can collapse with
  an arrow toggle: **Journey Details**, **Train Number Filter**, **Passenger
  Details**, **Payment Method**. Collapse the ones you're done with to reduce
  clutter; the state is saved and restored across panel reopens. Each section
  has its own Fill button + a "works on the … page" hint so you know which
  page to be on.
- **Two-step UPI payment** — the Payment section now has two buttons:
  1. **Select on Review Page** — picks the "Pay through BHIM/UPI" radio on the
     review page (the existing `SELECT_PAYMENT`).
  2. **Select UPI App on Gateway** — new `SELECT_PAYMENT_GATEWAY`: on the IRCTC
     iPay gateway page (which opens after you click Pay & Book), clicks the
     "BHIM/ UPI/ USSD" category, then clicks your chosen UPI app (Paytm,
     PhonePe, Google Pay, etc.). Never clicks Pay/Make Payment — you do that.
- **Train filter now actually persists** — the root cause of "not working" was
  Angular re-rendering the results list and wiping `display:none`. v2.4 stores
  the active filter and re-applies it via a `MutationObserver` that fires on
  every DOM change in the results container. Hidden rows stay hidden even when
  the page re-renders, scrolls, or lazy-loads more trains.
- **Station filling made robust** — `pickAutocomplete` now polls for ~2.25s
  per attempt (was 0.9s), matches by station name AND code, and does a full
  clear-and-retype retry if the first pass doesn't stick. Fixes the
  intermittent "station box not working on the results page".
- **Complete CSS redesign** — new design system: railway-blue accent, card
  layout with subtle shadows, three-tier button hierarchy (primary filled /
  secondary outlined / ghost), animated arrow toggles, styled form controls
  with focus rings, pill-shaped train-number chips, bordered passenger
  sub-cards. System font stack. Optimised for 320–400px panel width.

## What changed in v2.3

- **Panel stays open across tabs (the big one)** — migrated from a per-tab
  injected iframe to Chrome's **Side Panel API** (Chrome 114+). The panel is
  now a browser-chrome-level panel that persists when you switch tabs. Open it
  once by clicking the toolbar icon; switch between IRCTC tabs and the panel
  follows the active tab, re-detecting the page type on each switch. If the
  active tab isn't IRCTC, the panel shows "Open an IRCTC tab to use the fill
  buttons" instead of erroring. The old close button is gone — Chrome's side
  panel has its own close (X) control.
- **Selectors verified against the real rendered DOM** — the user sent the
  actual runtime HTML of three IRCTC pages (search, results, review). Every
  selector is now confirmed against the real DOM, not guessed:
  - **Date**: the `<p-calendar>` element has `dateformat="dd/mm/yy"` (2-digit
    year, slashes). v2.2 tried `dd-mm-yyyy` first, which PrimeNG rejected. v2.3
    sends `dd/mm/yy` (e.g. `20/11/26`) first and checks both the input value
    and the `<p-calendar>` wrapper's `ng-valid` class (the class lives on the
    wrapper, not the inner `<input>` — v2.2 checked the wrong element).
  - **Payment radio**: confirmed `<p-radiobutton formcontrolname="paymentType"
    name="paymentType">` with `<input type="radio" value="2">` for BHIM/UPI and
    `value="3"` for Card. v2.3 tries a direct value match first
    (`input[name="paymentType"][value="2"]`), then falls back to label-text
    matching. The click now targets `.ui-radiobutton-box` (PrimeNG's actual
    toggle, `role="radio"`) instead of the hidden native input.
  - **Train rows**: confirmed each train is wrapped in
    `<div class="form-group no-pad col-xs-12 bull-back border-all">` containing
    `<app-train-avl-enq>`. The selector `.bull-back` matches exactly 48
    elements on the test results page (48 trains). The parens-anchored train
    number regex `\((\d{4,6})\)` extracts all 48 numbers with **zero false
    positives** — the old bare-digit regex had 12 false positives from Akamai
    analytics scripts (IDs like `822482`, `35329`, `59502`) embedded in the
    page HTML.
- **Tightened train row selectors** — removed the overly generic
  `.form-group.no-pad.col-xs-12` (which could match non-train rows) in favour
  of `.bull-back` and `.bull-back.border-all` (the exact confirmed classes).

## What changed in v2.2


- **Date filling fixed on every page** — PrimeNG's p-calendar is strict about
  the parse format and IRCTC displays it differently on different pages
  (`dd-mm-yyyy` on the search form, `dd/mm/yyyy` on the results summary). v2.1
  only tried `dd-mm-yyyy`, which PrimeNG silently rejected. v2.2 tries five
  formats via the native prototype setter and checks Angular's `ng-valid` class
  after each; if none stick, it opens the calendar popup, navigates to the
  target month/year with the next/prev buttons, and clicks the actual day cell.
- **Train filter no longer hides the wrong rows** — v2.1's row-number regex
  `\d{4,6}` matched false positives like `2308` (from concatenated times
  `08:2308:30` in the row text), so it sometimes hid the row you wanted. v2.2
  anchors on the parens form IRCTC actually uses — `(19702)` — and only falls
  back to bare digits if no parens form is found. Row detection itself is also
  more robust: if none of the known wrapper selectors (`.bull-back`,
  `app-train-avl-enq`, etc.) match, it scans every `div`/`section`/`tr` for
  elements containing a `(NNNNN)` pattern **and** the word "Refresh" (unique to
  train cards), then dedupes nested wrappers.
- **Fill Journey now works on the results page too** — the Modify Search panel
  at the top of the results page renders the same PrimeNG station / date /
  class / quota inputs as the search page, so the same Fill Journey button
  works on both. v2.1 blocked it with a "wrong page" error; v2.2 checks whether
  the journey inputs actually exist on the page (capability check) instead of
  gating on the URL.
- **Payment radio selection is more reliable** — v2.1 walked UP from the label
  text to find a radio, which failed when the label and radio were in separate
  sibling branches. v2.2 walks the other direction: for every radio on the
  page, it walks UP to 6 ancestors and checks whether any ancestor's text
  matches the target label (e.g. `Pay through BHIM/UPI`). This works whether
  the radio is inside the label, beside it, or in a shared parent container.
  IRCTC's current layout puts passenger details and payment options on the
  **same page**, so the detection now treats "page has Pay through text" as
  the signal, not "URL says /review".

## What changed in v2.1

- **Bigger, fresher station list** — 10,733 stations (up from 4,868), compiled
  from the IamYVJ/Indian_Railway_Stations_JSON source (MIT-licensed, merged
  from erail.in + etrain.info). Station names + cities. If a station exists
  today, it's almost certainly in the list.
- **City-aware station search** — type "Mumbai" and you get back matches for
  every station in Mumbai (BCT, LTT, etc.), not just one. The blue badge
  shows the resolved code in real time.
- **Train filter is now a list** — section 2 of the sidebar lets you add and
  remove multiple train numbers as chips (`12951`, `12259`, …). Tick "Only
  show trains in my list" and click Apply on the results page — every row
  whose number isn't in your list gets hidden. Untick + re-apply to restore.
- **Passenger name filling fixed** — IRCTC's nget site uses **PrimeNG**, not
  Angular Material. The passenger name input is a `p-autocomplete` wrapper
  around an inner `<input>`; v2 was selecting the wrapper and getting
  nowhere. v2.1 targets the inner input directly and uses the native
  prototype setter so Angular's reactive form actually accepts the value.
- **Pay through BHIM/UPI** — new section 4 in the sidebar. Pick a payment
  method (BHIM/UPI / Card / eWallet / Net Banking / don't touch) and click
  **Select this on the review page →**. The extension scans the review page
  for the matching label text and ticks the corresponding PrimeNG radio.
  You still click **Pay & Book** yourself.
- **Stabilized CSS** — the sidebar is a strict 340px column with a flex
  layout: fixed header, fixed footer, scrolling middle. Inputs, badges,
  passenger rows, and train chips all stay inside the column; nothing
  overflows horizontally.

## What it does NOT do (by design)

- ❌ Does not click **Search** for you.
- ❌ Does not click **Book Now** on a train.
- ❌ Does not solve or fill the **CAPTCHA**.
- ❌ Does not click **Continue** or **Pay & Book** or finalise the booking.
- ❌ Does not read, store, or transmit your IRCTC password or session.
- ❌ Does not poll IRCTC APIs or make automated requests.

The Pay button on the review page **selects** the BHIM/UPI radio for you —
it does NOT click Pay & Book. You click that yourself after reviewing the
summary.

---

## Install

1. Unzip the folder somewhere permanent (e.g. `C:\Users\prakh\IRCTC-Autofill\`).
2. Open `chrome://extensions` (or `edge://extensions`, `brave://extensions`).
3. Turn on **Developer mode** (top-right toggle).
4. Click **Load unpacked** and pick the unzipped `irctc-autofill-extension`
   folder (the one containing `manifest.json`).
5. The icon (blue square with a white T) appears in your toolbar. Pin it.

**Upgrading from v2.0**: in `chrome://extensions`, click the extension's
**Reload** button (circular arrow). Your saved profile is preserved because
it's stored in `chrome.storage.local`, not in the extension package. If you
previously saved a single train number (v2.0 format), it's automatically
migrated into the new train list on first load.

**Upgrading from v1**: remove the old unpacked extension first, then load
the new folder.

---

## First-time setup

1. Open `https://www.irctc.co.in/nget/train-search` and log in.
2. Click the toolbar icon. The sidebar slides in from the right.
3. **Journey**: type the from/to station names — pick from the dropdown that
   appears. You can also type a city name (e.g. "Mumbai") and the resolver
   picks the first station in that city. The blue badge confirms the
   resolved code. Pick a date from the date picker. Choose class and quota.
4. **Train filter** (optional): tick "Only show trains in my list", then add
   train numbers as chips (`12951`, `12259`).
5. **Passengers**: click **+ Add passenger** for each traveller; fill name,
   age, gender, berth preference. Add your mobile number. Tick booking
   options if you want them.
6. **Payment method**: pick "Pay through BHIM/UPI" (or whichever you prefer).
7. Everything saves automatically. Click **Export** for a JSON backup.

---

## Tatkal-day runbook

1. **09:55 IST** — your Telegram monitor pings you. Open IRCTC, log in, go to
   Train Search.
2. Click the toolbar icon to open the sidebar.
3. On the **Train Search** page, click **Fill journey on this page →**.
   From / to / date / class / quota get filled, station autocomplete
   suggestions get clicked. Review, then click **Search** yourself.
4. When the results list loads, optionally click **Apply filter on results
   page →** to hide everything except the trains in your list.
5. Find your train (now the only one visible if you filtered), click
   **Book Now** yourself.
6. On the **Passenger Details** page, click **Fill passengers on this
   page →**. All passenger rows + mobile + options get filled.
7. Type the **CAPTCHA**. Click **Continue** yourself.
8. On the **Review Journey** page, click **Select this on the review
   page →** to tick the BHIM/UPI radio (or whichever method you picked).
9. Review the summary, then click **Pay & Book** yourself.

The remaining hand steps (captcha, click Search, click Book, click Continue,
click Pay & Book) are the ones that require a human by design and cannot be
skipped.

---

## Why v2.0's passenger-name fill was broken (technical note)

IRCTC's nget site is built on **PrimeNG**, not Angular Material. There are
no `mat-select`, `mat-checkbox`, `mat-autocomplete` elements anywhere on the
page — every component is a PrimeNG `p-dropdown`, `p-checkbox`,
`p-autocomplete`, or `p-radiobutton`. v2.0's selectors targeted the Material
variants and found nothing.

Worse, the passenger-name `formcontrolname="passengerName"` attribute lives
on the **wrapper** `<p-autocomplete>` element, not on the inner `<input>`.
So `input[formcontrolname="passengerName"]` matched nothing. v2.1 uses
`p-autocomplete[formcontrolname="passengerName"] input` to descend into the
wrapper and grab the actual input.

Finally, Angular reactive forms ignore direct `el.value = x` assignments
because Angular overrides the value property on the element. v2.1 uses the
**native prototype setter** (`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,
"value").set`) to bypass the override, then dispatches `input` + `change`
events so Angular's FormControl picks up the new value.

---

## If IRCTC changes their page and a field stops filling

IRCTC's site is an Angular SPA and the DOM changes between releases. The
content script uses multiple selector fallbacks per field, so most changes
are absorbed automatically. If a specific field stops filling:

1. On the IRCTC page, right-click the field → **Inspect**.
2. Note the element's `formcontrolname`, `id`, or `name` attribute. If it's
   a PrimeNG wrapper, look for the inner `<input>` and its selectors.
3. Open `content.js` in a text editor.
4. Find the matching fill block (search for `passengerName`, `journeyDate`,
   `mobileNumber`, etc.) and add your new selector to the front of the
   relevant list.
5. Save. Go to `chrome://extensions` → click the extension's **Reload**
   button (the circular arrow).
6. Refresh the IRCTC tab and try the Fill button again.

The fill report in the sidebar tells you which fields succeeded and which it
could not find, so you know where to look.

For the train filter: IRCTC has reworked the results-list DOM at least three
times (`.tbis-div` → `.form-group.no-pad.col-xs-12` → `.bull-back`). v2.1
tries every known wrapper and falls back to "any table row containing a
5-digit number". If hiding rows stops working, open DevTools on the results
page, find the wrapper element for one train row, grab a class or attribute
that's unique to rows, and add it to the `rowSelectors` list inside
`findTrain()`.

For the payment radio: there is no stable selector for the BHIM/UPI option —
it's identified by label text. If IRCTC renames the label, update the
`labelRegex` map in `selectPayment()`.

---

## Files

| File | Purpose |
| --- | --- |
| `manifest.json` | MV3 manifest. No popup; toolbar click → background message. |
| `background.js` | Service worker. Sends `TOGGLE_SIDEBAR` to the active IRCTC tab on toolbar click. |
| `content.js` | Injects the sidebar iframe, toggles it, runs the four fill routines. PrimeNG-aware selectors + native prototype setter for Angular reactive forms. |
| `sidebar.html` / `sidebar.css` / `sidebar.js` | The side panel UI. |
| `data/stations.json` | 10,733 stations, code + name + city. Compiled from the IamYVJ gist (MIT). |
| `icons/icon{16,48,128}.png` | Toolbar + extensions-page icons. |
| `README.md` | This file. |

---

## Privacy

- Profile data lives in `chrome.storage.local` on your machine only. A
  localStorage fallback covers the case where the storage API isn't reachable
  from the iframe context.
- The extension has `host_permissions` for `irctc.co.in` only — it cannot
  read or write any other site.
- No analytics, no telemetry, no network calls except the ones the IRCTC
  page itself makes. The bundled `stations.json` is loaded locally from the
  extension package via `chrome.runtime.getURL`; no station lookup ever hits
  the network.

---

## Legal boundary

This extension fills forms that you, the logged-in human, would otherwise
type by hand. It does not:

- bypass IRCTC's CAPTCHA,
- submit bookings without your click,
- automate payment (it selects a radio on the review page; it does not click
  Pay & Book),
- poll IRCTC endpoints at machine speed,
- or otherwise act as a booking bot.

Used as designed, it sits in the same category as IRCTC's own **Master List**
feature and as browser autofill. It is your responsibility to use it in
compliance with IRCTC's Terms of Service. The author provides it as-is; you
are responsible for your bookings.
