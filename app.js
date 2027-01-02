// asiac 棚卸しの画面（設計図 v4 の 9章）。見た目は Codex のデザイン案（2026-11-28）。
// - 通行証はメモリにだけ置く（画面を閉じたらログインし直し）。
// - 記録は送る前に端末にためる（本人・棚卸し・場所・区画ごと）。届いたと確かめたら消す。
// - 表示する文字は textContent だけで入れる。
import { CONFIG } from "./config.js";

const VERSION = "2027-01-02b";
const LABEL_SWAP = "交換が必要";  // 読めたけれど貼り替えたい（種類は選ばない）
const $ = id => document.getElementById(id);
const S = {
  token: null, email: "", name: "", role: "", session: null, zones: [], recount: [],
  places: {}, labelKinds: [], names: new Map(), stock: new Map(), price: new Map(), counts: new Map(), zone: null, lastCode: null,
  sub: "",   // 数える画面の中の表示：scan / manual / records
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
  for (const v of ["vLogin", "vHome", "vZone", "vLabels"]) $(v).hidden = v !== view;
  $("topbar").hidden = view === "vZone";  // 数える画面では、場所と送信の状態を一番上に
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
function priceText(code) { const p = S.price.get(code); return p === undefined ? "" : `¥${p.toLocaleString("ja-JP")}`; }
// ---- これまでにどの場所でいくつ数えたか（全員の分。送った記録は窓口から、まだ送っていない自分の記録はスマホから） ----
let countsTimer = 0;
async function loadCounts() {
  clearTimeout(countsTimer);
  if (!S.session) return;
  try {
    const j = await must("counts", { session_id: S.session.id });
    S.counts = new Map(Object.entries(j.items || {}));
    refreshCountViews();
  } catch {}
}
function scheduleCounts(ms) { clearTimeout(countsTimer); countsTimer = setTimeout(loadCounts, ms); }
function countsOf(code) {
  const m = new Map();
  for (const [p, a, n] of S.counts.get(code) || []) m.set(p + "|" + a, (m.get(p + "|" + a) || 0) + n);
  if (S.zone) for (const it of queue(S.zone)) {
    if (it.op !== "scan" || it.body.code !== code) continue;
    const k = S.zone.place + "|" + S.zone.area;
    m.set(k, (m.get(k) || 0) + it.body.qty);
  }
  return m;
}
// short：検索の結果用（合計だけ）
function countedText(code, short) {
  const m = countsOf(code);
  const here = S.zone ? S.zone.place + "|" + S.zone.area : "";
  const keys = [...m.keys()].filter(k => m.get(k) > 0).sort((a, b) => (b === here) - (a === here));
  if (!keys.length) return short ? "" : "これまでの確認：まだありません";
  const total = keys.reduce((t, k) => t + m.get(k), 0);
  if (short) return `確認済み 合計${total}個`;
  const parts = keys.map(k => { const [p, a] = k.split("|"); return `${k === here ? "この区画" : placeName(p) + (a ? "/" + a : "")} ${m.get(k)}個`; });
  return `これまでの確認：合計 ${total}個（${parts.join("・")}）`;
}
function refreshCountViews() {
  if (S.sub === "scan" && last) renderResult();
  if (S.sub === "manual") { showChosen(); if ($("searchName").value.trim()) runSearch(); }
}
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
// nonce は開くたびに1つだけ。Google の部品は initialize を2回目から無視することがあり、
// 途中で nonce を替えると「照合に失敗」がずっと続くため、ログアウトのときは画面を開き直す。
const nonce = hex(16);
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
    S.token = j.token; S.email = j.email; S.name = j.name; S.role = j.role;
    $("who").textContent = `${j.name || j.email}（${j.role === "manager" ? "店長" : "スタッフ"}）`;
    $("logout").hidden = false;
    $("loginMsg").textContent = "";
    await loadHome();
  } catch (e) {
    $("loginMsg").textContent = e.message;
  }
}
function logout(msg) {
  stopCamera();
  S.token = null; S.zone = null;
  if (!CONFIG.devLogin) {
    // 新しい nonce でログインし直せるように開き直す（未送信の記録は端末に残っている）
    try { sessionStorage.setItem("logoutMsg", msg || ""); } catch {}
    location.reload();
    return;
  }
  setupLogin();
  if (msg) banner(msg, true);
}
// 戻るボタンなどで古い画面がそのまま戻ってきたときも、開き直す
addEventListener("pageshow", e => { if (e.persisted && !CONFIG.devLogin) location.reload(); });

