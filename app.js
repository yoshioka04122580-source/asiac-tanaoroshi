// asiac 棚卸しの画面（設計図 v4 の 9章）。
// - 通行証はメモリにだけ置く（画面を閉じたらログインし直し）。
// - 記録は送る前に端末にためる（本人・棚卸し・場所・区画ごと）。届いたと確かめたら消す。
// - 表示する文字は textContent だけで入れる。
import { CONFIG } from "./config.js";

const VERSION = "2026-11-28b";
const LABEL_SWAP = "交換が必要";  // 読めたけれど貼り替えたい（種類は選ばない）
const $ = id => document.getElementById(id);
const S = {
  token: null, email: "", name: "", role: "", session: null, myZones: [], recount: [],
  places: {}, labelKinds: [], names: new Map(), stock: new Map(), zone: null, lastCode: null,
};

// ---- 小さな道具 ----
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") el.className = v;
    else if (k === "on") for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === "disabled" || k === "hidden") el[k] = !!v;
    else el.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined) el.append(c instanceof Node ? c : String(c));
  return el;
}
function show(view) {
  for (const v of ["vLogin", "vHome", "vZone", "vLabels", "vManager"]) $(v).hidden = v !== view;
  window.scrollTo(0, 0);
}
function banner(msg, ng) {
  const b = $("banner");
  b.hidden = !msg; b.textContent = msg || ""; b.classList.toggle("ng", !!ng);
}
function hex(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return [...a].map(x => x.toString(16).padStart(2, "0")).join(""); }
function placeName(p) { return S.places[p] || p; }
function zoneName(z) { return placeName(z.place) + (z.area ? " / " + z.area : ""); }
function itemName(code) { return S.names.get(code) || ""; }
// 棚卸しを始めたときの STORES の数（全部の場所の合計）
function stockText(code) { const q = S.stock.get(code); return q === undefined ? "" : `STORES（開始時・全部の場所）：${q} 個`; }

// asiac のラベル（200＋日付6桁＋連番3桁＋チェック数字）か品番（A＋9桁）を品番にそろえる
function toCode(raw) {
  raw = String(raw || "").normalize("NFKC").trim().toUpperCase();
  if (/^\d{9}$/.test(raw)) raw = "A" + raw;  // 品番は A を省いて数字9桁だけでもよい
  if (/^\d{13}$/.test(raw)) {
    let s = 0;
    for (let i = 0; i < 12; i++) s += +raw[i] * (i % 2 ? 3 : 1);
    if ((10 - s % 10) % 10 !== +raw[12]) return { ok: false, why: "読み間違い（チェック数字が合わない）" };
    if (!raw.startsWith("200")) return { ok: false, why: "asiac のラベルではない（メーカーのバーコードなど）" };
    raw = "A" + raw.slice(3, 12);
  }
  if (!/^A\d{9}$/.test(raw)) return { ok: false, why: "品番の形（A＋9桁）ではない" };
  const y = 2000 + +raw.slice(1, 3), m = +raw.slice(3, 5), d = +raw.slice(5, 7);
  const dt = new Date(y, m - 1, d);
  if (dt.getMonth() !== m - 1 || dt.getDate() !== d) return { ok: false, why: "品番の日付の部分がおかしい" };
  return { ok: true, code: raw };
}

// ---- 窓口との話 ----
class NetError extends Error {}
async function call(op, body = {}) {
  let res;
  try {
    res = await fetch(CONFIG.endpoint, {
      method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(Object.assign({ op }, S.token && op !== "login" ? { token: S.token } : {}, body)),
      redirect: "follow", credentials: "omit", cache: "no-store",
    });
  } catch (e) { throw new NetError("電波が届かないか、窓口につながりません。"); }
  let j;
  try { j = await res.json(); } catch (e) { throw new NetError("窓口の返事が読めませんでした。"); }
  if (!j || typeof j !== "object" || typeof j.ok !== "boolean") throw new NetError("窓口の返事の形が違います。");
  if (!j.ok && j.error === "no_login") { logout(j.message); throw new Error(j.message); }
  return j;
}
async function must(op, body) {
  const j = await call(op, body);
  if (!j.ok) throw new Error(j.message || "断られました。");
  return j;
}

