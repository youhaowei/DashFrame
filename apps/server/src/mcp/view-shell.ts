/**
 * What every DashFrame MCP App view shares: its palette and its connection to
 * the chat client that hosts it. Views are self-contained by design: the
 * sandbox needs no network or asset domains, and data arrives only through
 * the host-owned MCP Apps bridge.
 */
export const VIEW_MIME_TYPE = "text/html;profile=mcp-app";

/** Series colors match `packages/visualization` chart-styles.css. */
export const VIEW_BASE_CSS = String.raw`
    :root {
      color-scheme: light dark;
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --canvas: #fafaf9;
      --surface: #ffffff;
      --ink: #171a17;
      --muted: #687068;
      --line: #e0e4df;
      --panel: #f6f7f5;
      --accent: #196b4b;
      --accent-soft: #e2f2e9;
      --chart: #3970d1;
      --danger: #a33b32;
      --danger-soft: #fae8e5;
      --stale: #8a5a12;
      --stale-soft: #f8edd8;
      --series-neutral: #707070; --series-1: #257de0; --series-2: #c14e03; --series-3: #03987a; --series-4: #ba7f03;
      --series-5: #d26693; --series-6: #048317; --series-7: #6a4ce2; --series-8: #e13b3e;
      --safe-top: 0px;
      --safe-right: 0px;
      --safe-bottom: 0px;
      --safe-left: 0px;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; background: transparent; color: var(--ink); }
    body { padding: calc(12px + var(--safe-top)) calc(12px + var(--safe-right)) calc(12px + var(--safe-bottom)) calc(12px + var(--safe-left)); }
    button { font: inherit; }
    @media (prefers-color-scheme: dark) {
      :root {
        --canvas: #151815;
        --surface: #1c201c;
        --ink: #f1f4f0;
        --muted: #a5ada4;
        --line: #323832;
        --panel: #232823;
        --accent: #79d4aa;
        --accent-soft: #203d31;
        --chart: #77a7ff;
        --danger: #ffaaa1;
        --danger-soft: #462b28;
        --stale: #f0c477;
        --stale-soft: #443620;
        --series-neutral: #a0a0a0; --series-1: #338ced; --series-2: #e76624; --series-3: #00a888; --series-4: #d28e05;
        --series-5: #e24d8b; --series-6: #0aac23; --series-7: #9887ef; --series-8: #eb6263;
      }
    }
    :root[data-theme="dark"] {
      --canvas: #151815;
      --surface: #1c201c;
      --ink: #f1f4f0;
      --muted: #a5ada4;
      --line: #323832;
      --panel: #232823;
      --accent: #79d4aa;
      --accent-soft: #203d31;
      --chart: #77a7ff;
      --danger: #ffaaa1;
      --danger-soft: #462b28;
      --stale: #f0c477;
      --stale-soft: #443620;
      --series-neutral: #a0a0a0; --series-1: #338ced; --series-2: #e76624; --series-3: #00a888; --series-4: #d28e05;
      --series-5: #e24d8b; --series-6: #0aac23; --series-7: #9887ef; --series-8: #eb6263;
    }
    :root[data-theme="light"] {
      --canvas: #fafaf9;
      --surface: #ffffff;
      --ink: #171a17;
      --muted: #687068;
      --line: #e0e4df;
      --panel: #f6f7f5;
      --accent: #196b4b;
      --accent-soft: #e2f2e9;
      --chart: #3970d1;
      --danger: #a33b32;
      --danger-soft: #fae8e5;
      --stale: #8a5a12;
      --stale-soft: #f8edd8;
      --series-neutral: #707070; --series-1: #257de0; --series-2: #c14e03; --series-3: #03987a; --series-4: #ba7f03;
      --series-5: #d26693; --series-6: #048317; --series-7: #6a4ce2; --series-8: #e13b3e;
    }`;

/**
 * The MCP Apps bridge (spec 2026-01-26), for use inside a view's own closure.
 * A view calls `connectView(name, onToolOutput, onConnected)` once, last.
 */
