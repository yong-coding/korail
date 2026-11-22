"use strict";
document.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    event.preventDefault();
    parent.postMessage({type:"KORAIL_HELP_CLOSE"}, location.origin);
  }
});
