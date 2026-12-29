import { loadAll, focusRuns, longest, minutes, progress, viewerLink } from "./shared.js";
const $ = (id) => document.getElementById(id);
const num = (n) => Math.round(n).toLocaleString("ko-KR");
const UNIT = { chars: "글자", words: "단어", lines: "줄" };
const view = { period: "day", metric: "chars", at: midnight(new Date()) };
function midnight(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
const time = (s) => { s = Math.round(s); return s < 60 ? `${s}초` : s < 3600 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${Math.floor(s / 3600)}시간 ${Math.floor(s % 3600 / 60)}분`; };
const wpm = (b) => (b.ownSeconds ? num(b.ownWords / b.ownSeconds * 60) : "–"); // 소리로 들은 것은 속도에서 뺀다

function buckets() {
  const y = view.at.getFullYear(), m = view.at.getMonth(), d = view.at.getDate();
  const mk = (a, b, label, name) => ({ from: +a, to: +b, label, name, chars: 0, words: 0, lines: 0, seconds: 0, ownWords: 0, ownSeconds: 0 });
  if (view.period === "day") return Array.from({ length: 24 }, (_, h) => mk(new Date(y, m, d, h), new Date(y, m, d, h + 1), String(h), `${h}시~${h + 1}시`));
  return Array.from({ length: new Date(y, m + 1, 0).getDate() }, (_, i) => mk(new Date(y, m, i + 1), new Date(y, m, i + 2), String(i + 1), `${m + 1}월 ${i + 1}일`));
}

// 기록 하나가 두 시간대에 걸치면 읽은 시간에 비례해 나눈다.
function fill(bs, records) {
  let missing = false;
  for (const r of records) {
    const end = r.at, start = r.at - r.seconds * 1000;
    if (end <= bs[0].from || start >= bs.at(-1).to) continue;
    if (r.lines === undefined) missing = true;
    for (const b of bs) {
      const part = (Math.min(end, b.to) - Math.max(start, b.from)) / (end - start);
      if (part > 0) for (const k of ["chars", "words", "lines", "seconds"]) b[k] += (r[k] || 0) * part;
      if (part > 0 && !r.tts) { b.ownWords += r.words * part; b.ownSeconds += r.seconds * part; }
    }
  }
  return missing;
}

function draw(bs) {
  const W = 872, H = 300, L = 52, B = 26, T = 22, k = view.metric;
  const max = Math.max(...bs.map((b) => b[k]));
  const raw = Math.max(max, 4) / 4, p = 10 ** Math.floor(Math.log10(raw));
  const tick = Math.max(1, [1, 2, 2.5, 5, 10].map((s) => s * p).find((s) => s >= raw && Number.isInteger(s)) || Math.ceil(raw));
  const top = tick * 4, Y = (v) => T + (H - T - B) * (1 - v / top), step = (W - L) / bs.length, w = Math.min(24, step - 4);
  let s = "";
  for (let i = 0; i <= 4; i++) s += `<line x1="${L}" x2="${W}" y1="${Y(i * tick)}" y2="${Y(i * tick)}" stroke="${i ? "#e9eeee" : "#aeb9bb"}"/><text x="${L - 8}" y="${Y(i * tick) + 4}" text-anchor="end">${num(i * tick)}</text>`;
  const peak = max ? bs.findIndex((b) => b[k] === max) : -1;
  bs.forEach((b, i) => {
    const x = L + i * step, cx = x + step / 2, y = Y(b[k]), h = Y(0) - y, r = Math.min(4, h);
    s += `<g data-i="${i}" ${b.seconds ? `tabindex="0" role="img" aria-label="${b.name} ${num(b[k])}${UNIT[k]}"` : ""}><rect class="hit" x="${x}" y="${T}" width="${step}" height="${H - T - B}"/>`;
    if (h > 0) s += `<path class="col" d="M${cx - w / 2} ${Y(0)}V${y + r}q0 ${-r} ${r} ${-r}H${cx + w / 2 - r}q${r} 0 ${r} ${r}V${Y(0)}Z"/>`;
    if (i === peak) s += `<text class="v" x="${cx}" y="${y - 6}" text-anchor="middle">${num(b[k])}</text>`;
    s += "</g>";
    if (view.period === "day" ? i % 3 === 0 : i === 0 || (i + 1) % 5 === 0) s += `<text x="${cx}" y="${H - 8}" text-anchor="middle">${b.label}${view.period === "day" ? "시" : "일"}</text>`;
  });
  $("chart").innerHTML = `<svg viewBox="0 0 ${W} ${H}">${s}</svg>`;
  for (const g of $("chart").querySelectorAll("g")) {
    const b = bs[g.dataset.i];
    const on = () => {
      if (!b.seconds) return;
      $("tip").textContent = `${b.name}\n${num(b.chars)}글자, ${num(b.words)}단어, ${num(b.lines)}줄\n${time(b.seconds)} 읽음, ${wpm(b)} 단어/분`;
      $("tip").hidden = false;
      const f = $("chart").parentNode.getBoundingClientRect(), c = (g.querySelector(".col") || g).getBoundingClientRect(), half = $("tip").offsetWidth / 2;
      $("tip").style.left = Math.max(half, Math.min(c.left + c.width / 2 - f.left, f.width - half)) + "px";
      $("tip").style.top = c.top - f.top - 26 + "px";
    };
    g.onpointerenter = on; g.onfocus = on;
    g.onpointerleave = g.onblur = () => { $("tip").hidden = true; };
  }
}

let all = [];
async function render() {
  const { records, papers, notes } = await loadAll();
  all = records;
  const bs = buckets(), missing = fill(bs, all), day = view.period === "day", now = new Date();
  for (const id of ["period", "metric"]) for (const b of $(id).children) b.setAttribute("aria-pressed", b.dataset.v === view[id]);
  $("range").textContent = view.at.toLocaleDateString("ko-KR", day ? { month: "long", day: "numeric", weekday: "short" } : { year: "numeric", month: "long" });
  $("next").disabled = bs.at(-1).to > +now;
  const t = bs.reduce((a, b) => { for (const k in a) a[k] += b[k]; return a; }, { chars: 0, words: 0, lines: 0, seconds: 0, ownWords: 0, ownSeconds: 0 });
  $("tiles").replaceChildren(...[["글자", num(t.chars)], ["단어", num(t.words)], ["줄", num(t.lines)], ["읽은 시간", time(t.seconds)], ["평균 단어/분", wpm(t)], ["최장 연속 집중", minutes(longest(focusRuns(all), bs[0].from, bs.at(-1).to))]].map(([a, b]) => {
    const d = document.createElement("div"), s = document.createElement("span"), v = document.createElement("b");
    s.textContent = a; v.textContent = b; d.append(s, v); return d;
  }));
  $("cap").textContent = `${day ? "시간" : "날짜"}별 읽은 ${UNIT[view.metric]} 수`;
  $("note").textContent = !t.seconds ? "이 기간에는 읽은 기록이 없어요." : missing ? "업데이트 전에 잰 기록에는 줄 수가 없어서 줄은 더 적게 나와요." : "";
  $("tip").hidden = true;
  draw(bs);
  $("th").textContent = day ? "시간" : "날짜";
  $("rows").replaceChildren(...bs.filter((b) => b.seconds).map((b) => {
    const tr = document.createElement("tr");
    for (const c of [b.name, num(b.chars), num(b.words), num(b.lines), time(b.seconds), wpm(b)]) tr.insertCell().textContent = c;
    return tr;
  }));
  $("csv").disabled = !all.length;
  $("papers").hidden = !papers.length;
  $("prows").replaceChildren(...papers.map((p) => {
    const tr = document.createElement("tr"), name = document.createElement("a");
    name.textContent = p.title;
    name.href = viewerLink(p);
    tr.insertCell().append(name);
    for (const c of [progress(p), notes.filter((n) => n.key === p.key).length || "–", time(all.reduce((a, r) => a + (r.paper === p.key ? r.seconds : 0), 0)), new Date(p.at).toLocaleDateString("ko-KR", { month: "long", day: "numeric" })]) tr.insertCell().textContent = c;
    return tr;
  }));
}
for (const id of ["period", "metric"]) $(id).onclick = (e) => { const v = e.target.dataset.v; if (v) { view[id] = v; render(); } };
const move = (n) => {
  const a = view.at;
  view.at = view.period === "day" ? new Date(a.getFullYear(), a.getMonth(), a.getDate() + n) : new Date(a.getFullYear(), a.getMonth() + n, 1);
  if (view.at > new Date()) view.at = midnight(new Date());
  render();
};
$("prev").onclick = () => move(-1);
$("next").onclick = () => move(1);
$("csv").onclick = () => {
  const q = (s) => { s = String(s); return `"${(/^[=+\-@]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`; };
  const rows = all.map((r) => [q(new Date(r.at).toLocaleString("sv-SE")), q(r.title), q(r.url || ""), r.chars, r.words, r.lines ?? "", r.seconds.toFixed(1), Math.round(r.words / r.seconds * 60), r.tts ? "소리" : "눈"].join(","));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\ufeff끝난 시각,문서,링크,글자,단어,줄,초,단어/분,방식\r\n" + rows.join("\r\n")], { type: "text/csv" }));
  a.download = "읽기기록.csv"; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
// 이 화면을 연 뷰어 탭으로 돌아가고 이 탭은 닫는다. 그 탭이 없어졌으면 논문을 여기서 다시 연다.
const params = new URLSearchParams(location.search);
$("back").hidden = !params.has("from");
$("back").onclick = async () => {
  const found = await chrome.runtime.sendMessage({ focusViewer: params.get("from") }).catch(() => false);
  if (found) { const me = await chrome.tabs.getCurrent(); await chrome.tabs.remove(me.id); return; }
  const url = params.get("file"), key = params.get("local");
  location.href = url || key ? viewerLink({ url, key }) : "viewer.html";
};
chrome.storage.onChanged.addListener(render);
render();