// ---- ログイン ----
let nonce = hex(16);
function setupLogin() {
  show("vLogin");
  $("logout").hidden = true;
  $("who").textContent = "";
  if (!CONFIG.endpoint) { $("loginMsg").textContent = "まだ窓口の住所が設定されていません（config.js）。"; return; }
  if (CONFIG.devLogin) {
    $("devLogin").hidden = false;
    // 手元の試験用の窓口だけが受け付ける形（本物の窓口は Google に確かめるので通らない）
    $("devLogin").onclick = () => doLogin("dev:" + (prompt("開発用のメールアドレス", "manager@example.com") || "") + ":" + nonce);
    return;
  }
  if (!CONFIG.clientId) { $("loginMsg").textContent = "まだログインの設定（クライアント ID）がありません（config.js）。"; return; }
  const s = h("script", { src: "https://accounts.google.com/gsi/client", async: "" });
  s.onload = () => {
    google.accounts.id.initialize({
      client_id: CONFIG.clientId, nonce, auto_select: false, cancel_on_tap_outside: true,
      callback: r => doLogin(r.credential),
    });
    google.accounts.id.renderButton($("gsiButton"), { theme: "outline", size: "large", text: "signin_with", locale: "ja" });
  };
  s.onerror = () => { $("loginMsg").textContent = "Google のログインの部品を読み込めませんでした。電波を確かめて開き直してください。"; };
  document.head.append(s);
}
async function doLogin(idToken) {
  $("loginMsg").textContent = "確かめています…";
  try {
    const j = await must("login", { id_token: idToken, nonce });
    nonce = hex(16); // 一度限り
    if (!CONFIG.devLogin) google.accounts.id.initialize({ client_id: CONFIG.clientId, nonce, callback: r => doLogin(r.credential) });
    S.token = j.token; S.email = j.email; S.name = j.name; S.role = j.role;
    $("who").textContent = `${j.name || j.email}（${j.role === "manager" ? "店長" : "スタッフ"}）`;
    $("logout").hidden = false;
    $("loginMsg").textContent = "";
    await loadHome();
  } catch (e) {
    nonce = hex(16);
    if (!CONFIG.devLogin && window.google) google.accounts.id.initialize({ client_id: CONFIG.clientId, nonce, callback: r => doLogin(r.credential) });
    $("loginMsg").textContent = e.message;
  }
}
function logout(msg) {
  stopCamera();
  S.token = null; S.zone = null;
  setupLogin();
  if (msg) banner(msg, true);
}

// ---- ホーム ----
async function loadHome() {
  banner("");
  const j = await must("me");
  S.places = j.places; S.labelKinds = j.label_kinds; S.session = j.session; S.myZones = j.my_zones; S.recount = j.recount || [];
  const info = $("sessionInfo");
  if (!S.session) info.textContent = "いまは棚卸しがありません（PC で始めると、ここに出ます）。";
  else {
    info.textContent = `${S.session.id}　${S.session.status}${S.session.trial ? "（試し）" : ""}　場所：${S.session.places.map(placeName).join("、")}`;
    if (!S.names.size || S.namesFor !== S.session.id) {
      const sn = await must("snapshot", { session_id: S.session.id });
      S.names = new Map(sn.items.map(x => [x[0], x[1]]));
      S.stock = new Map(sn.items.filter(x => typeof x[2] === "number").map(x => [x[0], x[2]]));
      S.namesFor = S.session.id;
    }
  }
  const ul = $("myZones"); ul.textContent = "";
  if (!S.myZones.length) ul.append(h("li", { class: "small" }, "担当の場所はまだありません（店長が割り当てます）。"));
  for (const z of S.myZones) {
    const n = queue(z).length;
    ul.append(h("li", {}, h("span", {}, zoneName(z), " ", h("span", { class: "tag" }, z.status), n ? h("span", { class: "tag" }, `未送信 ${n}`) : null),
      h("button", { class: "main", on: { click: () => openZone(z) } }, "開く")));
  }
  $("toManager").hidden = S.role !== "manager";
  show("vHome");
}

