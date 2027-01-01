// A1 dashboard overview (#605): keeps the "My Opportunities" link in step with its card.
// opportunities.js shows the card only when the server answers, and a switched-off feature leaves it hidden,
// so the link follows the card's hidden state and never points at a section that is not on the page.
// Presentation only: no request, no state and no new data.
(function () {
  "use strict";
  if (typeof document === "undefined" || !document.getElementById) return;
  var card = document.getElementById("opportunities-card");
  var item = document.getElementById("dashboard-overview-opportunities");
  if (!card || !item) return;
  function sync() { item.hidden = card.hidden; }
  sync();
  if (typeof MutationObserver === "function") {
    new MutationObserver(sync).observe(card, { attributes: true, attributeFilter: ["hidden"] });
  }
})();