export const VIEW_BRIDGE_SCRIPT = String.raw`
      var pending = new Map();
      var requestId = 1;
      var bridgeInitialized = false;
      var hostCapabilities = {};
      var resizeObserver = null;
      var resizeFrame = 0;
      var lastReportedSize = "";

      function finite(value) { return typeof value === "number" && Number.isFinite(value); }
      function record(value) { return value && typeof value === "object" && !Array.isArray(value); }
      // Tools give dates as text for the agent; scales and formats need numbers.
      // Text that is no date stays as it is.
      function epoch(value) {
        var parsed = typeof value === "string" ? Date.parse(value) : NaN;
        return finite(parsed) ? parsed : value;
      }
      function owns(value, key) { return Object.prototype.hasOwnProperty.call(value, key); }
      function text(value, fallback) { return typeof value === "string" ? value : fallback; }
      function setText(id, value) { document.getElementById(id).textContent = value; }
      function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
      // The parent window is the app's trust boundary. MCP hosts or their
      // sandbox proxy validate origins; this opaque-origin app validates source.
      function request(method, params) {
        var id = requestId++; window.parent.postMessage({ jsonrpc: "2.0", id: id, method: method, params: params }, "*");
        return new Promise(function (resolve, reject) { pending.set(id, { resolve: resolve, reject: reject }); });
      }
      function callTool(name, args) {
        if (window.openai && typeof window.openai.callTool === "function") return window.openai.callTool(name, args);
        return request("tools/call", { name: name, arguments: args });
      }
      function notify(method, params) { window.parent.postMessage({ jsonrpc: "2.0", method: method, params: params || {} }, "*"); }
      function reportSize() {
        var legacyResize = window.openai && typeof window.openai.notifyIntrinsicHeight === "function";
        if ((!bridgeInitialized && !legacyResize) || resizeFrame) return;
        resizeFrame = window.requestAnimationFrame(function () {
          resizeFrame = 0;
          var width = Math.ceil(document.documentElement.scrollWidth);
          // The box, not scrollHeight: that never drops below the frame's own height.
          var height = Math.ceil(document.documentElement.getBoundingClientRect().height);
          var size = width + "x" + height;
          if (size === lastReportedSize) return;
          lastReportedSize = size;
          if (bridgeInitialized) notify("ui/notifications/size-changed", { width: width, height: height });
          if (legacyResize) window.openai.notifyIntrinsicHeight(height);
        });
      }
      function startSizeReporting() {
        if (bridgeInitialized) return;
        bridgeInitialized = true;
        if (typeof ResizeObserver === "function") {
          resizeObserver = new ResizeObserver(reportSize);
          resizeObserver.observe(document.documentElement);
          resizeObserver.observe(document.body);
        }
        reportSize();
      }
      function stopSizeReporting() {
        if (resizeObserver) resizeObserver.disconnect();
        if (resizeFrame) window.cancelAnimationFrame(resizeFrame);
        resizeObserver = null; resizeFrame = 0; bridgeInitialized = false;
      }
      function applyHostContext(hostContext) {
        if (!record(hostContext)) return;
        if (hostContext.theme === "light" || hostContext.theme === "dark") document.documentElement.dataset.theme = hostContext.theme;
        if (typeof hostContext.locale === "string") document.documentElement.lang = hostContext.locale;
        // Each view owns a small semantic palette; host theme selects its
        // light/dark variant instead of injecting unused style variables.
        var insets = record(hostContext.safeAreaInsets) ? hostContext.safeAreaInsets : null;
        if (insets) ["top", "right", "bottom", "left"].forEach(function (side) { var value = insets[side]; if (finite(value) && value >= 0 && value <= 200) document.documentElement.style.setProperty("--safe-" + side, value + "px"); });
      }
      function canOpenLinks() { return record(hostCapabilities.openLinks); }
      function accepted(result) { if (record(result) && result.isError) throw new Error("The chat client declined."); return result; }
      function openLink(url) { return request("ui/open-link", { url: url }).then(accepted); }
      // Posts to the conversation as the person, whose words these are.
      function sendMessage(value) { return request("ui/message", { role: "user", content: [{ type: "text", text: value }] }).then(accepted); }
      function connectView(name, acceptToolOutput, onConnected) {
        window.addEventListener("message", function (event) {
          if (event.source !== window.parent) return; var message = event.data; if (!record(message) || message.jsonrpc !== "2.0") return;
          if (message.id !== undefined && pending.has(message.id)) { var waiting = pending.get(message.id); pending.delete(message.id); if (waiting.timer) window.clearTimeout(waiting.timer); if (message.error) waiting.reject(message.error); else waiting.resolve(message.result); return; }
          if (message.method === "ui/resource-teardown" && message.id !== undefined) { stopSizeReporting(); window.parent.postMessage({ jsonrpc: "2.0", id: message.id, result: {} }, "*"); return; }
          if (message.method === "ui/notifications/host-context-changed") { applyHostContext(message.params); return; }
          if (message.method === "ui/notifications/tool-result") acceptToolOutput(record(message.params) ? message.params.structuredContent : null);
        }, { passive: true });
        window.addEventListener("openai:set_globals", function (event) {
          var detail = record(event.detail) ? event.detail : null;
          var globals = detail && record(detail.globals) ? detail.globals : detail;
          if (globals && record(globals.toolOutput)) acceptToolOutput(globals.toolOutput);
          if (globals && (globals.theme === "light" || globals.theme === "dark")) applyHostContext({ theme: globals.theme });
        }, { passive: true });
        var initializeId = requestId;
        var initialize = request("ui/initialize", {
          appInfo: { name: name, version: "1.0.0" },
          appCapabilities: { availableDisplayModes: ["inline"] },
          protocolVersion: "2026-01-26"
        });
        var initializeTimer = window.setTimeout(function () {
          var waiting = pending.get(initializeId);
          if (!waiting) return;
          pending.delete(initializeId);
          waiting.reject(new Error("The host did not answer ui/initialize."));
        }, 2000);
        var waitingForInitialize = pending.get(initializeId);
        if (waitingForInitialize) waitingForInitialize.timer = initializeTimer;
        initialize.then(function (initialized) {
          if (record(initialized)) { applyHostContext(initialized.hostContext); hostCapabilities = record(initialized.hostCapabilities) ? initialized.hostCapabilities : {}; }
          notify("ui/notifications/initialized", {});
          startSizeReporting();
          onConnected();
        }).catch(function () {
          // Compatibility hosts may deliver tool output without the standard
          // handshake response; content and intrinsic sizing remain usable.
          startSizeReporting();
        });
        if (window.openai) {
          if (record(window.openai.toolOutput)) acceptToolOutput(window.openai.toolOutput);
        }
      }`;