// ---- 端末にためる記録（未送信） ----
function qKey(z) { return `asiac-tana:${S.email}:${S.session?.id}:${z.place}:${z.area}`; }
function queue(z) { try { return JSON.parse(localStorage.getItem(qKey(z)) || "[]"); } catch { return []; } }
function saveQueue(z, q) { try { localStorage.setItem(qKey(z), JSON.stringify(q)); } catch {} }
let sending = false, failed = [];
function enqueue(op, body) {
  const z = S.zone;
  const item = { op, body: Object.assign({ op_id: hex(16), session_id: S.session.id, place: z.place, area: z.area }, body) };
  const q = queue(z); q.push(item); saveQueue(z, q);
  renderQueue();
  pump();
  return item;
}
async function pump() {
  if (sending || !S.zone) return;
  sending = true;
  const z = S.zone;
  try {
    while (S.zone === z) {
      const q = queue(z);
      if (!q.length) break;
      const it = q[0];
      let j;
      try {
        j = await call(it.op, it.body);
      } catch (e) {
        if (!(e instanceof NetError)) throw e;
        // 届いたか分からない → 同じ番号で窓口に聞く
        try {
          const c = await call("check_op", { op_id: it.body.op_id });
          if (c.ok && c.found) { j = { ok: true, op_id: it.body.op_id, again: true }; }
        } catch {}
        if (!j) { banner("電波が弱いので、記録を端末にためています。つながったら自動で送ります。"); setTimeout(pump, 5000); break; }
      }
      const rest = queue(z).filter(x => x.body.op_id !== it.body.op_id);
      if (j.ok && (j.op_id === it.body.op_id || j.again)) {
        saveQueue(z, rest); banner("");
      } else if (!j.ok) {
        // 断られた記録は、ためずに知らせる（同じものを送り直しても断られるため）
        failed.push({ it, msg: j.message }); saveQueue(z, rest);
        beep(2);
      } else {
        banner("窓口の返事が合いません。もう一度送ります。", true); setTimeout(pump, 5000); break;
      }
      renderQueue();
    }
  } finally {
    sending = false;
    renderQueue();
    if (S.zone === z) refreshRecords();
  }
}
function renderQueue() {
  if (!S.zone) return;
  const n = queue(S.zone).length;
  const qi = $("queueInfo");
  qi.textContent = n ? `未送信 ${n} 件（スマホにためています。つながると自動で送ります）` : "✓ すべて送信済み";
  qi.classList.toggle("wait", n > 0);
  $("zoneDone").disabled = n > 0 || S.zone.status !== "数え中";
  const f = $("failInfo");
  f.hidden = !failed.length;
  const what = it => it.op === "label_mark" ? "ラベルの交換" : it.op === "void" ? "取り消し" : `${it.body.code || "不明品"} ×${it.body.qty || ""}`;
  f.textContent = failed.map(x => `送れなかった記録：${what(x.it)} … ${x.msg}`).join("\n");
}

// ---- 区画を数える ----
async function openZone(z) {
  S.zone = Object.assign({}, z); failed = [];
  $("zoneTitle").textContent = zoneName(z);
  show("vZone");
  renderZone();
  renderQueue();
  refreshRecords();
  pump();
}
function renderZone() {
  const z = S.zone, st = S.session.status;
  $("zoneStatus").textContent = st === "数え直し" ? "数え直し" : z.status;
  $("zoneStart").hidden = !(st === "進行中" && z.status === "未着手");
  const counting = (st === "進行中" && z.status === "数え中") || st === "数え直し";
  $("counting").hidden = !counting;
  $("zoneDone").hidden = st !== "進行中";
  $("recountBox").hidden = st !== "数え直し";
  if (st === "数え直し") {
    const ul = $("recountList"); ul.textContent = "";
    for (const code of S.recount) {
      ul.append(h("li", {}, h("span", {}, h("span", { class: "c" }, code), " ", itemName(code)),
        h("button", { on: { click: () => {
          if (!confirm(`${code} をこの区画で数え終えましたか？（0個のときも押します）`)) return;
          enqueue("recount_done", { code });
          setResult("ok", code, "この区画で数え終えた、と記録しました");
        } } }, "この区画で数え終えた")));
    }
  }
  if (!counting) stopCamera();
}
$("zoneStart").onclick = async () => {
  try {
    await must("zone_start", { session_id: S.session.id, place: S.zone.place, area: S.zone.area });
    S.zone.status = "数え中"; renderZone(); renderQueue();
  } catch (e) { banner(e.message, true); }
};
$("zoneDone").onclick = async () => {
  if (queue(S.zone).length) return banner("未送信の記録があるので、まだ完了にできません。", true);
  if (!confirm(`${zoneName(S.zone)} を完了にしますか？\n完了にすると、この区画にはもう記録できません。`)) return;
  try {
    await must("zone_done", { session_id: S.session.id, place: S.zone.place, area: S.zone.area });
    S.zone.status = "完了"; renderZone(); renderQueue(); stopCamera();
    banner("完了にしました。");
  } catch (e) { banner(e.message, true); }
};
$("backHome").onclick = () => { stopCamera(); S.zone = null; loadHome().catch(e => banner(e.message, true)); };

