// kkm2 "돈이 붙은 종목" 매일 푸시 알림
// - 평일 정해진 시각(기본 18:30, 한국시간)에 테마수급(themeFlow)을 계산해서 아이폰/안드로이드로 알림을 보낸다.
// - 구독 정보는 kkm2-push-subs.json에 저장한다. Render 무료 플랜은 재배포·재시작 때 파일이 지워질 수 있어서,
//   앱이 열릴 때마다 구독을 다시 보내도록 되어 있다(앱 쪽 ensureDailyPush).
// - Render 무료 플랜은 15분 동안 요청이 없으면 잠든다. UptimeRobot으로 깨워 두어야 정해진 시각에 보낼 수 있다.
//
// 라우트
//   GET  /kkm2-push/key          → { publicKey }
//   POST /kkm2-push/subscribe    { subscription, time:"18:30" } → { ok }
//   POST /kkm2-push/unsubscribe  { endpoint } → { ok }
//   POST /kkm2-push/test         { endpoint } → 지금 바로 계산해서 그 기기로 보냄
//   GET  /kkm2-push/last         → 마지막으로 만든 알림 내용
const express = require("express");
const webpush = require("web-push");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const SUBS_FILE = path.join(__dirname, "kkm2-push-subs.json");
const VAPID_FILE = path.join(__dirname, "kkm2-vapid.json");

function setKeys(pub, priv) { try { webpush.setVapidDetails("mailto:kkm2@example.com", pub, priv); return true; } catch (e) { return false; } }
function vapid() {
  const ep = process.env.KKM2_VAPID_PUBLIC_KEY, ev = process.env.KKM2_VAPID_PRIVATE_KEY;
  if (ep && ev && setKeys(ep, ev)) return ep;
  // 서버가 다시 켜져도 같은 키가 나오도록 KIS_APP_SECRET에서 키를 만든다(재시작 때 구독이 깨지지 않게)
  const seed = process.env.KIS_APP_SECRET;
  if (seed) {
    try {
      const b64u = (b) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const priv = crypto.createHash("sha256").update(`kkm2-daily-push:${seed}`).digest();
      const ecdh = crypto.createECDH("prime256v1"); ecdh.setPrivateKey(priv);
      const pub = b64u(ecdh.getPublicKey()), pv = b64u(priv);
      if (setKeys(pub, pv)) return pub;
    } catch (e) { console.error("[kkm2-push] 키 만들기 실패", e.message); }
  }
  try { const k = JSON.parse(fs.readFileSync(VAPID_FILE, "utf8")); if (setKeys(k.publicKey, k.privateKey)) return k.publicKey; } catch (e) {}
  const k = webpush.generateVAPIDKeys(); setKeys(k.publicKey, k.privateKey);
  try { fs.writeFileSync(VAPID_FILE, JSON.stringify(k)); } catch (e) {}
  console.log("[kkm2-push] 새 VAPID 키를 만들었어요. 영구히 쓰려면 Render 환경변수 KKM2_VAPID_PUBLIC_KEY / KKM2_VAPID_PRIVATE_KEY에 넣어 두세요:", k.publicKey, k.privateKey);
  return k.publicKey;
}
const loadSubs = () => { try { return JSON.parse(fs.readFileSync(SUBS_FILE, "utf8")); } catch (e) { return {}; } };
const saveSubs = (d) => { try { fs.writeFileSync(SUBS_FILE, JSON.stringify(d)); } catch (e) {} };
const kstNow = () => new Date(Date.now() + 9 * 3600 * 1000); // getUTC*로 읽으면 한국시간
const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, "");
const hm = (d) => d.toISOString().slice(11, 16);
const eok = (m) => (m === null || m === undefined || !isFinite(m) ? "-" : Math.abs(m) >= 1e6 ? `${(m / 1e6).toFixed(1)}조` : `${Math.round(m / 100).toLocaleString("ko-KR")}억`);
const pct = (v) => (v === null || v === undefined || !isFinite(v) ? "-" : `${v >= 0 ? "+" : ""}${Math.round(v * 100)}%`);

