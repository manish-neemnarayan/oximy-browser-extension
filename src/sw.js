// Service worker. MV3 kills this aggressively, so it holds NO long-lived state:
// every record is persisted to IndexedDB on arrival and optionally shipped to a
// backend. On wake it just reopens the DB. sendMessage from content.js wakes it.

// Set to your collector URL to ship records. null = store locally only.
var ENDPOINT = null;

// Flip to true to log each record arriving at the worker.
var DEBUG = true;

function openDB() {
  return new Promise(function (resolve, reject) {
    var req = indexedDB.open("oximy", 1);
    req.onupgradeneeded = function () {
      req.result.createObjectStore("records", {
        keyPath: "id",
        autoIncrement: true,
      });
    };
    req.onsuccess = function () {
      resolve(req.result);
    };
    req.onerror = function () {
      reject(req.error);
    };
  });
}

function save(record) {
  return openDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction("records", "readwrite");
      tx.objectStore("records").add(
        Object.assign({ capturedAt: Date.now() }, record),
      );
      tx.oncomplete = function () {
        resolve();
      };
      tx.onerror = function () {
        reject(tx.error);
      };
    });
  });
}

function ship(record) {
  if (!ENDPOINT) return Promise.resolve();
  return fetch(ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(record),
    keepalive: true, // survives worker teardown mid-flight
  }).catch(function () {});
}

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (msg && msg.type === "oximy_record") {
    if (DEBUG) console.log("[oximy:sw] record", msg.record);
    save(msg.record)
      .then(function () {
        return ship(msg.record);
      })
      .then(function () {
        sendResponse({ ok: true });
      })
      .catch(function () {
        sendResponse({ ok: false });
      });
    return true; // keep the channel open for the async reply
  }
});