// 記録の一覧。窓口は新しい順に最大300件を返す。画面には最初30件、「もっと見る」で増やす
let showN = 30;
$("moreRecords").onclick = () => { showN += 50; refreshRecords(); };
function hhmm(at) { return String(at || "").slice(11, 16); }
async function refreshRecords() {
  if (!S.zone) return;
  let j;
  try { j = await must("my_records", { session_id: S.session.id, place: S.zone.place, area: S.zone.area }); }
  catch (e) { return; }
  const ul = $("records"); ul.textContent = "";
  const pendingText = it => it.op === "recount_done" ? `${it.body.code} 数え終えた` : it.op === "label_mark" ? "ラベルの交換が必要" :
    it.op === "void" ? "取り消し" : `${it.body.code || "不明品"} ×${it.body.qty || ""}${it.body.label_kind ? "（ラベル要対応）" : ""}`;
  for (const it of queue(S.zone)) {
    ul.append(h("li", {},
      it.body.code ? h("span", { class: "nm pending" }, itemName(it.body.code) || "写しにない品番") : null,
      h("div", { class: "line2" }, h("span", { class: "t pending" }, "未送信"), h("span", { class: "c pending" }, pendingText(it)))));
  }
  const list = j.records.slice(0, showN);
  for (const r of list) {
    const tags = `${r.label ? "（ラベル要対応）" : ""}${r.round > 1 ? `（数え直し${r.round - 1}）` : ""}`;
    const canVoid = !(S.session.status === "数え直し" && r.round !== S.session.round) && !voidSoon(r.op_id);
    ul.append(h("li", {},
      h("span", { class: "nm" + (r.voided ? " voided" : "") }, itemName(r.code) || "写しにない品番"),
      h("div", { class: "line2" },
        h("span", { class: "t" }, hhmm(r.at)),
        h("span", { class: "c" + (r.voided ? " voided" : "") }, `${r.code} ×${r.qty}`, h("span", { class: "swap-tag" }, tags)),
        r.voided ? h("span", { class: "small acts" }, "取り消し済み") :
          h("span", { class: "acts" },
            (r.label || markedSoon(r.op_id) || voidSoon(r.op_id)) ? null :
              h("button", { class: "small-btn warn", on: { click: () => { if (markLabel(r.op_id, r.code, r.qty)) refreshRecords(); } } }, "ラベル"),
            canVoid ? h("button", { class: "small-btn", on: { click: () => voidRecord(r.op_id, r.code, r.qty) } }, "取り消す") : null))));
  }
  if (!ul.children.length) ul.append(h("li", { class: "small" }, "まだ記録がありません"));
  $("moreRecords").hidden = j.records.length <= showN;
  $("recordsNote").textContent = j.records.length >= 300 ? "新しい300件まで" : (j.records.length > showN ? `新しい${showN}件` : "");
  const uu = $("unknowns"); uu.textContent = "";
  $("unknownHead").hidden = !j.unknown.length;
  for (const u of j.unknown) uu.append(h("li", {}, h("span", {}, `${hhmm(u.at)}　不明品 ×${u.qty}　${u.memo}（${u.kind}）`)));
}
// 「ラベルの交換が必要」を付ける。読んだ記録と同じ列に並べて送るので、あとから押しても、電波が悪くても届く
function markedSoon(opId) { return !!S.zone && queue(S.zone).some(x => x.op === "label_mark" && x.body.target_op_id === opId); }
function voidSoon(opId) { return !!S.zone && queue(S.zone).some(x => x.op === "void" && x.body.target_op_id === opId); }
// 読んだ直後の結果の欄のボタンを、終わった印に置き換える
function resultDone(opId, cls, text) {
  const b = [...$("result").querySelectorAll("[data-op]")].filter(x => x.dataset.op === opId);
  if (!b.length) return;
  if (cls === "undone") b.forEach(x => x.closest(".resacts")?.replaceWith(h("span", { class: cls }, text)));
  else b.filter(x => x.classList.contains("swap")).forEach(x => x.replaceWith(h("span", { class: cls }, text)));
}
// max は記録の数。2以上なら、替える枚数を聞く（最初は全部）
function markLabel(opId, code, max, preset) {  // preset：枚数が決まっていれば聞かない
  if (markedSoon(opId) || voidSoon(opId)) return false;
  let n = preset || max;
  if (max > 1 && !preset) {
    const a = prompt(`${code} の ${max} 個のうち、ラベルを替えるのは何枚ですか？`, String(max));
    if (a === null) return false;
    n = Number(String(a).normalize("NFKC").trim());
    if (!Number.isInteger(n) || n < 1 || n > max) { alert(`1〜${max} で入れてください。`); return false; }
  }
  enqueue("label_mark", { target_op_id: opId, qty: n });
  const done = `ラベル要対応にしました${max > 1 ? `（${n}枚）` : ""}`;
  resultDone(opId, "swap-done", done);
  banner(`${code} を${done}。`);
  setTimeout(() => banner(""), 2500);
  return true;
}
// 取り消し。読んだ記録と同じ列に並べて送る（読んだ記録が先に届いてから取り消しが届く）
function voidRecord(opId, code, qty) {
  if (voidSoon(opId)) return false;
  if (!confirm(`${itemName(code) || code}\n${code} ×${qty} の記録を取り消しますか？`)) return false;
  enqueue("void", { target_op_id: opId, reason: "数え間違い" });
  if (streak.op === opId) { streak.n -= qty; streak.op = ""; }
  resultDone(opId, "undone", `取り消しました（${code} ×${qty}）`);
  return true;
}