// 테마수급 결과에서 "돈이 붙은" 테마와 종목을 고른다
function pick(flow) {
  const themes = (flow.themes || []).filter((t) => t.chg > 0);
  // 오늘이 거래일인지: 일봉의 마지막 날짜가 오늘이어야 한다(휴장일이면 건너뜀)
  const today = ymd(kstNow());
  const dated = themes.flatMap((t) => (t.stocks || []).map((s) => s.vs && s.vs.date)).filter(Boolean);
  const tradingDay = !dated.length || dated.some((d) => String(d) === today);
  const hotThemes = themes.filter((t) => (t.checkN || 0) >= 2).sort((a, b) => b.checkN - a.checkN || b.score - a.score).slice(0, 3);
  const seen = new Set(), stocks = [];
  themes.forEach((t) => (t.stocks || []).slice(0, 3).forEach((s) => {
    if (seen.has(s.code) || !s.vs || s.vs.surge === null || s.vs.surge < 0.5 || !(s.rate > 0)) return;
    const smart = s.inv ? s.inv.f5 + s.inv.o5 : null;
    if (smart !== null && smart <= 0) return; // 외국인+기관이 5일 동안 팔고 있으면 뺀다
    seen.add(s.code); stocks.push({ ...s, theme: t.name, smart });
  }));
  stocks.sort((a, b) => (b.smart !== null) - (a.smart !== null) || b.vs.surge - a.vs.surge);
  return { tradingDay, hotThemes, stocks: stocks.slice(0, 5) };
}
function message(p) {
  const d = kstNow(), md = `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
  const tl = p.hotThemes.map((t) => `${t.name}${t.leader ? `(${t.leader.name} ${t.leader.rate > 0 ? "+" : ""}${Number(t.leader.rate).toFixed(1)}%)` : ""}`);
  const sl = p.stocks.map((s) => `${s.name} 거래량${pct(s.vs.surge)}${s.inv ? ` 외${s.inv.fStreak > 0 ? "+" : ""}${s.inv.fStreak}·기${s.inv.oStreak > 0 ? "+" : ""}${s.inv.oStreak}일` : ""}`);
  let body = "";
  if (tl.length) body += `🔥 수급확인 테마: ${tl.join(", ")}\n`;
  if (sl.length) body += `💰 돈 붙은 종목: ${sl.join(", ")}`;
  if (!body) body = "오늘은 수급 조건(거래량 급증 + 외국인·기관 매수 + 추세)을 함께 만족한 테마·종목이 없어요.";
  return { title: `💰 오늘 돈이 붙은 종목 (${md})`, body: body.trim(), url: "./" };
}
// 보유·관심종목 신호 줄 붙이기. sent: { "코드|신호": "YYYYMMDD" } — 같은 신호는 6일 안에 다시 보내지 않는다
function withSignals(msg, sub, sig, day, markSent) {
  const sent = sub.sentSig || {};
  const dt = (x) => Date.UTC(+String(x).slice(0, 4), +String(x).slice(4, 6) - 1, +String(x).slice(6, 8));
  const recent = (k) => sent[k] && (dt(day) - dt(sent[k])) / 86400000 < 7; // 같은 신호는 7일 안에 다시 보내지 않음
  const tag = (c) => ((sub.held || []).some((x) => x.code === c) ? "보유" : "관심");
  const nameOf = (c) => { const a = [...(sub.held || []), ...(sub.watch || [])].find((x) => x.code === c); return (a && a.name) || (sig[c] && sig[c].name) || c; };
  const ups = [], downs = [];
  [...(sub.held || []), ...(sub.watch || [])].forEach(({ code }) => {
    const g = sig[code]; if (!g || g.error) return;
    g.up.forEach((t) => { const k = `${code}|${t.split("(")[0]}`; if (!recent(k)) { ups.push(`${nameOf(code)}[${tag(code)}] ${t}`); if (markSent) sent[k] = day; } });
    g.down.forEach((t) => { const k = `${code}|${t.split("(")[0]}`; if (!recent(k)) { downs.push(`${nameOf(code)}[${tag(code)}] ${t}`); if (markSent) sent[k] = day; } });
  });
  if (markSent) sub.sentSig = sent;
  let extra = "";
  if (ups.length) extra += `\n📈 상승신호: ${ups.join(", ")}`;
  if (downs.length) extra += `\n📉 하락신호: ${downs.join(", ")}`;
  return { ...msg, body: (msg.body + extra).trim() };
}

let last = null; // { day, at, msg, pick }
async function makeReport(build, force) {
  const day = ymd(kstNow());
  if (!force && last && last.day === day) return last;
  const flow = await build(30);
  const p = pick(flow);
  last = { day, at: Date.now(), tradingDay: p.tradingDay, msg: message(p), themes: p.hotThemes.map((t) => ({ name: t.name, checkN: t.checkN, leader: t.leader && t.leader.name })), stocks: p.stocks.map((s) => ({ code: s.code, name: s.name, theme: s.theme, surge: s.vs.surge, smart: s.smart, rate: s.rate })), errors: (flow.errors || []).slice(0, 3) };
  return last;
}
async function send(sub, msg) {
  try { await webpush.sendNotification(sub, JSON.stringify(msg)); return true; }
  catch (e) {
    console.error("[kkm2-push] 보내기 실패", e.statusCode, String(e.body || e.message).slice(0, 120));
    if (e.statusCode === 404 || e.statusCode === 410) { const d = loadSubs(); delete d[sub.endpoint]; saveSubs(d); }
    return false;
  }
}

function register(app, { build, signalsFor }) {
  const publicKey = vapid();
  const r = express.Router();
  r.use(express.json({ limit: "50kb" }));
  r.get("/kkm2-push/key", (req, res) => res.json({ publicKey }));
  r.post("/kkm2-push/subscribe", (req, res) => {
    const { subscription, time, held, watch } = req.body || {};
    const clean = (a) => (Array.isArray(a) ? a : []).filter((x) => x && /^[0-9A-Z]{6}$/.test(x.code)).slice(0, 40).map((x) => ({ code: x.code, name: String(x.name || "").slice(0, 20) }));
    if (!subscription || !subscription.endpoint) return res.status(400).json({ error: "subscription 없음" });
    const t = /^\d{2}:\d{2}$/.test(String(time || "")) ? time : "18:30";
    const d = loadSubs(); d[subscription.endpoint] = { ...(d[subscription.endpoint] || {}), subscription, time: t, at: Date.now(), held: clean(held), watch: clean(watch) }; saveSubs(d);
    res.json({ ok: true, time: t, count: Object.keys(d).length });
  });
  r.post("/kkm2-push/unsubscribe", (req, res) => { const d = loadSubs(); delete d[(req.body || {}).endpoint]; saveSubs(d); res.json({ ok: true }); });
  r.post("/kkm2-push/test", async (req, res) => {
    const d = loadSubs(), it = d[(req.body || {}).endpoint];
    if (!it) return res.status(404).json({ error: "이 기기가 서버에 등록돼 있지 않아요. 알림을 다시 켜 주세요." });
    try {
      const rep = await makeReport(build, true);
      const codes = [...(it.held || []), ...(it.watch || [])].map((x) => x.code);
      const sig = signalsFor && codes.length ? await signalsFor(codes) : {};
      const msg = withSignals(rep.msg, it, sig, ymd(kstNow()), false); // 시험 보내기는 "보냄" 기록을 남기지 않는다
      const ok = await send(it.subscription, msg); res.json({ ok, msg });
    }
    catch (e) { res.status(500).json({ error: String(e.message || e).slice(0, 200) }); }
  });
  r.get("/kkm2-push/last", (req, res) => res.json(last || { msg: null }));
  app.use(r);

  // 1분마다: 평일이고 각 기기의 알림 시각이 됐으면 한 번 보낸다
  let running = false;
  setInterval(async () => {
    if (running) return;
    const now = kstNow(), dow = now.getUTCDay(), day = ymd(now), t = hm(now);
    if (dow === 0 || dow === 6) return;
    const d = loadSubs();
    const mins = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
    // 정한 시각부터 3시간 안에만 보낸다(서버가 잠들었다 늦게 깨도 그날 안에 한 번)
    const due = Object.values(d).filter((x) => x.sentDay !== day && mins(t) >= mins(x.time) && mins(t) - mins(x.time) <= 180);
    if (!due.length) return;
    running = true;
    try {
      const rep = await makeReport(build, false);
      const allCodes = [...new Set(due.flatMap((x) => [...(x.held || []), ...(x.watch || [])].map((y) => y.code)))];
      const sig = rep.tradingDay && signalsFor && allCodes.length ? await signalsFor(allCodes).catch(() => ({})) : {};
      const d2 = loadSubs();
      for (const x of due) {
        const cur = d2[x.subscription.endpoint] || x;
        if (rep.tradingDay) await send(x.subscription, withSignals(rep.msg, cur, sig, day, true));
        if (d2[x.subscription.endpoint]) { d2[x.subscription.endpoint].sentDay = day; d2[x.subscription.endpoint].sentSig = cur.sentSig; } // 휴장일에도 "보냄"으로 표시해 반복을 막는다
      }
      saveSubs(d2);
    } catch (e) { console.error("[kkm2-push] 리포트 실패", e.message); }
    running = false;
  }, 60 * 1000);
}
module.exports = { register, pick, message, withSignals };
