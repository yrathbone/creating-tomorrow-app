/*
Public-page header state (Phase 1B). Tiny, no Cognito library, no network.

1. Removes this app client's leftover Cognito keys from localStorage (older versions
   of the site stored sign-in tokens there). Only keys with the app client's prefix
   are removed; nothing else in localStorage is touched and nothing is migrated.
2. Looks for the Cognito session keys in this tab's sessionStorage and, if present,
   changes the header's "Sign In" link to "My Career" (same /career/login.html page)
   and hides the homepage's "Already have an account? Sign in" prompt.

The stored keys are ONLY a local hint for choosing a label. They are not
authentication, authorization, or permission to see anything: the Cognito library
(on /career/login.html) and the backend decide whether a session is valid. If the
hint is stale, the link simply lands on the normal login form.
*/
(function () {
  var prefix = "CognitoIdentityServiceProvider.5rfhr0o7799aa41a5odrt9i9hd.";

  try {
    var stale = [];
    for (var i = 0; i < window.localStorage.length; i++) {
      var key = window.localStorage.key(i);
      if (key && key.indexOf(prefix) === 0) stale.push(key);
    }
    stale.forEach(function (k) { window.localStorage.removeItem(k); });
  } catch (e) { /* localStorage unavailable */ }

  try {
    var user = window.sessionStorage.getItem(prefix + "LastAuthUser");
    if (user && window.sessionStorage.getItem(prefix + user + ".refreshToken")) {
      var links = document.querySelectorAll("a.nav-account");
      for (var j = 0; j < links.length; j++) links[j].textContent = "My Career";
      // The homepage's secondary "Already have an account? Sign in" prompt is redundant
      // now. It sits further down the page than this script, so hide it with a rule
      // instead of looking it up (no flash, no waiting for the page to finish loading).
      var hide = document.createElement("style");
      hide.textContent = ".hero-signin { display: none; }";
      document.head.appendChild(hide);
      // Spotlight's back link: the dashboard wording (same page) once a session hint is present, instead of the sign-in wording.
      var back = document.createElement("style");
      back.textContent = ".back-link-out { display: none; } body.chrome-v6:not(.dashboard-v4) .back-link-in { display: inline; }";
      document.head.appendChild(back);
    }
  } catch (e) { /* sessionStorage unavailable: keep "Sign In" */ }
})();