// 同じ品番を続けて読んだ数（画面に「続けて n 個目」と出すだけ。記録には使わない）
const streak = { code: "", n: 0, op: "" };

// 品番が決まったら記録する（qty 省略で1個）
function record(code, qty, method, labelKind, labelQty) {
  if (S.session.status === "数え直し" && !S.recount.includes(code)) {
    setResult("ng", code, "この品番は数え直しの対象ではありません。"); beep(2); flash(false); return false;
  }
  const body = { code, qty, method };
  // 2個以上でラベルの交換が必要なら、枚数を聞いてから別に付ける
  const askSwap = !!labelKind && qty > 1;
  if (labelKind && !askSwap) body.label_kind = labelKind;
  const item = enqueue("scan", body);
  const opId = item.body.op_id;
  if (streak.code === code) streak.n += qty; else { streak.code = code; streak.n = qty; }
  streak.op = opId;
  const nm = itemName(code);
  setResult(nm ? "ok" : "warn", `${code} ×${qty}`, nm || "写しにない品番です（記録はします。あとで店長が確かめます）", stockText(code));
  const res = $("result");
  if (streak.n > qty) res.append(h("span", { class: "streak" }, `同じ品番を続けて ${streak.n} 個目`));
  const acts = h("div", { class: "resacts" });
  if (labelKind && !askSwap) acts.append(h("span", { class: "swap-done", "data-op": opId }, "ラベル要対応にしました"));
  else acts.append(h("button", { class: "warn swap", "data-op": opId, on: { click: () => markLabel(opId, code, qty) } }, "ラベルを替える"));
  acts.append(h("button", { "data-op": opId, on: { click: () => voidRecord(opId, code, qty) } }, "取り消す"));
  res.append(acts);
  res.classList.remove("pop"); void res.offsetWidth; res.classList.add("pop");
  flash(true);
  okBadge(nm ? "ok" : "warn", `✓ ${qty}個`, streak.n > qty ? `続けて ${streak.n} 個目` : "");
  if (askSwap) markLabel(opId, code, qty, labelQty);
  beep(nm ? 1 : 2);
  navigator.vibrate?.(60);
  return true;
}
let badgeTimer = 0;
function okBadge(kind, main, sub) {
  const b = $("okBadge");
  if (!running) return;
  b.className = "okbadge" + (kind === "warn" ? " warn" : "");
  b.textContent = ""; b.append(main); if (sub) b.append(h("small", {}, sub));
  b.hidden = false;
  clearTimeout(badgeTimer); badgeTimer = setTimeout(() => { b.hidden = true; }, 900);
}

// ---- カメラ ----
let stream = null, track = null, detector = null, running = false, busy = false;
let seenCode = "", seenAt = 0, waitStart = 0, pausedForQty = false, pendingCode = null;
const canvas = document.createElement("canvas");
const ctx = canvas.getContext("2d", { willReadFrequently: true });

