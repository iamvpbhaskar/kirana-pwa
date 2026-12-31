// Local development uses loopback. The hosting build writes this public origin into dist/config.js.
window.RENDER_API_URL = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname) ? "http://localhost:3000" : "";
