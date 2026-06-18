// ISOLATED-world bridge. Cannot see page JS, but CAN use chrome.runtime.
// Receives records from the MAIN-world hook via postMessage and relays them to
// the service worker. Buffers locally so a sleeping/dead worker never drops data.
(function () {
  "use strict";

  var pending = [];

  function relay(record) {
    try {
      chrome.runtime.sendMessage({ type: "oximy_record", record: record }, function () {
        // lastError fires if the SW was asleep and the message bounced — requeue.
        if (chrome.runtime.lastError) pending.push(record);
      });
    } catch (e) {
      pending.push(record);
    }
  }

  window.addEventListener("message", function (ev) {
    if (ev.source !== window) return;          // only this page
    if (ev.origin !== location.origin) return; // same-origin guard
    var d = ev.data;
    if (!d || typeof d !== "object" || !d.__oximy || !d.record) return;
    relay(d.record);
  });

  // Flush anything that bounced while the worker was waking up.
  setInterval(function () {
    if (!pending.length) return;
    var batch = pending.splice(0, pending.length);
    for (var i = 0; i < batch.length; i++) relay(batch[i]);
  }, 5000);
})();