async function makeDetector() {
  const hasNative = "BarcodeDetector" in window &&
    (await window.BarcodeDetector.getSupportedFormats?.().catch(() => []) || []).includes("ean_13");
  if (hasNative) return new window.BarcodeDetector({ formats: ["ean_13"] });
  setResult("note", "読み取りの部品を準備中…（初回だけ数秒）");
  const mod = await import("./vendor/ponyfill.js");
  const wasmUrl = new URL("./vendor/zxing_reader.wasm", import.meta.url).href;
  await mod.prepareZXingModule({
    overrides: { locateFile: (path, prefix) => path.endsWith(".wasm") ? wasmUrl : prefix + path },
    fireImmediately: true,
  });
  const det = new mod.BarcodeDetector({ formats: ["ean_13"] });
  await det.detect(new ImageData(8, 8)).catch(() => {});
  return det;
}
async function startCamera() {
  $("camStart").disabled = true;
  try {
    detector = detector || await makeDetector();
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
  } catch (e) {
    $("camStart").disabled = false;
    return setResult("ng", "カメラが使えません", e && e.name === "NotAllowedError" ? "ブラウザの設定で、このページのカメラを許可してください。" : (e.message || String(e)));
  }
  track = stream.getVideoTracks()[0];
  $("cam").classList.remove("off");
  $("video").srcObject = stream;
  await $("video").play().catch(() => {});
  $("idle").hidden = true; $("guide").hidden = false; $("hint").hidden = false;
  $("camStart").disabled = false; $("camStart").textContent = "カメラを止める";
  setupTools();
  try { await navigator.wakeLock?.request("screen"); } catch {}
  beep(0);
  running = true; waitStart = performance.now(); seenCode = "";
  setResult("note", "ラベルをかざしてください");
  loop();
}
function stopCamera() {
  running = false;
  stream?.getTracks().forEach(t => t.stop());
  stream = null; track = null;
  $("idle").hidden = false; $("guide").hidden = true; $("hint").hidden = true; $("tools").hidden = true; $("slowHint").hidden = true;
  $("okBadge").hidden = true; $("cam").classList.add("off");
  $("camStart").disabled = false; $("camStart").textContent = "カメラを始める";
}
function setupTools() {
  const caps = track.getCapabilities?.() || {};
  $("zoomBox").hidden = !caps.zoom; $("torch").hidden = !caps.torch;
  $("tools").hidden = !caps.zoom && !caps.torch;
  if (caps.zoom) {
    const z = $("zoom");
    z.min = caps.zoom.min; z.max = caps.zoom.max; z.step = caps.zoom.step || 0.1;
    z.value = track.getSettings().zoom || caps.zoom.min;
    z.oninput = () => track.applyConstraints({ advanced: [{ zoom: +z.value }] }).catch(() => {});
  }
  if (caps.torch) {
    let on = false;
    $("torch").onclick = () => { on = !on; track.applyConstraints({ advanced: [{ torch: on }] }).catch(() => {}); $("torch").textContent = on ? "ライトを消す" : "ライト"; };
  }
}
async function loop() {
  if (!running) return;
  const v = $("video");
  if (!busy && !pausedForQty && $("manualPanel").hidden && v.readyState >= 2) {  // 手で入れている間は読まない
    busy = true;
    try {
      // 画面の枠（横80%・縦40%）に当たる所を、元の映像から切り出して読む
      const vw = v.videoWidth, vh = v.videoHeight, box = $("cam").getBoundingClientRect();
      const scale = Math.max(box.width / vw, box.height / vh);
      const shownW = box.width / scale, shownH = box.height / scale;
      const ox = (vw - shownW) / 2, oy = (vh - shownH) / 2;
      const sx = ox + shownW * 0.10, sy = oy + shownH * 0.30, sw = shownW * 0.80, sh = shownH * 0.40;
      canvas.width = Math.round(sw); canvas.height = Math.round(sh);
      ctx.drawImage(v, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      const found = await detector.detect(canvas);
      const now = performance.now();
      if (found.length) onRead(found[0].rawValue, now);
      else if (now - waitStart > 5000) $("slowHint").hidden = false;
    } catch {}
    busy = false;
  }
  requestAnimationFrame(loop);
}
function onRead(raw, now) {
  // 同じバーコードが映り続けている間は数えない。0.5 秒読めない時間があってから、次の1個として数える
  const again = raw === seenCode && now - seenAt < 500;
  seenCode = raw; seenAt = now;
  if (again) return;
  waitStart = now; $("slowHint").hidden = true;
  const c = toCode(raw);
  if (!c.ok) { setResult("ng", raw, c.why); beep(2); flash(false); return; }
  S.lastCode = c.code;
  if ($("mode").value === "qty") {
    pausedForQty = true; pendingCode = c.code;
    const nm = itemName(c.code);
    setResult(nm ? "ok" : "warn", c.code, nm || "写しにない品番です（記録はします）", stockText(c.code));
    $("qty").value = 1; $("qtyBox").hidden = false; $("qty").focus(); $("qty").select();
    flash(true); okBadge("warn", "数を入れてください", "");
    beep(1);
  } else {
    record(c.code, 1, "camera");
  }
}
$("qtyOk").onclick = () => {
  const n = Number($("qty").value);
  if (!Number.isInteger(n) || n < 1 || n > 999) return alert("数は 1〜999 で入れてください。");
  record(pendingCode, n, "camera");
  $("qtyBox").hidden = true; pausedForQty = false; pendingCode = null; seenCode = "";
};
$("qtyCancel").onclick = () => { $("qtyBox").hidden = true; pausedForQty = false; pendingCode = null; setResult("note", "やめました。次をかざしてください"); };
$("camStart").onclick = () => running ? stopCamera() : startCamera();
$("cam").onclick = () => { if (!running && !$("camStart").disabled) startCamera(); };

function setResult(kind, main, note, stock) {
  const el = $("result");
  el.className = "result" + (kind === "ok" ? " ok" : kind === "ng" ? " ng" : kind === "warn" ? " warn" : "");
  el.textContent = "";
  if (kind === "note") return el.append(h("span", { class: "note" }, main));
  el.append(h("span", { class: "code" }, main), h("span", { class: kind === "ok" ? "name" : "note" }, note || ""));
  if (stock) el.append(h("span", { class: "stock" }, stock));
}
function flash(ok) { const g = $("guide"), c = ok ? "hit" : "miss"; g.classList.add(c); setTimeout(() => g.classList.remove(c), 400); }
let audio = null;
function beep(kind) {
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    if (kind === 0) { audio.resume(); return; }
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = kind === 1 ? 1760 : 330; g.gain.value = 0.3;
    o.connect(g); g.connect(audio.destination);
    o.start(); o.stop(audio.currentTime + (kind === 1 ? 0.09 : 0.3));
  } catch {}
}