// ---- ホーム ----
async function loadHome() {
  banner("");
  const j = await must("me");
  S.places = j.places; S.labelKinds = j.label_kinds; S.session = j.session; S.zones = j.zones || []; S.recount = j.recount || [];
  const d = new Date();
  $("heroDate").textContent = `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  const info = $("sessionInfo");
  const pill = $("heroState");
  const footId = $("sessionIdFoot");
  if (!S.session) {
    $("heroProgress").textContent = "棚卸しはありません";
    $("zoneCount").textContent = "";
    $("heroBar").style.width = "0%";
    pill.hidden = true;
    info.hidden = false;
    info.textContent = "PC で棚卸しを始めると、ここに出ます。";
    footId.textContent = "";
  } else {
    $("heroProgress").textContent = "今日の棚卸し";
    pill.hidden = false;
    pill.textContent = `${S.session.status}${S.session.trial ? "（試し）" : ""}`;
    info.hidden = true;
    footId.textContent = `（${S.session.id}）`;
    if (!S.names.size || S.namesFor !== S.session.id) {
      const sn = await must("snapshot", { session_id: S.session.id });
      S.names = new Map(sn.items.map(x => [x[0], x[1]]));
      S.stock = new Map(sn.items.filter(x => typeof x[2] === "number").map(x => [x[0], x[2]]));
      S.price = new Map(sn.items.filter(x => typeof x[3] === "number").map(x => [x[0], x[3]]));
      S.namesFor = S.session.id;
    }
  }

  const box = $("myZones"); box.textContent = "";
  const places = S.session ? Object.keys(S.places) : [];
  const list = places.map(pl => S.zones.find(z => z.place === pl && !z.area) || { place: pl, area: "", status: "未着手" });
  for (const z of S.zones) if (z.area && places.includes(z.place)) list.push(z);

  const doneN = list.filter(z => z.status === "完了").length;
  $("zoneCount").textContent = list.length ? `${doneN} / ${list.length} 完了` : "";
  $("heroBar").style.width = list.length ? `${Math.round((doneN / list.length) * 100)}%` : "0%";
  if (!list.length) box.append(h("p", { class: "small" }, "いまは数える場所がありません。"));

  const order = { "数え中": 0, "未着手": 1, "完了": 2 };
  for (const z of list.sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3))) {
    const n = queue(z).length;
    if (z.status === "数え中") {
      const sub = n
        ? `未送信 ${n} 件・開くと送ります`
        : z.name ? `始めた人：${z.name}` : "タップして続きを数える";
      box.append(h("div", { class: "zone-card featured" },
        h("div", { class: "row-between" }, h("h3", {}, zoneName(z)), h("span", { class: "state" }, "● 数え中")),
        h("p", { class: "detail" + (n ? " wait" : "") }, sub),
        h("button", { class: "primary", on: { click: () => openZone(z) } }, "続きを数える →")));
    } else if (z.status === "未着手") {
      box.append(h("button", { class: "zone-card tile", on: { click: () => openZone(z) } },
        h("h3", {}, zoneName(z)),
        n
          ? h("span", { class: "detail wait" }, `未送信 ${n} 件`)
          : h("span", { class: "cta" }, "数え始める ›")));
    } else {
      const mainBtn = h("button", { class: "done-main", on: { click: () => openZone(z) } },
        h("h3", {}, zoneName(z)),
        n
          ? h("span", { class: "detail wait" }, `未送信 ${n} 件`)
          : h("span", { class: "done-badge" }, "✓ 完了・記録"));
      const kids = [mainBtn];
      if (S.role === "manager" && S.session.status === "進行中") {
        kids.push(h("button", { class: "reopen-btn", on: { click: async () => {
          if (!confirm(`${zoneName(z)} を「数え中」に戻しますか？`)) return;
          try { await must("reopen_zone", { session_id: S.session.id, place: z.place, area: z.area }); loadHome(); } catch (e) { banner(e.message, true); }
        } } }, "数え中に戻す"));
      }
      box.append(h("div", { class: "zone-card done" }, ...kids));
    }
  }
  $("rvBox").hidden = S.role !== "manager";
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
  let sentOther = false;  // 取り消しなど、窓口の数が変わるのに返事に数が付かないもの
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
        if (!j) { setTimeout(pump, 5000); break; }
      }
      const rest = queue(z).filter(x => x.body.op_id !== it.body.op_id);
      if (j.ok && (j.op_id === it.body.op_id || j.again)) {
        if (it.op === "scan" && Array.isArray(j.counts)) S.counts.set(it.body.code, j.counts);
        else sentOther = true;
        saveQueue(z, rest);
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
    refreshCountViews();
    scheduleCounts(sentOther ? 1500 : 20000);  // ほかの人の分も、ときどき取り直す
    if (S.zone === z && S.sub === "records") refreshRecords();
  }
}
function renderQueue() {
  if (!S.zone) return;
  const n = queue(S.zone).length;
  const qi = $("queueInfo");
  qi.textContent = n ? `未送信 ${n} 件　スマホに保存済み・つながると自動で送ります` : "✓ 未送信 0件　すべて送信済み";
  qi.classList.toggle("wait", n > 0);
  const counting = S.zone.status === "数え中" && S.session.status === "進行中";
  $("zoneDone").disabled = n > 0 || !counting;
  const fn = $("finishNote");
  fn.textContent = S.zone.status === "完了" ? "✓ この区画は完了しています" : n ? `あと ${n} 件、つながると自動で送ります（送り終わると完了にできます）` : "✓ すべて送信済み。数え忘れがなければ完了にできます";
  fn.classList.toggle("ok", !n);
  const f = $("failInfo");
  f.hidden = !failed.length;
  const what = it => it.op === "label_mark" ? "ラベルの交換" : it.op === "void" ? "取り消し" : `${it.body.code || "不明品"} ×${it.body.qty || ""}`;
  f.textContent = failed.map(x => `送れなかった記録：${what(x.it)} … ${x.msg}`).join("\n");
}

// ---- 区画を数える ----
async function openZone(z) {
  S.zone = Object.assign({}, z); failed = []; last = null; streak.code = ""; streak.n = 0; showN = 30;
  $("zoneTitle").textContent = zoneName(z);
  show("vZone");
  renderZone();
  renderQueue();
  pump();
  loadCounts();
}
function canCount() {
  const z = S.zone, st = S.session.status;
  return (st === "進行中" && z.status === "数え中") || st === "数え直し";
}
// 数える画面の中の表示を切り替える
function setSub(sub) {
  if (sub === "scan" && !canCount()) sub = S.zone.status === "未着手" ? "" : "records";
  S.sub = sub;
  $("subScan").hidden = sub !== "scan";
  $("subManual").hidden = sub !== "manual";
  $("subRecords").hidden = sub !== "records";
  if (sub === "records") {
    stopCamera(); refreshRecords();
    $("toScanTop").hidden = $("toScan").hidden = !canCount();  // 完了した区画には数える画面がない
  }
  if (sub === "scan") { renderResult(); seenCode = ""; }
  window.scrollTo(0, 0);
}
function renderZone() {
  const z = S.zone, st = S.session.status;
  $("zoneStatus").textContent = st === "数え直し" ? "数え直し" : z.status;
  $("zoneStart").hidden = !(st === "進行中" && z.status === "未着手");
  $("zoneDone").hidden = st !== "進行中" || z.status === "完了";
  $("recountBox").hidden = st !== "数え直し";
  if (st === "数え直し") {
    const ul = $("recountList"); ul.textContent = "";
    for (const code of S.recount) {
      ul.append(h("li", {}, h("span", {}, h("span", { class: "c" }, code), " ", itemName(code)),
        h("button", { class: "small-btn", on: { click: () => {
          if (!confirm(`${code} をこの区画で数え終えましたか？（0個のときも押します）`)) return;
          enqueue("recount_done", { code });
          banner(`${code} をこの区画で数え終えた、と記録しました。`);
        } } }, "この区画で数え終えた")));
    }
  }
  if (!canCount()) stopCamera();
  setSub(canCount() ? "scan" : (z.status === "未着手" ? "" : "records"));
}
$("zoneStart").onclick = async () => {
  try {
    await must("zone_start", { session_id: S.session.id, place: S.zone.place, area: S.zone.area });
    S.zone.status = "数え中"; renderZone(); renderQueue();
  } catch (e) { banner(e.message, true); }
};
$("zoneDone").onclick = async () => {
  if (queue(S.zone).length) return banner("未送信の記録があるので、まだ完了にできません。", true);
  if (!confirm(`${zoneName(S.zone)} を完了にしますか？\n数え忘れがないか確かめてください。完了にすると、この場所にはだれも記録できなくなります（いっしょに数えている人がいれば、終わったか確かめてください）。`)) return;
  try {
    await must("zone_done", { session_id: S.session.id, place: S.zone.place, area: S.zone.area });
    S.zone.status = "完了"; stopCamera(); renderZone(); renderQueue();
    banner("完了にしました。");
  } catch (e) { banner(e.message, true); }
};
function goHome() { stopCamera(); clearTimeout(countsTimer); S.zone = null; S.sub = ""; loadHome().catch(e => banner(e.message, true)); }
$("backHome").onclick = goHome;
$("zoneBack").onclick = goHome;
$("navScan").onclick = () => setSub("scan");
$("navRecords").onclick = () => setSub("records");
$("toScan").onclick = () => setSub("scan");
$("toScanTop").onclick = () => setSub("scan");

// ---- 記録・完了 ----
// 窓口は新しい順に最大300件を返す。画面には最初30件、「もっと見る」で増やす
let showN = 30;
$("moreRecords").onclick = () => { showN += 50; refreshRecords(); };
function hhmm(at) { return String(at || "").slice(11, 16); }
async function refreshRecords() {
  if (!S.zone) return;
  let j;
  try { j = await must("my_records", { session_id: S.session.id, place: S.zone.place, area: S.zone.area }); }
  catch (e) { return; }
  const ul = $("records"); ul.textContent = "";
  const counting = canCount();
  for (const it of queue(S.zone)) {
    const b = it.body;
    const text = it.op === "recount_done" ? `${b.code}　この区画で数え終えた` : it.op === "label_mark" ? "ラベルの交換が必要" :
      it.op === "void" ? "取り消し" : `${b.code || "不明品"} ×${b.qty || ""}`;
    ul.append(h("li", { class: "record pending" },
      b.code && it.op === "scan" ? h("h3", {}, itemName(b.code) || "写しにない品番") : null,
      h("div", { class: "record-meta" }, h("b", { class: "mono" }, text)),
      h("span", { class: "record-tag" }, "未送信・スマホに保存済み")));
  }
  for (const r of j.records.slice(0, showN)) {
    const canVoid = counting && !(S.session.status === "数え直し" && r.round !== S.session.round) && !voidSoon(r.op_id);
    const canLabel = counting && !r.label && !markedSoon(r.op_id) && !voidSoon(r.op_id);
    const tags = [r.label ? "ラベル要対応" : "", r.round > 1 ? `数え直し${r.round - 1}` : ""].filter(Boolean).join("・");
    ul.append(h("li", { class: "record" + (r.voided ? " voided" : "") },
      h("h3", {}, itemName(r.code) || "写しにない品番"),
      h("div", { class: "record-meta" }, h("b", { class: "mono" }, `${r.code} ×${r.qty}`), h("time", {}, hhmm(r.at))),
      r.voided ? h("span", { class: "void-tag" }, "取り消し済み") :
        h("div", { class: "record-acts" },
          h("span", { class: "record-tag" }, tags),
          h("div", { class: "buttons" },
            canLabel ? h("button", { class: "warn", on: { click: () => { if (markLabel(r.op_id, r.code, r.qty)) refreshRecords(); } } }, "ラベル") : null,
            canVoid ? h("button", { on: { click: () => { if (voidRecord(r.op_id, r.code, r.qty)) refreshRecords(); } } }, "取り消す") : null))));
  }
  if (!ul.children.length) ul.append(h("li", { class: "small" }, "まだ記録がありません"));
  $("moreRecords").hidden = j.records.length <= showN;
  $("recordsNote").textContent = j.records.length >= 300 ? "新しい順・新しい300件まで表示" : "新しい順";
  const uu = $("unknowns"); uu.textContent = "";
  $("unknownHead").hidden = !j.unknown.length;
  for (const u of j.unknown) uu.append(h("li", { class: "record" }, h("h3", {}, `不明品 ×${u.qty}`), h("p", { class: "small" }, `${hhmm(u.at)}　${u.memo}（${u.kind}）`)));
}

// ---- ラベルの交換・取り消し ----
// 読んだ記録と同じ列に並べて送るので、あとから押しても、電波が悪くても順番どおり届く
function markedSoon(opId) { return !!S.zone && queue(S.zone).some(x => x.op === "label_mark" && x.body.target_op_id === opId); }
function voidSoon(opId) { return !!S.zone && queue(S.zone).some(x => x.op === "void" && x.body.target_op_id === opId); }
// max は記録の数。2以上なら、替える枚数を聞く（最初は全部）。preset：枚数が決まっていれば聞かない
function markLabel(opId, code, max, preset) {
  if (markedSoon(opId) || voidSoon(opId)) return false;
  let n = preset || max;
  if (max > 1 && !preset) {
    const a = prompt(`${itemName(code) || code}\n${max} 個のうち、ラベルを替えるのは何枚ですか？`, String(max));
    if (a === null) return false;
    n = Number(String(a).normalize("NFKC").trim());
    if (!Number.isInteger(n) || n < 1 || n > max) { alert(`1〜${max} で入れてください。`); return false; }
  }
  enqueue("label_mark", { target_op_id: opId, qty: n });
  if (last && last.opId === opId) { last.label = max > 1 ? `ラベル交換 ${n}枚` : "ラベル交換待ち"; renderResActs(); }
  banner(`${code} をラベル要対応にしました${max > 1 ? `（${n}枚）` : ""}。`);
  setTimeout(() => banner(""), 2500);
  return true;
}
function voidRecord(opId, code, qty) {
  if (voidSoon(opId)) return false;
  if (!confirm(`この記録を取り消しますか？\n${itemName(code) || code}\n${code} ×${qty}`)) return false;
  enqueue("void", { target_op_id: opId, reason: "数え間違い" });
  if (streak.op === opId) { streak.n -= qty; streak.op = ""; }
  if (last && last.opId === opId) { last.undone = true; renderResult(); }
  return true;
}

// ---- 読んだ結果 ----
// 同じ品番を続けて読んだ数（画面に「続けて n 個目」と出すだけ。記録には使わない）
const streak = { code: "", n: 0, op: "" };
// 直前の記録（結果の欄のボタンが対象にするもの）
let last = null;  // { opId, code, qty, kind, streakN, label, undone }
function renderResult() {
  const el = $("result");
  if (!last) {
    el.className = "result empty"; el.textContent = "";
    el.append(h("h3", {}, "まだ読んでいません"), h("p", { class: "note" }, "バーコードを枠に入れるだけ。1回読むと、1個ずつ記録します。"));
  } else {
    const nm = itemName(last.code);
    el.className = "result " + (nm ? "ok" : "warn"); el.textContent = "";
    el.append(h("h3", {}, nm || "写しにない品番です（記録はします。あとで店長が確かめます）"),
      h("p", { class: "code mono" }, `${last.code} ×${last.qty}`));
    const st = stockText(last.code);
    if (st) el.append(h("p", { class: "stock" }, st));
    el.append(h("p", { class: "counted" }, countedText(last.code)));
    el.append(last.undone
      ? h("div", { class: "streak done" }, h("span", {}, "この記録は取り消しました"))
      : h("div", { class: "streak" }, h("span", {}, "同じ品番を続けて"), h("b", {}, `${last.streakN}個目`)));
  }
  renderResActs();
}
function renderResActs() {
  const ok = !!last && !last.undone;
  $("resLabel").disabled = !ok || !!last.label;
  $("resLabel").textContent = last?.label ? `✓ ${last.label}` : "◇ ラベルを替える";
  $("resUndo").disabled = !ok;
  $("resUndo").textContent = last?.undone ? "取り消しました" : "↶ 取り消す";
}
// 読めなかった・断ったときの表示（数には入れていない）
function setNote(kind, title, text) {
  const el = $("result");
  el.className = "result " + kind; el.textContent = "";
  el.append(h("h3", {}, title), h("p", { class: "note" }, text || ""));
  last = null; renderResActs();
}
$("resLabel").onclick = () => { if (last) markLabel(last.opId, last.code, last.qty); };
$("resUndo").onclick = () => { if (last) voidRecord(last.opId, last.code, last.qty); };

// 品番が決まったら記録する（qty 省略で1個）
function record(code, qty, method, labelKind, labelQty) {
  if (S.session.status === "数え直し" && !S.recount.includes(code)) {
    setNote("ng", "この品番は数え直しの対象ではありません", code); beep(2); flash(false); return false;
  }
  // STORES（開始時）の数を超えるときは、本当に記録するか聞く（2027-01-02）
  const stock = S.stock.get(code);
  if (stock !== undefined) {
    const sofar = [...countsOf(code).values()].reduce((t, n) => t + n, 0);
    if (sofar + qty > stock) {
      const ok = confirm(`STORES の数より多くなります。\n${itemName(code) || code}\nSTORES（開始時・全部の場所）：${stock}個\nこれまでの確認：${sofar}個 → 記録すると ${sofar + qty}個\n\n読みすぎではありませんか？　本当にあるときだけ OK を押してください。`);
      seenAt = performance.now();  // 確認のあと、映ったままのラベルをすぐ読み直さない
      if (!ok) { setNote("note", "記録しませんでした", `${code}　STORES の数を超えるのでやめました`); beep(2); return false; }
    }
  }
  const body = { code, qty, method };
  // 2個以上でラベルの交換が必要なら、枚数を聞いてから別に付ける
  const askSwap = !!labelKind && qty > 1;
  if (labelKind && !askSwap) body.label_kind = labelKind;
  const item = enqueue("scan", body);
  const opId = item.body.op_id;
  if (streak.code === code) streak.n += qty; else { streak.code = code; streak.n = qty; }
  streak.op = opId;
  last = { opId, code, qty, streakN: streak.n, label: labelKind && !askSwap ? "ラベル交換待ち" : "", undone: false };
  renderResult();
  const res = $("result");
  res.classList.remove("pop"); void res.offsetWidth; res.classList.add("pop");
  const nm = itemName(code);
  flash(true);
  signal(nm ? "ok" : "warn", "✓ 読めた", `＋${qty}個 保存しました`);
  if (askSwap) markLabel(opId, code, qty, labelQty);
  beep(nm ? 1 : 2);
  navigator.vibrate?.(60);
  return true;
}
// 読めた合図（音が鳴らない iPhone でも分かるように、カメラの中に大きく出す）
let signalTimer = 0;
function signal(kind, main, sub) {
  if (!running) return;
  const b = $("okBadge");
  b.className = "signal" + (kind === "warn" ? " warn" : "");
  b.textContent = ""; b.append(h("strong", {}, main)); if (sub) b.append(h("span", {}, sub));
  b.hidden = false; $("cam").classList.add("success");
  clearTimeout(signalTimer);
  signalTimer = setTimeout(() => { b.hidden = true; $("cam").classList.remove("success"); }, 1000);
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
  setNote("note", "読み取りの部品を準備中…", "初回だけ数秒かかります");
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
  if (running) return;
  $("camStart").disabled = true;
  try {
    detector = detector || await makeDetector();
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
  } catch (e) {
    $("camStart").disabled = false;
    return setNote("ng", "カメラが使えません", e && e.name === "NotAllowedError" ? "ブラウザの設定で、このページのカメラを許可してください。" : (e.message || String(e)));
  }
  track = stream.getVideoTracks()[0];
  $("cam").classList.remove("off");
  $("video").srcObject = stream;
  await $("video").play().catch(() => {});
  $("idle").hidden = true; $("guide").hidden = false; $("camLive").hidden = false; $("camTools").hidden = false;
  $("hint").hidden = false; $("slowHint").hidden = true;
  $("camStart").disabled = false; $("camStart").textContent = "Ⅱ カメラを止める"; $("camStart").classList.remove("primary");
  setupTools();
  try { await navigator.wakeLock?.request("screen"); } catch {}
  beep(0);
  running = true; waitStart = performance.now(); seenCode = "";
  renderResult();
  loop();
}
function stopCamera() {
  running = false;
  stream?.getTracks().forEach(t => t.stop());
  stream = null; track = null;
  $("idle").hidden = false; $("guide").hidden = true; $("camLive").hidden = true; $("camTools").hidden = true;
  $("okBadge").hidden = true; $("cam").classList.remove("success"); $("cam").classList.add("off");
  $("camStart").disabled = false; $("camStart").textContent = "▷ カメラを始める"; $("camStart").classList.add("primary");
}
function setupTools() {
  const caps = track.getCapabilities?.() || {};
  $("zoomBtn").hidden = !caps.zoom; $("torch").hidden = !caps.torch;
  if (caps.zoom) {
    // 押すたびに 1× → 2× → 3×（その機種で使える範囲だけ）
    const min = caps.zoom.min || 1, max = caps.zoom.max || 1;
    const steps = [min, 2, 3].filter((v, i) => i === 0 || (v > min && v <= max));
    let i = 0;
    const set = () => { track.applyConstraints({ advanced: [{ zoom: steps[i] }] }).catch(() => {}); $("zoomBtn").textContent = `ズーム ${Math.round(steps[i] * 10) / 10}×`; };
    set();
    $("zoomBtn").onclick = () => { i = (i + 1) % steps.length; set(); };
  }
  if (caps.torch) {
    let on = false;
    $("torch").textContent = "☀ ライト"; $("torch").classList.remove("on");
    $("torch").onclick = () => { on = !on; track.applyConstraints({ advanced: [{ torch: on }] }).catch(() => {}); $("torch").textContent = on ? "☀ ライト 入" : "☀ ライト"; $("torch").classList.toggle("on", on); };
  }
}
async function loop() {
  if (!running) return;
  const v = $("video");
  // 数える表示のときだけ読む（手で入れている間・数を入れている間は読まない）
  if (!busy && !pausedForQty && S.sub === "scan" && v.readyState >= 2) {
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
      else if (now - waitStart > 5000) { $("slowHint").hidden = false; $("hint").hidden = true; }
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
  waitStart = now; $("slowHint").hidden = true; $("hint").hidden = false;
  const c = toCode(raw);
  if (!c.ok) { setNote("ng", "記録していません", `${c.why}（${raw}）`); beep(2); flash(false); return; }
  S.lastCode = c.code;
  if ($("mode").value === "qty") {
    // 数を入れるまでは保存しない
    pausedForQty = true; pendingCode = c.code;
    setNote(itemName(c.code) ? "ok" : "warn", itemName(c.code) || "写しにない品番です（記録はします）", `${c.code}　${stockText(c.code)}`);
    $("qty").value = 1; $("qtyBox").hidden = false; $("resActs").hidden = true;
    flash(true); signal("warn", "数を入れてください", "まだ保存していません");
    beep(1);
  } else {
    record(c.code, 1, "camera");
  }
}
function closeQty() { $("qtyBox").hidden = true; $("resActs").hidden = false; pausedForQty = false; pendingCode = null; seenCode = ""; }
$("qtyOk").onclick = () => {
  const n = Number($("qty").value || 1);
  if (!Number.isInteger(n) || n < 1 || n > 999) return alert("数は 1〜999 で入れてください。");
  const code = pendingCode;
  closeQty();
  record(code, n, "camera");
};
$("qtyCancel").onclick = () => { closeQty(); setNote("note", "やめました", "次のラベルをかざしてください"); };
$("camStart").onclick = () => running ? stopCamera() : startCamera();
$("cam").onclick = () => { if (!running && !$("camStart").disabled) startCamera(); };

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

// ---- − ＋ のボタン ----
document.addEventListener("click", e => {
  const b = e.target.closest("button[data-step]");
  if (!b) return;
  const inp = $(b.dataset.for);
  const min = Number(inp.min) || 1, max = Number(inp.max) || 999;
  inp.value = Math.min(max, Math.max(min, (Number(inp.value) || min) + Number(b.dataset.step)));
  inp.dispatchEvent(new Event("input", { bubbles: true }));
});

// ---- 手で入れる ----
function setTab(search) {
  $("tabCode").classList.toggle("selected", !search); $("tabCode").setAttribute("aria-selected", String(!search));
  $("tabSearch").classList.toggle("selected", search); $("tabSearch").setAttribute("aria-selected", String(search));
  $("codePanel").hidden = search; $("searchPanel").hidden = !search;
  if (search) { $("searchName").focus(); runSearch(); } else $("manualCode").focus();
}
$("tabCode").onclick = () => setTab(false);
$("tabSearch").onclick = () => setTab(true);
let pickedBySearch = false;
function showChosen() {
  const c = toCode($("manualCode").value);
  const box = $("manualChosen");
  box.classList.toggle("none", !c.ok);
  $("manualName").textContent = !$("manualCode").value.trim() ? "品番を入れてください" : c.ok ? (itemName(c.code) || "写しにない品番です（記録はします）") : c.why;
  $("manualStock").textContent = c.ok ? [priceText(c.code), stockText(c.code)].filter(Boolean).join("　") : "";
  $("manualCounted").textContent = c.ok ? countedText(c.code) : "";
}
$("manualCode").oninput = () => { pickedBySearch = false; showChosen(); };
function runSearch() {
  const list = $("searchList"); list.textContent = "";
  const text = $("searchName").value.trim();
  if (!text) return;
  const norm = s => s.normalize("NFKC").toLowerCase();
  const t = norm(text);
  // 値段で探す：数字だけ（¥・円・カンマは無視）なら、その値段の商品も出す
  const digits = t.replace(/[¥￥,円\s]/g, "");
  const yen = /^\d+$/.test(digits) ? Number(digits) : null;
  const byPrice = [], byText = [];
  for (const [code, name] of S.names) {
    if (yen !== null && S.price.get(code) === yen) byPrice.push(code);
    else if (norm(name).includes(t) || code.includes(text.toUpperCase())) byText.push(code);
  }
  const hits = byPrice.concat(byText), MAX = 30;
  for (const code of hits.slice(0, MAX)) {
    list.append(h("button", { type: "button", on: { click: () => {
      $("manualCode").value = code.slice(1); showChosen(); pickedBySearch = true; setTab(false);
    } } }, h("span", { class: "sr-name" }, S.names.get(code), h("b", { class: "price" }, priceText(code) || "値段なし")), h("small", {}, `${code}　${stockText(code)}`), countedText(code, true) ? h("small", { class: "counted" }, countedText(code, true)) : ""));
  }
  if (hits.length > MAX) list.append(h("p", { class: "small" }, `ほかに ${hits.length - MAX} 件あります。言葉を足して絞ってください。`));
  if (!hits.length) list.append(h("p", { class: "small" }, "見つかりません。別の言葉や値段で探してください。"));
}
$("searchName").oninput = runSearch;
// ラベルの交換にチェックすると枚数の欄が出る。枚数は、自分で変えるまでは「数」と同じにしておく
let swapQtyTouched = false;
function syncManual() {
  const n = Number($("manualQty").value) || 1;
  $("manualSwapBox").hidden = !$("manualSwap").checked;
  $("manualSwapQty").max = n;
  if (!swapQtyTouched || Number($("manualSwapQty").value) > n) $("manualSwapQty").value = n;
  $("manualOk").textContent = `${n}個を登録する`;
}
$("manualSwap").onchange = syncManual;
$("manualQty").oninput = syncManual;
$("manualSwapQty").oninput = () => { swapQtyTouched = true; };
function resetManual() {
  $("manualCode").value = ""; $("manualQty").value = 1; $("searchName").value = ""; $("searchList").textContent = "";
  $("manualSwap").checked = false; swapQtyTouched = false; pickedBySearch = false; showChosen(); syncManual();
}
$("manualBtn").onclick = () => { resetManual(); setSub("manual"); setTab(false); };
$("manualClose").onclick = () => setSub("scan");
$("subManual").onsubmit = e => {
  e.preventDefault();
  const c = toCode($("manualCode").value);
  if (!c.ok) return alert("品番が正しくありません：" + c.why);
  const n = Number(String($("manualQty").value).trim() || 1);  // 空なら1個
  if (!Number.isInteger(n) || n < 1 || n > 999) return alert("数は 1〜999 で入れてください。");
  const swap = $("manualSwap").checked;
  let k = 0;
  if (swap) {
    k = Number(String($("manualSwapQty").value).trim() || n);
    if (!Number.isInteger(k) || k < 1 || k > n) return alert(`交換する枚数は 1〜${n} で入れてください。`);
  }
  setSub("scan");  // 結果と「取り消す」を見せるため、数える表示に戻る
  record(c.code, n, pickedBySearch ? "search" : "manual", swap ? LABEL_SWAP : "", k);
};

// ---- ラベル要対応の一覧 ----
$("toLabels").onclick = () => loadLabels().catch(e => banner(e.message, true));
$("labelsBack").onclick = () => loadHome().catch(e => banner(e.message, true));
// 数える場所ごとに分けて見る（""＝全部の場所、2027-01-02）
let labelPlace = "", labelItems = [];
async function loadLabels() {
  const j = await must("labels");
  labelItems = j.items;
  if (S.role === "manager") await loadLabelSheet().catch(e => banner(e.message, true));
  renderLabels();
  show("vLabels");
}
function placeRank(p) { const i = Object.keys(S.places).indexOf(p); return i < 0 ? 99 : i; }
function renderPlaceTabs() {
  const box = $("lbPlaces"); box.textContent = "";
  const cnt = new Map();
  for (const it of labelItems) cnt.set(it.place, (cnt.get(it.place) || 0) + 1);
  for (const it of lsItems) for (const p of Object.keys(it.by_place || {})) if (!cnt.has(p)) cnt.set(p, 0);
  if (labelPlace && !cnt.has(labelPlace)) labelPlace = "";
  const tab = (p, text) => h("button", { class: "chip" + (labelPlace === p ? " on" : ""), on: { click: () => { labelPlace = p; renderLabels(); } } }, text);
  box.append(tab("", `すべて（${labelItems.length}）`));
  for (const p of [...cnt.keys()].sort((a, b) => placeRank(a) - placeRank(b))) box.append(tab(p, `${placeName(p)}（${cnt.get(p)}）`));
}
function renderLabels() {
  renderPlaceTabs();
  if (S.role === "manager") renderLabelSheet();
  const box = $("labelGroups"); box.textContent = "";
  const groups = new Map();
  const shown = labelItems.filter(it => !labelPlace || it.place === labelPlace)
    .sort((a, b) => placeRank(a.place) - placeRank(b.place));
  for (const it of shown) {
    const k = placeName(it.place) + (it.area ? " / " + it.area : "");
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  if (!groups.size) box.append(h("p", { class: "small" }, labelPlace ? `${placeName(labelPlace)}のラベル要対応はありません。` : "ラベル要対応はありません。"));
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
        div.append(h("div", { class: "row" }, inp, h("button", { class: "primary", on: { click: () => {
          const c = toCode(inp.value);
          if (!c.ok) return alert("品番が正しくありません：" + c.why);
          if (confirm(`${c.code}（${itemName(c.code) || "写しにない品番"}）×${it.qty} として数えますか？`)) resolve("code", c.code);
        } } }, "この品番だった")),
        h("div", { class: "two" },
          h("button", { on: { click: () => confirm("売り物ではない（数に入れない）にしますか？") && resolve("not_for_sale") } }, "売り物ではない"),
          h("button", { on: { click: () => confirm("分からない（数に入れない）にしますか？") && resolve("unknown") } }, "分からない")));
      }
      g.append(div);
    }
    box.append(g);
  }
}

// ---- ラベル印刷の表（店長） ----
const LS_HEAD = ["品目名称", "品種名称", "場所", "価格", "品番", "バーコード", "税抜価格"];
let lsItems = [];
// 選んだ場所の分だけ（枚数と記録をその場所の分にする）
function lsView() {
  if (!labelPlace) return lsItems;
  return lsItems.filter(it => it.by_place && it.by_place[labelPlace] && it.by_place[labelPlace].n > 0)
    .map(it => Object.assign({}, it, { qty: it.by_place[labelPlace].n, op_ids: it.by_place[labelPlace].op_ids, places: it.places.filter(p => p.split("/")[0] === labelPlace) }));
}
function lsRows() {  // 1枚＝1行
  const out = [];
  for (const it of lsView()) for (let i = 0; i < it.qty; i++) out.push([it.kind, it.variety, "", it.price === null ? "" : it.price, it.code, it.barcode, ""]);
  return out;
}
async function loadLabelSheet() {
  const j = await must("label_sheet");
  lsItems = j.items; lsWarn = j.warn || "";
}
let lsWarn = "";
function renderLabelSheet() {
  const view = lsView();
  const n = view.reduce((a, x) => a + x.qty, 0);
  $("lsPanel").hidden = false;
  const where = labelPlace ? `${placeName(labelPlace)}：` : "全部の場所：";
  $("lsInfo").textContent = where + (view.length ? `${view.length} 品番・${n} 枚` : "印刷するラベルはありません。") + (lsWarn && view.length ? `　${lsWarn}` : "")
    + (view.some(x => !x.in_master) ? "　黄色の行は台帳にない品番です（品目名称が空）。" : "");
  for (const id of ["lsCopy", "lsCsv", "lsDone"]) $(id).disabled = !view.length;
  const box = $("lsTable"); box.textContent = "";
  if (!view.length) return;
  const tb = h("tbody");
  for (const it of view) tb.append(h("tr", { class: it.in_master ? "" : "no-master" },
    h("td", {}, it.kind), h("td", {}, it.variety), h("td", { class: "num" }, it.price === null ? "" : `¥${it.price.toLocaleString("ja-JP")}`),
    h("td", {}, it.code), h("td", { class: "num" }, `${it.qty}枚`), h("td", {}, it.places.map(p => { const [pl, ar] = p.split("/"); return placeName(pl) + (ar ? "/" + ar : ""); }).join("、"))));
  box.append(h("table", {}, h("thead", {}, h("tr", {}, ...["品目名称", "品種名称", "価格", "品番", "枚数", "場所"].map(x => h("th", {}, x)))), tb));
}
$("lsCopy").onclick = async () => {
  const tsv = [LS_HEAD, ...lsRows()].map(r => r.map(v => String(v).replace(/[\t\r\n]/g, " ")).join("\t")).join("\n");
  try { await navigator.clipboard.writeText(tsv); banner(`${lsRows().length} 枚ぶんをコピーしました。スプレッドシートの A1 に貼り付けてください。`); }
  catch (e) { banner("コピーできませんでした。「CSVで保存」を使ってください。", true); }
};
$("lsCsv").onclick = () => {
  const q = v => { const t = String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const csv = "\ufeff" + [LS_HEAD, ...lsRows()].map(r => r.map(q).join(",")).join("\r\n");
  const d = new Date(), stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const a = h("a", { href: URL.createObjectURL(new Blob([csv], { type: "text/csv" })), download: `ラベル印刷_${stamp}${labelPlace ? "_" + placeName(labelPlace) : ""}.csv` });
  document.body.append(a); a.click(); a.remove();
};
$("lsDone").onclick = async () => {
  const view = lsView(), ops = view.flatMap(x => x.op_ids);
  if (!ops.length || !confirm(`${labelPlace ? placeName(labelPlace) + "の " : ""}${view.length} 品番・${lsRows().length} 枚を「貼り直し済み」にしますか？（印刷して貼り終わってから押してください）`)) return;
  try {
    for (const op of ops) await must("relabeled", { issue_op_id: op });
    banner("貼り直し済みにしました。"); loadLabels();
  } catch (e) { banner(e.message, true); loadLabels(); }
};

// ---- 店長だけ：スマホをなくしたとき ----
$("rvBox").addEventListener("toggle", async () => {
  if (!$("rvBox").open || $("rvStaff").options.length) return;
  try {
    const st = await must("staff");
    for (const x of st.staff) $("rvStaff").append(h("option", { value: x.email }, x.name || x.email));
  } catch (e) { banner(e.message, true); }
});
$("rvOk").onclick = async () => {
  const email = $("rvStaff").value;
  if (!confirm(`${email} のログインを無効にしますか？`)) return;
  try { await must("revoke", { email }); banner("無効にしました。"); } catch (e) { banner(e.message, true); }
};

// ---- はじめ ----
$("logout").onclick = () => { if (confirm("ログアウトしますか？")) logout(); };
$("reload").onclick = () => { S.namesFor = null; loadHome().catch(e => banner(e.message, true)); };  // 名前・値段も取り直す
$("ver").textContent = "版 " + VERSION;
window.addEventListener("online", () => pump());
if (!navigator.mediaDevices?.getUserMedia) banner("このブラウザではカメラが使えません。iPhone は Safari、Android は Chrome で開いてください。", true);
setupLogin();
try { const m = sessionStorage.getItem("logoutMsg"); sessionStorage.removeItem("logoutMsg"); if (m) banner(m, true); } catch {}
