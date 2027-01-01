// Requests panel (#609, A2 first flow): an expandable summary of this page's own tracked requests, grouped as Active, Needs attention and
// Ready. It is built only from CTRequestStatus.summary(), with textContent: no HTML, no server text and no identifiers. It is shown only while
// a verified account is held and the page is not locked. It never moves focus and has no live region of its own, so the same change is not
// announced twice (the general resume build announces its result in its own status region). Requires requestStatus.js.
(function (g) {
  "use strict";

  const GROUPS = [
    { key: "active", listId: "requests-list-active", emptyId: "requests-empty-active" },
    { key: "needsAttention", listId: "requests-list-attention", emptyId: "requests-empty-attention" },
    { key: "ready", listId: "requests-list-ready", emptyId: "requests-empty-ready" },
  ];

  function byId(id) {
    return document.getElementById(id);
  }

  // Shown only with a verified account on a page that is not locked. Otherwise the card is hidden and collapsed.
  function shouldShow() {
    if (!g.CTRequestStatus || g.CTRequestStatus.currentOwner() === null) return false;
    return !(typeof g.pageIsLocked === "function" && g.pageIsLocked());
  }

  function itemElement(item) {
    const li = document.createElement("li");
    li.className = "requests-item";
    const label = document.createElement("span");
    label.className = "requests-item-label";
    label.textContent = item.label;
    const message = document.createElement("span");
    message.className = "requests-item-message";
    message.textContent = item.message;
    li.append(label, message);
    return li;
  }

  // The short line on the disclosure button, for example "1 in progress, 1 ready".
  function summaryLine(summary) {
    const parts = [];
    if (summary.active.length) parts.push(summary.active.length + " in progress");
    if (summary.needsAttention.length) parts.push(summary.needsAttention.length + " need attention");
    if (summary.ready.length) parts.push(summary.ready.length + " ready");
    return parts.length ? parts.join(", ") : "No requests yet";
  }

  function collapse() {
    const toggle = byId("requests-toggle");
    const region = byId("requests-region");
    if (toggle) toggle.setAttribute("aria-expanded", "false");
    if (region) region.hidden = true;
  }

  function render() {
    const card = byId("requests-card");
    if (!card) return;
    if (!shouldShow()) {
      card.hidden = true;
      collapse();
      return;
    }
    const summary = g.CTRequestStatus.summary();
    // (#612) An unresolved general build left by an earlier page of this tab is a recovered unknown: the uncertain copy under Needs attention,
    // never Active. A request this page still tracks is not repeated here.
    try {
      if (g.CTGeneralResumePending) summary.needsAttention = summary.needsAttention.concat(g.CTGeneralResumePending.recovered());
    } catch (err) {
      // the recovered items are optional: the tracked requests are still shown
    }
    for (const group of GROUPS) {
      const items = summary[group.key];
      const list = byId(group.listId);
      list.textContent = "";
      for (const item of items) list.appendChild(itemElement(item));
      list.hidden = items.length === 0;
      byId(group.emptyId).hidden = items.length !== 0;
    }
    byId("requests-summary").textContent = summaryLine(summary);
    card.hidden = false;
  }

  // The disclosure button. Expanding it moves no focus.
  function toggle() {
    const button = byId("requests-toggle");
    const region = byId("requests-region");
    if (!button || !region) return;
    const open = button.getAttribute("aria-expanded") !== "true";
    button.setAttribute("aria-expanded", open ? "true" : "false");
    region.hidden = !open;
  }

  const toggleButton = byId("requests-toggle");
  if (toggleButton) toggleButton.addEventListener("click", toggle);

  g.CTRequestsPanel = { render, toggle };
})(typeof globalThis !== "undefined" ? globalThis : window);