// ---- 品名で探す ----
function search(text, listEl, pick) {
  listEl.textContent = "";
  text = text.trim();
  if (text.length < 1) return;
  const norm = s => s.normalize("NFKC").toLowerCase();
  const t = norm(text);
  const hits = [];
  for (const [code, name] of S.names) { if (norm(name).includes(t) || code.includes(text.toUpperCase())) { hits.push([code, name]); if (hits.length >= 20) break; } }
  if (!hits.length) listEl.append(h("li", { class: "small" }, "見つかりません"));
  for (const [code, name] of hits) listEl.append(h("li", {}, h("span", {}, h("span", { class: "c" }, code), " ", name), h("button", { class: "small-btn", on: { click: () => pick(code) } }, "これ")));
}

// ---- 手で入れる ----
$("manualBtn").onclick = () => { $("manualPanel").hidden = false; $("manualCode").focus(); };
$("manualClose").onclick = () => { $("manualPanel").hidden = true; };
$("manualCode").oninput = () => { const c = toCode($("manualCode").value); $("manualName").textContent = c.ok ? [itemName(c.code) || "写しにない品番です", stockText(c.code)].filter(Boolean).join("　") : ""; };
$("searchName").oninput = () => search($("searchName").value, $("searchList"), code => { $("manualCode").value = code; $("manualCode").oninput(); $("searchList").textContent = ""; });
// ラベルの交換にチェックすると枚数の欄が出る。枚数は、自分で変えるまでは「数」と同じにしておく
let swapQtyTouched = false;
function syncSwapBox() {
  $("manualSwapBox").hidden = !$("manualSwap").checked;
  if (!swapQtyTouched) $("manualSwapQty").value = $("manualQty").value || 1;
}
$("manualSwap").onchange = syncSwapBox;
$("manualQty").oninput = syncSwapBox;
$("manualSwapQty").oninput = () => { swapQtyTouched = true; };
$("manualOk").onclick = () => {
  const c = toCode($("manualCode").value);
  if (!c.ok) return alert("品番が正しくありません：" + c.why);
  const n = Number($("manualQty").value.trim() || 1);  // 空なら1個
  if (!Number.isInteger(n) || n < 1 || n > 999) return alert("数は 1〜999 で入れてください。");
  const swap = $("manualSwap").checked;
  let k = 0;
  if (swap) {
    k = Number($("manualSwapQty").value.trim() || n);
    if (!Number.isInteger(k) || k < 1 || k > n) return alert(`替えるラベルの枚数は 1〜${n} で入れてください。`);
  }
  const method = $("searchName").value.trim() ? "search" : "manual";
  if (record(c.code, n, method, swap ? LABEL_SWAP : "", k)) {
    $("manualCode").value = ""; $("manualQty").value = 1; $("searchName").value = ""; $("manualName").textContent = ""; $("searchList").textContent = "";
    $("manualSwap").checked = false; swapQtyTouched = false; syncSwapBox();
  }
};

