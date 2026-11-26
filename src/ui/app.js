import { ready, canon } from "../workline.js";
import { parseBundle, MAX_BUNDLE_BYTES } from "../core/bundle.js";

/**
 * Day the visitor picked before the UI mounted. A runtime can spend time seeding its
 * store before calling mount(), and a pick made in that window must not be lost.
 */
let earlyDay = "";

if (typeof document !== "undefined") {
  document.addEventListener("change", (evt) => {
    const el = /** @type {HTMLSelectElement|null} */ (evt.target);
    if (el && el.id === "day") earlyDay = el.value;
  });
}

/**
 * Mounts the UI on a transport.
 *
 * @param {import("../../types/swole.d.ts").Api} api Runtime transport.
 */
export function mount(api) {
  /**
   * Queries a DOM element by ID.
   *
   * @param {string} id Element ID.
   * @returns {any} Matching element.
   */
  const $ = (id) => document.getElementById(id);

  let timerRunning = false;
  let accumulatedSeconds = 0;
  let lastStartedAt = null;
  let timerInterval = null;
  let startedAt = null;
  let busy = false;
  /** Latest day load; a slower earlier response must not overwrite it. */
  let loadSeq = 0;
  let activeView = "session";
  let routineSavedText = "";
  /** @type {((ok: boolean) => void) | null} */
  let resolveConfirm = null;

  const canEditRoutine =
    typeof api.loadRoutine === "function" &&
    typeof api.saveRoutine === "function";
  const canBundle =
    typeof api.exportBundle === "function" &&
    typeof api.importBundle === "function";

  /**
   * Formats a second count as HH:MM:SS.
   *
   * @param {number} seconds Total elapsed seconds.
   * @returns {string} Clock string.
   */
  function formatClock(seconds) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return (
      String(h).padStart(2, "0") +
      ":" +
      String(m).padStart(2, "0") +
      ":" +
      String(s).padStart(2, "0")
    );
  }

  /**
   * Calculates total elapsed session seconds using wall clock.
   *
   * @returns {number} Elapsed seconds.
   */
  function getElapsedSeconds() {
    if (timerRunning && lastStartedAt) {
      return (
        accumulatedSeconds + Math.floor((Date.now() - lastStartedAt) / 1000)
      );
    }
    return accumulatedSeconds;
  }

  /**
   * Updates the clock element with current elapsed time.
   *
   * @returns {void}
   */
  function updateClock() {
    $("clock").textContent = formatClock(getElapsedSeconds());
  }

  /**
   * Updates the clock visual state between running and paused.
   *
   * @param {boolean} running Whether timer is running.
   * @returns {void}
   */
  function setTimerState(running) {
    $("clock").classList.toggle("running", running);
  }

  /**
   * Saves current timer session state to localStorage.
   *
   * @returns {void}
   */
  function saveSessionState() {
    try {
      const data = {
        day: $("day").value,
        startedAt: startedAt ? startedAt.toISOString() : null,
        lastStartedAt,
        accumulatedSeconds,
        timerRunning,
      };
      localStorage.setItem("swole_active_session", JSON.stringify(data));
    } catch {
      // ignore storage errors
    }
  }

  /**
   * Restores timer session state from localStorage.
   *
   * @returns {void}
   */
  function restoreSessionState() {
    try {
      const raw = localStorage.getItem("swole_active_session");
      if (!raw) return;
      const data = JSON.parse(raw);
      if (!data) return;
      accumulatedSeconds = Number(data.accumulatedSeconds) || 0;
      startedAt = data.startedAt ? new Date(data.startedAt) : null;
      timerRunning = Boolean(data.timerRunning);
      if (timerRunning && data.lastStartedAt) {
        lastStartedAt = Number(data.lastStartedAt);
        setTimerState(true);
        updateClock();
        if (!timerInterval) timerInterval = setInterval(updateClock, 1000);
      } else {
        lastStartedAt = null;
        setTimerState(false);
        updateClock();
      }
    } catch {
      // ignore corrupted state
    }
  }

  /**
   * Starts the session timer.
   *
   * @returns {void}
   */
  function startTimer() {
    if (timerRunning) return;
    timerRunning = true;
    const now = Date.now();
    if (!startedAt) startedAt = new Date(now);
    lastStartedAt = now;
    setTimerState(true);
    updateClock();
    if (timerInterval) clearInterval(timerInterval);
    timerInterval = setInterval(updateClock, 1000);
    saveSessionState();
  }

  /**
   * Pauses the session timer.
   *
   * @returns {void}
   */
  function pauseTimer() {
    if (!timerRunning) return;
    timerRunning = false;
    if (lastStartedAt) {
      accumulatedSeconds += Math.floor((Date.now() - lastStartedAt) / 1000);
      lastStartedAt = null;
    }
    setTimerState(false);
    if (timerInterval) clearInterval(timerInterval);
    timerInterval = null;
    updateClock();
    saveSessionState();
  }

  /**
   * Resets the timer state and storage.
   *
   * @returns {void}
   */
  function resetTimer() {
    timerRunning = false;
    accumulatedSeconds = 0;
    lastStartedAt = null;
    startedAt = null;
    if (timerInterval) clearInterval(timerInterval);
    timerInterval = null;
    setTimerState(false);
    $("clock").textContent = "00:00:00";
    try {
      localStorage.removeItem("swole_active_session");
    } catch {
      // ignore
    }
  }

  /**
   * Toggles the timer between running and paused.
   *
   * @returns {void}
   */
  function toggleTimer() {
    if (timerRunning) pauseTimer();
    else startTimer();
  }

  /**
   * Saves entered loads and rows for the active day.
   *
   * @returns {void}
   */
  function saveDraft() {
    const day = $("day").value;
    if (!day) return;
    const rows = [...document.querySelectorAll("#list .row")].map((row) => {
      const input = row.querySelector("input");
      const name = input ? input.dataset.name : "";
      const schemeEl = row.querySelector(".scheme");
      const scheme = schemeEl ? schemeEl.textContent : "";
      const load = input ? input.value : "";
      const last = input ? input.placeholder : "";
      return { name, scheme, load, last };
    });
    try {
      localStorage.setItem("swole_draft_" + day, JSON.stringify(rows));
    } catch {
      // ignore
    }
  }

  /**
   * Loads draft rows for a day.
   *
   * @param {string} day Weekday name.
   * @returns {Array<object>|null} Saved rows or null.
   */
  function loadDraft(day) {
    try {
      const raw = localStorage.getItem("swole_draft_" + day);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  /**
   * Clears draft rows for a day.
   *
   * @param {string} day Weekday name.
   * @returns {void}
   */
  function clearDraft(day) {
    try {
      localStorage.removeItem("swole_draft_" + day);
    } catch {
      // ignore
    }
  }

  /**
   * Clears cached day payloads and untouched drafts after a routine edit.
   *
   * @returns {void}
   */
  function clearRoutineCaches() {
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (k.startsWith("swole_day_")) {
          localStorage.removeItem(k);
        } else if (k.startsWith("swole_draft_")) {
          try {
            const rows = JSON.parse(localStorage.getItem(k) || "[]");
            if (
              Array.isArray(rows) &&
              rows.every((r) => !String(r?.load || "").trim())
            ) {
              localStorage.removeItem(k);
            }
          } catch {
            localStorage.removeItem(k);
          }
        }
      }
    } catch {
      // ignore storage errors
    }
  }

  /**
   * Clears all cached day payloads, drafts and timer state after a full restore.
   *
   * @returns {void}
   */
  function clearAllDataCaches() {
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && (k.startsWith("swole_day_") || k.startsWith("swole_draft_"))) {
          localStorage.removeItem(k);
        }
      }
    } catch {
      // ignore storage errors
    }
    resetTimer();
  }

  /**
   * Renders messages into an inline feedback container.
   *
   * @param {HTMLElement} el Container element.
   * @param {string[]} messages Lines to display.
   * @param {boolean} [ok] Whether to style as success instead of error.
   * @returns {void}
   */
  function showErrors(el, messages, ok = false) {
    el.textContent = "";
    el.classList.toggle("ok", Boolean(ok));
    if (!messages || !messages.length) {
      el.hidden = true;
      return;
    }
    for (const msg of messages) {
      const item = document.createElement("div");
      item.textContent = msg;
      el.appendChild(item);
    }
    el.hidden = false;
  }

  /**
   * Resolves the in-app confirmation modal if open.
   *
   * @param {boolean} ok Confirmation choice.
   * @returns {void}
   */
  function finishConfirm(ok) {
    $("confirm-modal").style.display = "none";
    const done = resolveConfirm;
    resolveConfirm = null;
    if (done) done(ok);
  }

  /**
   * Shows an in-app confirmation modal and resolves with the user's choice.
   *
   * @param {string} title Modal heading.
   * @param {string} message Confirmation prompt.
   * @param {string} [okLabel] Confirm button label.
   * @returns {Promise<boolean>} Whether the user confirmed.
   */
  function askConfirm(title, message, okLabel = "Confirm") {
    if (resolveConfirm) finishConfirm(false);
    $("confirm-title").textContent = title;
    $("confirm-msg").textContent = message;
    $("confirm-ok").textContent = okLabel;
    $("confirm-modal").style.display = "flex";
    $("confirm-ok").focus();
    return new Promise((resolve) => {
      resolveConfirm = resolve;
    });
  }

  /**
   * Returns whether the routine editor holds unsaved changes.
   *
   * @returns {boolean} True when routine view has unpersisted edits.
   */
  function isRoutineDirty() {
    return (
      activeView === "routine" && $("routine-editor").value !== routineSavedText
    );
  }

  /**
   * Closes the routine editor and restores the session view.
   *
   * @returns {void}
   */
  function closeRoutine() {
    activeView = "session";
    $("routine-view").hidden = true;
    $("list").hidden = false;
    $("foot-bar").hidden = false;
    $("title").textContent = $("day").value;
    $("tab-routine").classList.remove("active");
    $("tab-session").classList.add("active");
    showErrors($("routine-errors"), []);
  }

  /**
   * Opens the in-app routine editor with the current routine.txt text.
   *
   * @returns {Promise<void>} Resolves once loaded and shown.
   */
  async function openRoutine() {
    if (!api.loadRoutine || activeView === "routine" || busy) return;
    busy = true;
    try {
      const text = await api.loadRoutine();
      routineSavedText = text;
      $("routine-editor").value = text;
      showErrors($("routine-errors"), []);
      activeView = "routine";
      $("list").hidden = true;
      $("foot-bar").hidden = true;
      $("routine-view").hidden = false;
      $("title").textContent = "ROUTINE";
      $("tab-session").classList.remove("active");
      $("tab-routine").classList.add("active");
      $("routine-editor").focus();
    } catch (err) {
      status(err instanceof Error ? err.message : String(err), "err");
    } finally {
      busy = false;
    }
  }

  /**
   * Leaves the routine editor, prompting if there are unsaved changes.
   *
   * @returns {Promise<boolean>} True if left or already in session view.
   */
  async function leaveRoutine() {
    if (activeView !== "routine") return true;
    if (isRoutineDirty()) {
      const ok = await askConfirm(
        "Unsaved changes",
        "Discard unsaved edits to routine.txt?",
        "Discard",
      );
      if (!ok) return false;
    }
    closeRoutine();
    return true;
  }

  /**
   * Validates and saves the edited routine text.
   *
   * @returns {Promise<void>} Resolves when complete.
   */
  async function saveRoutineEdit() {
    if (!api.saveRoutine || busy) return;
    const text = $("routine-editor").value;
    busy = true;
    $("routine-save").disabled = true;
    try {
      const res = await api.saveRoutine(text);
      if (!res.ok) {
        showErrors(
          $("routine-errors"),
          res.errors && res.errors.length ? res.errors : ["invalid routine"],
        );
        return;
      }
      routineSavedText = text;
      clearRoutineCaches();
      closeRoutine();
      await load($("day").value);
      status("routine saved", "ok");
    } catch (err) {
      showErrors($("routine-errors"), [
        err instanceof Error ? err.message : String(err),
      ]);
    } finally {
      busy = false;
      $("routine-save").disabled = false;
    }
  }

  /**
   * Opens the Export / Import modal.
   *
   * @returns {void}
   */
  function openDataModal() {
    showErrors($("data-feedback"), []);
    $("data-modal").style.display = "flex";
  }

  /**
   * Closes the Export / Import modal.
   *
   * @returns {void}
   */
  function closeDataModal() {
    $("data-modal").style.display = "none";
  }

  /**
   * Exports the workout bundle as formatted JSON and filename.
   *
   * @returns {Promise<{ name: string, text: string }>} Export payload.
   */
  async function buildExport() {
    if (!api.exportBundle) throw new Error("export unavailable");
    const bundle = await api.exportBundle();
    return {
      name: `swole-backup-${bundle.exportedAt.slice(0, 10)}.json`,
      text: JSON.stringify(bundle, null, 2) + "\n",
    };
  }

  /**
   * Copies text to clipboard using Clipboard API or textarea fallback.
   *
   * @param {string} text Text to copy.
   * @returns {Promise<void>} Resolves when copied.
   */
  async function copyText(text) {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch {
        // fallback below when clipboard permission is absent in WebView/headless
      }
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    if (!ok) throw new Error("clipboard copy failed");
  }

  /**
   * Triggers bundle download via Android SAF bridge or browser Blob download.
   *
   * @returns {Promise<void>} Resolves after dispatch.
   */
  async function exportDownload() {
    if (!canBundle || busy) return;
    busy = true;
    try {
      const { name, text } = await buildExport();
      if (window.SwoleAndroid?.saveFile) {
        window.SwoleAndroid.saveFile(name, text);
        showErrors(
          $("data-feedback"),
          ["choose save location on device"],
          true,
        );
      } else {
        const blob = new Blob([text], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showErrors($("data-feedback"), [`downloaded ${name}`], true);
      }
    } catch (err) {
      showErrors($("data-feedback"), [
        err instanceof Error ? err.message : String(err),
      ]);
    } finally {
      busy = false;
    }
  }

  /**
   * Exports and copies the JSON bundle to the clipboard.
   *
   * @returns {Promise<void>} Resolves after copy.
   */
  async function exportCopy() {
    if (!canBundle || busy) return;
    busy = true;
    try {
      const { text } = await buildExport();
      await copyText(text);
      showErrors($("data-feedback"), ["copied bundle JSON to clipboard"], true);
    } catch (err) {
      showErrors($("data-feedback"), [
        err instanceof Error ? err.message : String(err),
      ]);
    } finally {
      busy = false;
    }
  }

  /**
   * Validates, confirms and imports a JSON bundle string.
   *
   * @param {string} raw Raw JSON bundle text.
   * @returns {Promise<void>} Resolves once done or aborted.
   */
  async function importFromText(raw) {
    if (!api.importBundle || busy) return;
    showErrors($("data-feedback"), []);
    let bundle;
    try {
      bundle = parseBundle(raw);
    } catch (err) {
      showErrors($("data-feedback"), [
        err instanceof Error ? err.message : String(err),
      ]);
      return;
    }
    const ok = await askConfirm(
      "Replace workout data?",
      `Replace routine and logs with ${bundle.files.length} files from ${bundle.exportedAt}?`,
      "Replace",
    );
    if (!ok) return;

    busy = true;
    $("import-apply").disabled = true;
    try {
      const res = await api.importBundle(raw);
      clearAllDataCaches();
      closeDataModal();
      if (activeView === "routine") closeRoutine();
      await load($("day").value);
      status(`imported ${res.files} files`, "ok");
    } catch (err) {
      showErrors($("data-feedback"), [
        err instanceof Error ? err.message : String(err),
      ]);
    } finally {
      busy = false;
      $("import-apply").disabled = false;
    }
  }

  /**
   * Escapes text for use in HTML markup.
   *
   * @param {string} value Raw text.
   * @returns {string} Escaped text.
   */
  function esc(value) {
    return String(value).replace(
      /[&<>"]/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
    );
  }

  /**
   * Shows a status message under the list.
   *
   * @param {string} message Status text.
   * @param {string} [kind] Optional CSS modifier ("ok" or "err").
   * @returns {void}
   */
  function status(message, kind = "") {
    const el = $("status");
    el.textContent = message || "";
    el.className = "status" + (kind ? " " + kind : "");
  }

  /**
   * Builds one exercise row: name and plan, input hinting the last load.
   *
   * @param {{ name: string, scheme?: string, last?: string, load?: string }} e Row data.
   * @returns {string} Row markup.
   */
  function row(e) {
    return `
          <div class="row">
            <button type="button" class="del-btn" title="Remove" aria-label="Remove">×</button>
            <div>
              <div class="name">${esc(e.name)}</div>
              ${e.scheme ? `<div class="scheme">${esc(e.scheme)}</div>` : ""}
            </div>
            <input inputmode="text" autocomplete="off" autocapitalize="off" data-name="${esc(e.name)}" placeholder="${esc(e.last || "3x5 / 80kg")}" value="${esc(e.load || "")}">
          </div>`;
  }

  /**
   * Validates a row's input; a valid line is replaced by its canonical form.
   *
   * @param {HTMLElement} r Row element.
   * @returns {boolean} Whether the input is empty or valid.
   */
  function check(r) {
    const input = /** @type {HTMLInputElement} */ (r.querySelector("input"));
    r.querySelector(".err")?.remove();
    let reason = "";
    if (input.value.trim()) {
      try {
        input.value = canon(input.value);
      } catch (err) {
        reason = err instanceof Error ? err.message : String(err);
      }
    }
    r.classList.toggle("invalid", Boolean(reason));
    if (!reason) r.classList.remove("show-err");
    if (reason) {
      const el = document.createElement("div");
      el.className = "err";
      el.setAttribute("role", "tooltip");
      el.textContent = reason;
      const code = document.createElement("code");
      code.textContent = input.value;
      el.appendChild(code);
      r.appendChild(el);
    }
    $("save").disabled = Boolean($("list").querySelector(".row.invalid"));
    return !reason;
  }

  /**
   * Points a Routine or Log tab at the backend's editor, or disables it.
   *
   * @param {HTMLAnchorElement} tab Tab link.
   * @param {string} [url] Editor URL.
   */
  function link(tab, url) {
    if (url) tab.href = url;
    else tab.removeAttribute("href");
    tab.classList.toggle("disabled", !url);
  }

  /**
   * Renders the day title and exercise rows.
   *
   * @param {import("../../types/swole.d.ts").ApiPayload} data Session payload for the selected day.
   * @returns {void}
   */
  function render(data) {
    if (data && data.day) {
      try {
        localStorage.setItem("swole_day_" + data.day, JSON.stringify(data));
      } catch {
        // ignore storage quota errors
      }
    }
    let opt = $("day").querySelector(`option[value="${data.day}"]`);
    if (!opt) {
      opt = document.createElement("option");
      opt.value = data.day;
      opt.textContent = data.day;
      $("day").appendChild(opt);
    }
    $("day").value = data.day;
    if (activeView === "session") $("title").textContent = data.day;
    if (data.navLinks?.routine) {
      link($("tab-routine"), data.navLinks.routine);
      $("tab-routine").removeAttribute("role");
      $("tab-routine").removeAttribute("tabindex");
    } else if (canEditRoutine) {
      $("tab-routine").removeAttribute("href");
      $("tab-routine").removeAttribute("target");
      $("tab-routine").removeAttribute("rel");
      $("tab-routine").classList.remove("disabled");
      $("tab-routine").setAttribute("role", "button");
      $("tab-routine").tabIndex = 0;
      $("tab-session").setAttribute("role", "button");
      $("tab-session").tabIndex = 0;
    } else {
      link($("tab-routine"), undefined);
    }
    link($("tab-log"), data.navLinks?.log);

    const draft = loadDraft(data.day);
    if (draft && draft.length) {
      $("list").innerHTML = draft.map(row).join("");
      return;
    }

    const program = data.program || [];
    if (!program.length) {
      $("list").innerHTML =
        '<div class="empty">Rest Day. Pick a weekday to load a list.</div>';
      return;
    }
    $("list").innerHTML = program.map(row).join("");
  }

  /**
   * Opens the add exercise modal.
   *
   * @returns {void}
   */
  function openModal() {
    $("modal-input").value = "";
    $("modal").style.display = "flex";
    setTimeout(() => $("modal-input").focus(), 50);
  }

  /**
   * Closes the add exercise modal.
   *
   * @returns {void}
   */
  function closeModal() {
    $("modal").style.display = "none";
    $("modal-input").value = "";
  }

  /**
   * Appends the new exercise from the modal to the active list.
   *
   * @returns {void}
   */
  function confirmAdd() {
    const name = $("modal-input").value.trim();
    if (!name) return;
    const empty = $("list").querySelector(".empty");
    if (empty) $("list").innerHTML = "";
    $("list").insertAdjacentHTML("beforeend", row({ name }));
    closeModal();
    saveDraft();
    const input = $("list").lastElementChild.querySelector("input");
    if (input) input.focus();
  }

  /** @type {"bug"|"feature"} */
  let feedbackType = "bug";

  /**
   * Sets the active feedback type (bug or feature).
   *
   * @param {"bug"|"feature"} type Selected type.
   * @returns {void}
   */
  function setFeedbackType(type) {
    feedbackType = type;
    $("type-bug").classList.toggle("active", type === "bug");
    $("type-feature").classList.toggle("active", type === "feature");
    $("feedback-input").placeholder =
      type === "bug"
        ? "Describe the unexpected behavior…"
        : "Describe the feature you would like…";
  }

  /**
   * Opens the feedback modal, optionally pre-filled.
   *
   * @param {string} [initialText] Initial text for textarea.
   * @param {"bug"|"feature"} [type] Feedback type.
   * @returns {void}
   */
  function openFeedbackModal(initialText = "", type = "bug") {
    setFeedbackType(type);
    $("feedback-input").value = initialText || "";
    $("feedback-modal").style.display = "flex";
    setTimeout(() => $("feedback-input").focus(), 50);
  }

  /**
   * Closes the feedback modal.
   *
   * @returns {void}
   */
  function closeFeedbackModal() {
    $("feedback-modal").style.display = "none";
    $("feedback-input").value = "";
  }

  /**
   * Constructs a pre-filled GitHub issue URL with context and diagnostics.
   *
   * @param {"bug"|"feature"} type Type of issue.
   * @param {string} message Description.
   * @param {string} [repoUrl] Repository base URL.
   * @returns {string} Encoded URL.
   */
  function buildGitHubIssueUrl(
    type,
    message,
    repoUrl = "https://github.com/lilfeelz/swole",
  ) {
    const isBug = type === "bug";
    const label = isBug ? "bug" : "enhancement";
    const titlePrefix = isBug ? "[Bug]: " : "[Feature]: ";
    const cleanMsg = (message || "").trim();
    const title = cleanMsg
      ? titlePrefix + cleanMsg.split("\n")[0].slice(0, 60)
      : titlePrefix + (isBug ? "Unexpected issue" : "Feature proposal");

    let body = "";
    if (isBug) {
      body = [
        "### Description",
        cleanMsg || "(No description provided)",
        "",
        "### Diagnostics",
        "- Date: " + new Date().toISOString(),
        "- Selected Day: " + $("day").value,
        "- Timer: " +
          formatClock(getElapsedSeconds()) +
          " (running: " +
          timerRunning +
          ")",
        "- Screen: " +
          window.innerWidth +
          "x" +
          window.innerHeight +
          " (dpr: " +
          (window.devicePixelRatio || 1) +
          ")",
        "- User Agent: " + navigator.userAgent,
        "- Last Status: " + ($("status").textContent || "(none)"),
      ].join("\n");
    } else {
      body = [
        "### Proposal",
        cleanMsg || "(No proposal provided)",
        "",
        "### Context",
        "Current workout day: " + $("day").value,
      ].join("\n");
    }

    const base = repoUrl.replace(/\/+$/, "") + "/issues/new";
    const params = new URLSearchParams({
      title,
      labels: label,
      body,
    });
    return base + "?" + params.toString();
  }

  /**
   * Submits feedback to GitHub issues or local API.
   *
   * @param {boolean} [saveToGit] Whether to write to data/feedback.txt via local API.
   * @returns {Promise<void>}
   */
  async function submitFeedback(saveToGit = false) {
    const msg = $("feedback-input").value.trim();
    if (saveToGit) {
      if (!msg) return;
      try {
        await api.track({
          category: "feedback",
          action: feedbackType,
          label: $("day").value,
          data: { message: msg },
        });
        closeFeedbackModal();
        status("feedback recorded", "ok");
      } catch (err) {
        status(err instanceof Error ? err.message : String(err), "err");
      }
      return;
    }

    const url = buildGitHubIssueUrl(feedbackType, msg);
    window.open(url, "_blank", "noopener");
    closeFeedbackModal();
  }

  /**
   * Loads a day's program from the configured backend.
   *
   * @param {string} day Weekday name or empty for default day.
   * @returns {Promise<void>} Resolves once rendered.
   */
  async function load(day) {
    const seq = ++loadSeq;
    const draft = day ? loadDraft(day) : null;
    if (!draft || !draft.length) {
      $("list").innerHTML = '<div class="empty">loading…</div>';
    }
    try {
      const data = await api.load(day);
      if (seq !== loadSeq) return;
      render(data);
    } catch (err) {
      if (seq !== loadSeq) return;
      const msg = err instanceof Error ? err.message : String(err);
      const draftNow = day ? loadDraft(day) : null;
      if (!draftNow || !draftNow.length) {
        $("list").innerHTML = `<div class="empty">${esc(msg)}</div>`;
      }
      status(msg, "err");
    }
  }

  /**
   * Collects entered loads and saves the workout session.
   *
   * @returns {Promise<void>} Resolves when save completes.
   */
  async function save() {
    if (busy) return;
    await ready;
    const rows = [...document.querySelectorAll("#list .row")];
    if (!rows.map((r) => check(/** @type {HTMLElement} */ (r))).every(Boolean))
      return status("Fix the marked lines", "err");
    const entries = [...document.querySelectorAll("#list .row")]
      .map((row) => {
        const input = row.querySelector("input");
        return {
          name: input ? input.dataset.name : "",
          load: input ? input.value.trim() : "",
        };
      })
      .filter((entry) => entry.name && entry.load);
    if (!entries.length) return status("Enter at least one load", "err");

    const sessionStart = startedAt || new Date(Date.now() - 1000);
    const sessionEnd = new Date();

    busy = true;
    $("save").disabled = true;
    status("saving…");
    try {
      // ISO strings: google.script.run rejects Date arguments; the service parses them.
      const res = await api.save(
        /** @type {any} */ ({
          day: $("day").value,
          startAt: sessionStart.toISOString(),
          endAt: sessionEnd.toISOString(),
          entries,
        }),
      );
      busy = false;
      $("save").disabled = false;
      if (!res.saved) return status("Nothing saved", "err");
      const totalSecs = getElapsedSeconds();
      clearDraft($("day").value);
      resetTimer();
      status(
        "saved " + res.saved + " exercises (" + formatClock(totalSecs) + ")",
        "ok",
      );
      document.querySelectorAll("#list input").forEach((input) => {
        /** @type {HTMLInputElement} */ (input).value = "";
      });
      await load($("day").value);
    } catch (err) {
      busy = false;
      $("save").disabled = false;
      status(err instanceof Error ? err.message : String(err), "err");
    }
  }

  $("list").addEventListener("input", saveDraft);
  $("list").addEventListener("focusout", async (evt) => {
    const r = /** @type {HTMLElement} */ (evt.target).closest(".row");
    if (!r) return;
    await ready;
    check(/** @type {HTMLElement} */ (r));
    saveDraft();
  });
  // Tapping an invalid exercise name toggles a popover with the parse error; any other tap closes it.
  document.addEventListener("click", (evt) => {
    const name = /** @type {HTMLElement} */ (evt.target).closest(
      ".row.invalid .name",
    );
    const row = name?.closest(".row");
    for (const r of document.querySelectorAll(".row.show-err"))
      if (r !== row) r.classList.remove("show-err");
    row?.classList.toggle("show-err");
  });
  $("list").addEventListener("click", (evt) => {
    const target = /** @type {HTMLElement} */ (evt.target);
    const btn = target.closest(".del-btn");
    if (!btn) return;
    const row = btn.closest(".row");
    if (row) {
      row.remove();
      saveDraft();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      saveSessionState();
      if (activeView === "session") saveDraft();
    } else {
      updateClock();
    }
  });
  window.addEventListener("pagehide", () => {
    saveSessionState();
    if (activeView === "session") saveDraft();
  });
  window.addEventListener("beforeunload", (evt) => {
    saveSessionState();
    if (activeView === "session") saveDraft();
    if (isRoutineDirty()) {
      evt.preventDefault();
      evt.returnValue = "";
    }
  });

  $("confirm-cancel").addEventListener("click", () => finishConfirm(false));
  $("confirm-ok").addEventListener("click", () => finishConfirm(true));
  $("confirm-modal").addEventListener("click", (evt) => {
    if (evt.target === $("confirm-modal")) finishConfirm(false);
  });
  document.addEventListener("keydown", (evt) => {
    if (evt.key === "Escape" && resolveConfirm) finishConfirm(false);
  });

  if (canEditRoutine) {
    const activate = (el, fn) => {
      el.addEventListener("click", () => {
        if (!el.hasAttribute("href")) void fn();
      });
      el.addEventListener("keydown", (evt) => {
        if (
          !el.hasAttribute("href") &&
          (evt.key === "Enter" || evt.key === " ")
        ) {
          evt.preventDefault();
          void fn();
        }
      });
    };
    activate($("tab-routine"), openRoutine);
    activate($("tab-session"), leaveRoutine);
    $("routine-cancel").addEventListener("click", () => void leaveRoutine());
    $("routine-save").addEventListener("click", () => void saveRoutineEdit());
  }

  if (canBundle) {
    $("data-btn").hidden = false;
    $("data-btn").addEventListener("click", openDataModal);
    $("data-close").addEventListener("click", closeDataModal);
    $("data-modal").addEventListener("click", (evt) => {
      if (evt.target === $("data-modal")) closeDataModal();
    });
    $("export-download").addEventListener("click", () => void exportDownload());
    $("export-copy").addEventListener("click", () => void exportCopy());
    $("import-apply").addEventListener(
      "click",
      () => void importFromText($("import-input").value),
    );
    $("import-pick").addEventListener("click", () => {
      if (window.SwoleAndroid?.openFile) {
        window.SwoleAndroid.openFile();
      } else {
        $("import-file").value = "";
        $("import-file").click();
      }
    });
    $("import-file").addEventListener("change", async () => {
      const file = $("import-file").files?.[0];
      if (!file) return;
      if (file.size > MAX_BUNDLE_BYTES) {
        showErrors($("data-feedback"), [
          `bundle exceeds maximum size (${MAX_BUNDLE_BYTES} bytes)`,
        ]);
        return;
      }
      const text = await file.text();
      $("import-input").value = text;
      await importFromText(text);
    });
    window.__swoleImport = (text) => {
      openDataModal();
      $("import-input").value = text;
      void importFromText(text);
    };
  }

  $("add-btn").addEventListener("click", openModal);
  $("modal-cancel").addEventListener("click", closeModal);
  $("modal-confirm").addEventListener("click", confirmAdd);
  $("modal").addEventListener("click", (evt) => {
    if (evt.target === $("modal")) closeModal();
  });
  $("modal-input").addEventListener("keydown", (evt) => {
    if (evt.key === "Enter") confirmAdd();
    if (evt.key === "Escape") closeModal();
  });

  $("feedback-file").style.display = "";
  $("feedback-btn").addEventListener("click", () => openFeedbackModal());
  $("feedback-cancel").addEventListener("click", closeFeedbackModal);
  $("type-bug").addEventListener("click", () => setFeedbackType("bug"));
  $("type-feature").addEventListener("click", () => setFeedbackType("feature"));
  $("feedback-submit").addEventListener("click", () => submitFeedback(false));
  $("feedback-file").addEventListener("click", () => submitFeedback(true));
  $("feedback-modal").addEventListener("click", (evt) => {
    if (evt.target === $("feedback-modal")) closeFeedbackModal();
  });
  $("status").addEventListener("click", () => {
    if ($("status").classList.contains("err")) {
      const errText = $("status").textContent || "";
      openFeedbackModal("Error: " + errText, "bug");
    }
  });

  $("clock").addEventListener("click", toggleTimer);
  $("day").addEventListener("change", () => {
    const picked = $("day").value;
    const cached = localStorage.getItem("swole_day_" + picked);
    if (cached) {
      try {
        render(JSON.parse(cached));
      } catch {
        // ignore corrupted cache
      }
    }
    load(picked);
  });
  $("save").addEventListener("click", save);

  restoreSessionState();

  const activeSession = (() => {
    try {
      return JSON.parse(localStorage.getItem("swole_active_session") || "null");
    } catch {
      return null;
    }
  })();

  const targetDay = (activeSession && activeSession.day) || earlyDay || "";
  if (targetDay) {
    const cachedTarget = localStorage.getItem("swole_day_" + targetDay);
    if (cachedTarget) {
      try {
        render(JSON.parse(cachedTarget));
      } catch {
        // ignore corrupted cache
      }
    }
  }
  load(targetDay);
}
