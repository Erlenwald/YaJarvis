// Запускается из Rust-теста panel_playback_browser. В stdout пишем только
// команды для тестового источника музыки. Все ответы панели идут из ядра.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { readFileSync } = require("node:fs");
const { origin, cookie } = JSON.parse(readFileSync(0, "utf8"));

async function run() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--mute-audio", "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", e => { errors.push(e.message); console.error(e.message); });
    const stream = origin + "/api/events";
    assert.equal((await page.request.get(stream, {timeout: 2000})).status(), 401);
    const split = cookie.indexOf("=");
    await page.context().addCookies([{
      url: origin, name: cookie.slice(0, split), value: cookie.slice(split+1), httpOnly: true,
    }]);
    const client = await page.context().newCDPSession(page);
    const events = [];
    await client.send("Network.enable");
    client.on("Network.eventSourceMessageReceived", e => {
      events.push([e.eventName, JSON.parse(e.data).rev]);
    });
    const check = (selector, value) => page.waitForFunction(([selector, value]) => {
      const node = document.querySelector(selector);
      return node && (node.textContent === value || node.dataset.v === value);
    }, [selector, value]);
    async function change(name, cmd, verify) {
      const before = events.length;
      const start = performance.now();
      const pending = verify();
      process.stdout.write(JSON.stringify(cmd) + "\n");
      await pending;
      console.error(name, Math.round(performance.now()-start), "ms");
      assert.ok(events.slice(before).some(([type]) => type === name), JSON.stringify(events));
    }
    const opened = page.waitForResponse(r => r.url() === stream && r.ok());
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    await opened;
    let state = { active: true, playing: true, pos: 0, dur: 180, next: [{ ID:"a" }, { ID:"b" }] };
    for (const [prefix, provider, volume] of [["np","alpha",65],["pl","beta",35]]) {
      const title = "#" + prefix + "-title";
      const clock = "#" + prefix + "-cur";
      const card = prefix === "np" ? "#np" : "#plh";
      state = { ...state, cur:{ ID:"1", Title:provider, Author:"Artist" }, playing:true, paused:false, pos:35 };
      await change("source_changed", { provider, state }, () => check(title, provider));
      await check(clock, "0:35");
      state = { ...state, cur:{ ID:"2", Title:provider+" 2", Author:"Artist" }, pos:0 };
      await change("track_changed", { provider, state }, async () => {
        await check(title, provider+" 2");
        await check(clock, "0:00");
      });
      state = { ...state, paused:true, playing:false };
      await change("playback_changed", { provider, state }, () =>
        page.waitForSelector(card + '[data-state="paused"]', { state:"attached" }));
      state = { ...state, pos:42 };
      await change("position_changed", { provider, state }, () => check(clock, "0:42"));
      await change("volume_changed", {volume}, () => check("#vol-big", volume+"%"));
      state = { ...state, next:[...state.next].reverse() };
      await change("queue_changed", {provider, state}, () => page.waitForRequest(
        r => r.url() === origin + "/api/music" && r.method() === "GET"));
      if (prefix === "np") await page.locator("#np-cover").click();
    }
    assert.deepEqual(events.filter(([name]) => name === "snapshot"), [["snapshot",1]]);
    await page.reload({waitUntil:"domcontentloaded"});
    await check("#pl-title", "beta 2");
    await check("#pl-cur", "0:42");
    await check("#vol-big", "35%");
    assert.deepEqual(events.at(-1), ["snapshot",1]);
    await page.locator("#logout").click();
    await page.waitForSelector("#gate-pass");
    assert.equal((await page.request.get(stream, {timeout: 2000})).status(), 401);
    assert.deepEqual(errors, []);
    console.error("Live Rust SSE -> both players, reconnect and logout OK");
  } finally { await browser.close(); }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