// ---- ラベル要対応の一覧 ----
$("toLabels").onclick = () => loadLabels().catch(e => banner(e.message, true));
$("labelsBack").onclick = () => loadHome().catch(e => banner(e.message, true));
async function loadLabels() {
  const j = await must("labels");
  const box = $("labelGroups"); box.textContent = "";
  const groups = new Map();
  for (const it of j.items) {
    const k = placeName(it.place) + (it.area ? " / " + it.area : "");
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  if (!groups.size) box.append(h("p", { class: "small" }, "ラベル要対応はありません。"));
  for (const [k, items] of groups) {
    const g = h("div", { class: "group" }, h("h3", {}, k));
    for (const it of items) {
      const div = h("div", { class: "item" },
        h("div", { class: "row-between" }, h("span", { class: "c" }, it.code || "不明品"), h("span", { class: "tag" }, it.status)),
        h("div", {}, `${it.name || ""} ×${it.qty}　${it.kind}${it.memo ? "　" + it.memo : ""}`),
        h("div", { class: "small" }, `${it.session_id}　${it.at.replace("T", " ")}`));
      if (it.status === "要対応" || it.status === "品番決定") {
        div.append(h("button", { on: { click: async () => {
          try { await must("relabeled", { issue_op_id: it.op_id }); loadLabels(); } catch (e) { banner(e.message, true); }
        } } }, "貼り直し済み"));
      }
      if (it.status === "不明品" && S.role === "manager" && S.session && it.session_id === S.session.id) {
        const inp = h("input", { type: "text", placeholder: "品番 A＋9桁", autocapitalize: "characters" });
        const resolve = async (decision, code) => {
          try {
            await must("resolve_unknown", { op_id: hex(16), session_id: S.session.id, issue_op_id: it.op_id, decision, code });
            loadLabels();
          } catch (e) { banner(e.message, true); }
        };
        div.append(h("div", { class: "row" }, inp, h("button", { class: "main", on: { click: () => {
          const c = toCode(inp.value);
          if (!c.ok) return alert("品番が正しくありません：" + c.why);
          if (confirm(`${c.code}（${itemName(c.code) || "写しにない品番"}）×${it.qty} として数えますか？`)) resolve("code", c.code);
        } } }, "この品番だった")),
        h("div", { class: "btns" },
          h("button", { on: { click: () => confirm("売り物ではない（数に入れない）にしますか？") && resolve("not_for_sale") } }, "売り物ではない"),
          h("button", { on: { click: () => confirm("分からない（数に入れない）にしますか？") && resolve("unknown") } }, "分からない")));
      }
      g.append(div);
    }
    box.append(g);
  }
  show("vLabels");
}

// ---- 店長 ----
$("toManager").onclick = () => loadManager().catch(e => banner(e.message, true));
$("managerBack").onclick = () => loadHome().catch(e => banner(e.message, true));
async function loadManager() {
  if (!S.session) { banner("進行中の棚卸しがありません。", true); return; }
  const [p, st] = await Promise.all([must("progress", { session_id: S.session.id }), must("staff")]);
  $("progInfo").textContent = `${p.session.id}　${p.session.status}${p.session.trial ? "（試し）" : ""}　不明品（未片付け）${p.unknown_left} 件`;
  const ul = $("progZones"); ul.textContent = "";
  const done = new Set(p.zones.map(z => z.place));
  for (const pl of p.session.places) if (!done.has(pl)) ul.append(h("li", {}, h("span", {}, placeName(pl)), h("span", { class: "tag" }, "担当なし")));
  for (const z of p.zones) {
    const li = h("li", {}, h("span", {}, zoneName(z), "　", z.name, "　", h("span", { class: "small" }, `${z.items} 個`)), h("span", { class: "tag" }, z.status));
    if (z.status === "完了" && p.session.status === "進行中") {
      li.append(h("button", { class: "small-btn", on: { click: async () => {
        if (!confirm(`${zoneName(z)} を「数え中」に戻しますか？`)) return;
        try { await must("reopen_zone", { session_id: S.session.id, place: z.place, area: z.area }); loadManager(); } catch (e) { banner(e.message, true); }
      } } }, "数え中に戻す"));
    }
    ul.append(li);
  }
  const ps = $("asPlace"); ps.textContent = "";
  for (const pl of p.session.places) ps.append(h("option", { value: pl }, placeName(pl)));
  for (const id of ["asStaff", "rvStaff"]) {
    const s = $(id); s.textContent = "";
    for (const x of st.staff) s.append(h("option", { value: x.email }, `${x.name || x.email}（${x.email}）`));
  }
  show("vManager");
}
$("asOk").onclick = async () => {
  try {
    await must("assign", { place: $("asPlace").value, area: $("asArea").value.trim(), email: $("asStaff").value });
    $("asArea").value = ""; banner("割り当てました。"); loadManager();
  } catch (e) { banner(e.message, true); }
};
$("rvOk").onclick = async () => {
  const email = $("rvStaff").value;
  if (!confirm(`${email} のログインを無効にしますか？`)) return;
  try { await must("revoke", { email }); banner("無効にしました。"); } catch (e) { banner(e.message, true); }
};

// ---- はじめ ----
$("logout").onclick = () => logout();
$("reload").onclick = () => loadHome().catch(e => banner(e.message, true));
$("ver").textContent = "版 " + VERSION;
window.addEventListener("online", () => pump());
if (!navigator.mediaDevices?.getUserMedia) banner("このブラウザではカメラが使えません。iPhone は Safari、Android は Chrome で開いてください。", true);
setupLogin();
