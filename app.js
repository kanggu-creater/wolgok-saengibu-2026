/* 2026 학교생활기록부 기재요령(중) 검색 도우미
   100% 정적 웹 — 서버·API 키 없음. data.js의 조항 색인을 브라우저에서 직접 점수화한다. */
(function () {
  "use strict";

  const D = window.SAENGIBU_DATA;
  if (!D) return;

  const CH = D.chunks;
  const SECTIONS = D.sections;
  const SEC = {};
  SECTIONS.forEach((s) => (SEC[s.id] = s));

  /* ---------------- 텍스트 정규화 ---------------- */
  const STOP = new Set([
    "의", "이", "가", "은", "는", "을", "를", "에", "와", "과", "도", "로", "으로", "에서", "에게",
    "하는", "하다", "한다", "한", "할", "되나요", "인가요", "있나요", "알려줘", "알려", "주세요",
    "어떻게", "무엇", "뭐", "관련", "대해", "대한", "경우", "때", "수", "것", "및", "등", "그", "저",
  ]);

  const SYN = {
    생기부: ["학교생활기록부"],
    생활기록부: ["학교생활기록부"],
    세특: ["세부능력", "특기사항"],
    세부특기: ["세부능력", "특기사항"],
    창체: ["창의적", "체험활동"],
    자율: ["자율", "자치활동"],
    동아리: ["동아리활동"],
    진로: ["진로활동"],
    행특: ["행동특성", "종합의견"],
    학폭: ["학교폭력", "조치상황"],
    병결: ["질병", "결석"],
    미인정: ["미인정", "결석"],
    출결: ["출결상황"],
    지각: ["지각"],
    조퇴: ["조퇴"],
    결과: ["결과"],
    봉사: ["봉사활동"],
    헌혈: ["헌혈"],
    정정: ["정정대장"],
    정정대장: ["정정대장"],
    글자수: ["글자수", "최대"],
    수상: ["수상경력"],
    자격증: ["자격증"],
    독서: ["독서활동"],
    자유학기: ["자유학기"],
    교외체험: ["교외체험학습"],
    체험학습: ["교외체험학습"],
    숙려: ["숙려"],
    위탁: ["위탁학생"],
    재취학: ["재취학"],
    검정고시: ["검정고시"],
    경조사: ["경조사"],
    생리통: ["생리통"],
    미세먼지: ["미세먼지"],
    학생선수: ["학생선수"],
    교환학습: ["교환학습"],
    원격수업: ["원격수업"],
    감염병: ["감염병"],
    개근: ["개근"],
    나이스: ["교육정보시스템"],
    neis: ["교육정보시스템"],
    금지: ["기재할 수 없", "금지"],
    불가: ["기재할 수 없"],
    유의: ["유의"],
    감점: ["감점"],
    마감: ["마감"],
    전입: ["전입학", "전입생"],
    전출: ["전출"],
    유예: ["유예"],
    면제: ["면제"],
    수료: ["수료"],
    졸업: ["졸업"],
    인적: ["인적", "학적"],
    학적: ["학적사항"],
    주소: ["주소"],
    특기사항: ["특기사항"],
    이수: ["이수"],
    시수: ["이수시간"],
    창의: ["창의적", "체험활동"],
  };

  function norm(s) {
    return (s || "")
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^0-9a-z가-힣]+/g, " ")
      .trim();
  }
  const compOf = (s) => norm(s).replace(/ /g, "");

  function bigrams(t) {
    const out = [];
    if (t.length === 1) out.push(t);
    for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
    return out;
  }

  /* ---------------- 색인 ---------------- */
  const IDF = new Map();
  const IDX = CH.map((c) => {
    const sec = SEC[c.s] || {};
    const headText = [c.h1, c.h2, c.ti].join(" ");
    const comp = compOf(c.t);
    const bg = new Set(bigrams(comp));
    const tcomp = compOf((sec.title || "") + " " + headText);
    const tbg = new Set(bigrams(tcomp));
    const sc = compOf((sec.title || "") + " " + (sec.sub || ""));
    let digits = 0;
    for (const ch of c.t) if (ch >= "0" && ch <= "9") digits++;
    return { comp, bg, tcomp, tbg, sc, len: comp.length, dr: digits / Math.max(1, c.t.length) };
  });
  {
    const df = new Map();
    IDX.forEach((x) => x.bg.forEach((b) => df.set(b, (df.get(b) || 0) + 1)));
    const N = IDX.length;
    df.forEach((v, k) => IDF.set(k, Math.log(1 + N / (1 + v))));
    // 글자 1개짜리 색인어도 최소 가중치 부여
    IDF.set("__char", Math.log(1 + N / 12));
  }
  const idfOf = (bg) => (bg.length === 1 ? (IDF.get(bg) || IDF.get("__char")) : IDF.get(bg) || 0);

  function makeUnit(term, w) {
    const t = compOf(term);
    if (!t) return null;
    const bgs = bigrams(t);
    const idfs = bgs.map(idfOf);
    const idf = Math.max(...idfs, 0.01);
    return { t, bgs, idf, w };
  }

  function queryUnits(q) {
    const raw = norm(q).split(" ").filter(Boolean);
    const toks = raw.filter((t) => t.length > 1 || /[0-9]/.test(t));
    const seeded = toks.length ? toks : raw;
    const map = new Map();
    const add = (term, w) => {
      const u = makeUnit(term, w);
      if (!u) return;
      const prev = map.get(u.t);
      if (!prev || prev.w < u.w) map.set(u.t, u);
    };
    seeded.forEach((t) => {
      if (!STOP.has(t)) add(t, 1);
      (SYN[t] || []).forEach((s) => s.split(" ").forEach((x) => add(x, 0.75)));
    });
    // 한 단어 안의 조사 꼬리 제거본도 시도 (봉사활동은 → 봉사활동)
    seeded.forEach((t) => {
      const stem = t.replace(/(은|는|이|가|을|를|의|에|에서|으로|로|와|과|도|만|까지|부터)$/, "");
      if (stem && stem !== t && stem.length > 1) add(stem, 0.9);
    });
    return [...map.values()];
  }

  function matchFrac(unit, x) {
    if (!unit.bgs.length) return 0;
    let hit = 0;
    for (const b of unit.bgs) if (x.bg.has(b)) hit++;
    return hit / unit.bgs.length;
  }

  function headingHit(unit, x) {
    let hit = 0;
    for (const b of unit.bgs) if (x.tbg.has(b)) hit++;
    return hit / unit.bgs.length;
  }

  function countOcc(hay, needle) {
    if (!needle) return 0;
    let n = 0, i = 0;
    while ((i = hay.indexOf(needle, i)) !== -1 && n < 6) {
      n++;
      i += needle.length;
    }
    return n;
  }

  function search(q) {
    const units = queryUnits(q);
    if (!units.length) return [];
    const qc = compOf(q);
    const res = [];
    let best = 0;
    for (let i = 0; i < CH.length; i++) {
      const x = IDX[i];
      let num = 0, den = 0, matched = 0;
      for (const u of units) {
        const m = matchFrac(u, x);
        den += u.w * u.idf;
        if (m > 0) {
          matched += u.w * u.idf;
          const occ = countOcc(x.comp, u.t);
          num += u.w * u.idf * m * (1 + 0.12 * Math.min(occ, 3));
          if (m >= 0.6) {
            const h = headingHit(u, x);
            if (h > 0) num += 0.3 * u.w * u.idf * h;
            if (x.sc.includes(u.t)) num += 0.12 * u.w * u.idf;
          }
        }
      }
      if (den <= 0) continue;
      const cov = matched / den;
      let score = (num / den) * (0.7 + 0.3 * cov * cov);
      if (qc.length >= 4 && x.comp.includes(qc)) score += 0.28 + Math.min(0.25, qc.length * 0.012);
      if (x.len > 1300) score *= 1 - Math.min(0.15, (x.len - 1300) / 8000);
      if (CH[i].k === "table" || CH[i].k === "box") score *= 0.88;
      if (x.dr > 0.04 && CH[i].s !== "IV-07") score *= 1 - 0.35 * Math.min(1, (x.dr - 0.04) / 0.1);
      if (CH[i].s === "I") score *= 0.9;
      if (score > best) best = score;
      res.push({ i, score });
    }
    if (best < 0.30) return [];
    res.sort((a, b) => b.score - a.score);
    const cut = Math.max(0.1, best * 0.34);
    const out = [];
    const seen = new Set();
    for (const r of res) {
      if (r.score < cut) break;
      const key = IDX[r.i].comp.slice(0, 46);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ c: CH[r.i], score: r.score });
      if (out.length >= 8) break;
    }
    return out;
  }

  /* ---------------- 렌더 유틸 ---------------- */
  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
  const rxEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const KIND = { law: "조문", head: "항목", box: "서식", note: "유의", ex: "예시", table: "표", body: "해설" };
  const GRP = { law: "law", head: "head", box: "head", note: "note", ex: "note", table: "head", body: "body" };

  let markBudget = 18;
  function highlight(text, terms) {
    const safe = esc(text);
    const list = [...new Set(terms.filter((t) => t && t.length >= 2))]
      .sort((a, b) => b.length - a.length)
      .map(rxEsc);
    if (!list.length) return safe;
    try {
      return safe.replace(new RegExp("(" + list.join("|") + ")", "gi"), (m) => {
        if (markBudget <= 0) return m;
        markBudget--;
        return "<mark>" + m + "</mark>";
      });
    } catch (e) {
      return safe;
    }
  }

  function termsOf(q) {
    const out = [];
    queryUnits(q).forEach((u) => {
      out.push(u.t);
      if (u.t.length > 2) out.push(u.t.slice(0, Math.max(2, u.t.length - 1)));
    });
    norm(q).split(" ").forEach((t) => t.length > 1 && out.push(t));
    return out;
  }

  function formatBody(text) {
    let t = text.replace(/\n+/g, "\n");
    t = t.replace(/([^\n])\s*(※|▪|∙|▸|◆|➊|➋|➌|➍|➎|➏|➐|➑|➒|▣|<예시>|<참고>|<관련|\[별표)/g, "$1\n$2");
    t = t.replace(/([^\n])\s(\d{1,2}\))\s/g, "$1\n$2 ");
    // 줄만 차지한 표식은 다음 줄과 붙인다
    for (let k = 0; k < 3; k++) t = t.replace(/(^|\n)([※▪∙▸◆➊➋➌➍➎➏➐➑➒])[ \t]*\n/g, "$1$2 ");
    t = t.replace(/\n{2,}/g, "\n");
    return t.trim();
  }

  function excerpt(text, terms, size) {
    const t = formatBody(text);
    let pos = -1;
    for (const term of terms) {
      const i = t.toLowerCase().indexOf(term.toLowerCase());
      if (i >= 0 && (pos < 0 || i < pos)) pos = i;
    }
    if (t.length <= size) return t;
    let start = pos < 0 ? 0 : Math.max(0, pos - Math.floor(size * 0.28));
    // 문단 경계로 밀기
    const nl = t.indexOf("\n", start);
    if (nl > 0 && nl < start + 60) start = nl + 1;
    let out = t.slice(start, start + size);
    if (start > 0) out = "… " + out;
    if (start + size < t.length) out = out + " …";
    return out;
  }

  const pathOf = (c) => {
    const s = SEC[c.s];
    const bits = [];
    if (s) bits.push(s.no + " " + s.title);
    else if (c.s) bits.push(c.s);
    if (c.h1 && c.h1 !== s?.title) bits.push(c.h1);
    if (c.h2 && c.h2 !== c.h1) bits.push(c.h2.replace(/^[➊➋➌➍➎➏➐➑➒]\s*/, ""));
    return bits.join(" › ");
  };

  /* ---------------- 검색 결과 렌더 ---------------- */
  const $ = (sel) => document.querySelector(sel);
  const resultsEl = $("#results");

  let currentQuery = "";

  function cardHTML(item, opts) {
    markBudget = 18;
    const c = item.c || item;
    const terms = opts.terms || [];
    const open = !!opts.open;
    const body = open ? formatBody(c.t) : excerpt(c.t, terms, 300);
    const title = c.ti || c.h2 || c.h1 || (SEC[c.s] ? SEC[c.s].title : "기재요령");
    return `
      <article class="card${opts.primary ? " primary" : ""}${open ? " is-open" : ""}" data-i="${c.i}">
        ${opts.primary ? '<div class="primary-label">가장 관련 있는 조항</div>' : ""}
        <div class="card-head">
          <span class="kind ${GRP[c.k] || "body"}">${KIND[c.k] || "해설"}</span>
          <span class="path">${esc(pathOf(c))}</span>
          <button class="page-badge" data-act="page" data-page="${c.p}">p.${c.p}</button>
        </div>
        <h3 class="card-title">${highlight(title, terms)}</h3>
        <p class="card-body">${highlight(body, terms)}</p>
        <div class="card-actions">
          <button class="act" data-act="toggle">${open ? "접기" : "전체 문맥 보기"}</button>
          <button class="act" data-act="copy">내용 복사</button>
          <button class="act solid" data-act="page" data-page="${c.p}">이 페이지 원문</button>
        </div>
      </article>`;
  }

  function renderSearch(q) {
    currentQuery = q;
    document.body.classList.add("has-results");
    const res = search(q);
    const terms = termsOf(q);
    const head = `
      <div class="results-head">
        <h2>“<span class="q">${esc(q)}</span>” 검색 결과</h2>
        <span class="results-count">${res.length ? `관련 조항 ${res.length}건 · 위에서부터 관련도 순` : "일치하는 조항을 찾지 못했습니다"}</span>
      </div>`;

    if (!res.length) {
      resultsEl.innerHTML =
        head +
        `<div class="empty">
          <span class="emoji">🔎</span>
          <h3>조항을 찾지 못했어요</h3>
          <p>기재요령에 쓰인 표현으로 바꿔 보세요. 예를 들어 “세특” 대신 “세부능력 및 특기사항”, “병결” 대신 “질병으로 인한 결석”처럼 입력하면 더 잘 찾습니다.</p>
          <div class="chips">${SUGGEST.map((s) => `<button class="chip" data-q="${esc(s)}">${esc(s)}</button>`).join("")}</div>
        </div>`;
      bindDynamic();
      return;
    }

    const shown = res.slice(0, 6);
    resultsEl.innerHTML =
      head +
      shown.map((r, i) => cardHTML(r, { terms, primary: i === 0, open: false })).join("") +
      moreHint(res.length - shown.length);
    bindDynamic();
  }

  function moreHint(n) {
    if (n <= 0) return "";
    return `<p style="color:var(--text-mute);font-size:12.5px;margin:2px 0 0">관련도가 낮은 나머지 ${n}건은 검색어를 좁히면 확인할 수 있습니다.</p>`;
  }

  /* ---------------- 목차 ---------------- */
  const tocList = $("#tocList");

  function renderTOC() {
    const groups = [
      { key: "안내·법령", test: (s) => s.no.startsWith("I") },
      { key: "Ⅲ. 지침 해설 및 기재요령", test: (s) => /^\d/.test(s.no) },
      { key: "Ⅳ. 참고자료", test: (s) => s.no.startsWith("참고") },
    ];
    let html = "";
    groups.forEach((g) => {
      const list = SECTIONS.filter(g.test);
      if (!list.length) return;
      html += `<div class="toc-group">${g.key}</div>`;
      list.forEach((s) => {
        html += `<button class="toc-item" data-sec="${s.id}">
            <span class="toc-no">${esc(s.no)}</span>
            <span class="toc-title">${esc(s.title)}<span class="toc-sub">p.${s.start} · ${s.n}개 조항${s.sub ? " · " + esc(s.sub) : ""}</span></span>
          </button>`;
      });
    });
    tocList.innerHTML = html;
    tocList.querySelectorAll("[data-sec]").forEach((b) =>
      b.addEventListener("click", () => {
        renderSection(b.dataset.sec);
        closeTOC();
        $("#resultPanel").scrollIntoView({ behavior: "smooth", block: "start" });
      })
    );
  }

  function renderSection(id) {
    document.body.classList.add("has-results");
    const s = SEC[id];
    if (!s) return;
    const items = CH.filter((c) => c.s === id);
    let html = `<div class="section-head">
        <div class="kicker">${esc(s.no)}</div>
        <h2>${esc(s.title)}</h2>
        <p>${s.sub ? esc(s.sub) + " · " : ""}p.${s.start}부터 · 조항 ${items.length}개</p>
      </div>`;
    let lastKey = null;
    items
      .slice()
      .sort((a, b) => a.p - b.p || a.i - b.i)
      .forEach((c) => {
        const key = c.h1 || "";
        if (key && key !== lastKey && key.length > 3) {
          html += `<div class="subhead">${esc(key)}</div>`;
          lastKey = key;
        }
        html += cardHTML({ c }, { open: false, terms: [] });
      });
    resultsEl.innerHTML = html;
    document.querySelectorAll(".toc-item").forEach((b) => b.classList.toggle("is-on", b.dataset.sec === id));
    bindDynamic();
  }

  /* ---------------- 상호작용 ---------------- */
  function bindDynamic() {
    resultsEl.querySelectorAll(".card").forEach((card) => {
      card.querySelectorAll("[data-act]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          const c = CH[+card.dataset.i];
          const act = btn.dataset.act;
          if (act === "toggle") {
            const open = !card.classList.contains("is-open");
            const tmp = document.createElement("div");
            tmp.innerHTML = cardHTML({ c }, { open, terms: termsOf(currentQuery), primary: card.classList.contains("primary") });
            card.replaceWith(tmp.firstElementChild);
            bindDynamic();
          } else if (act === "copy") {
            copyText(`${c.t}\n\n— 「2026 학교생활기록부 기재요령(중)」 p.${c.p} (${pathOf(c)})`);
          } else if (act === "page") {
            openPage(+btn.dataset.page);
          }
        });
      });
    });
    resultsEl.querySelectorAll("[data-q]").forEach((b) =>
      b.addEventListener("click", () => runSearch(b.dataset.q))
    );
  }

  function copyText(t) {
    const done = () => toast("복사했어요. 붙여넣기 하세요.");
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(t).then(done).catch(() => fallbackCopy(t, done));
    } else fallbackCopy(t, done);
  }
  function fallbackCopy(t, done) {
    const ta = document.createElement("textarea");
    ta.value = t;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      done();
    } catch (e) {
      toast("복사가 막혀 있어요. 내용을 길게 눌러 선택해 주세요.");
    }
    document.body.removeChild(ta);
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), 2200);
  }

  /* ---------------- 페이지 원문 모달 ---------------- */
  function openPage(p) {
    const items = CH.filter((c) => c.p === p).sort((a, b) => a.i - b.i);
    const sec = items.length ? SEC[items[0].s] : null;
    $("#modalTitle").textContent = `p.${p} 원문${sec ? " · " + sec.no + " " + sec.title : ""}`;
    const body = items
      .map((c) => {
        const head = c.h2 || c.h1;
        return `${head && head.length > 3 ? `<h4>${esc(head)}</h4>` : ""}<div class="page-doc">${esc(formatBody(c.t))}</div>`;
      })
      .join("");
    $("#modalBody").innerHTML = body || "<p>이 쪽은 색인된 본문이 없습니다.</p>";
    $("#modal").hidden = false;
    document.body.style.overflow = "hidden";
  }
  function closeModal() {
    $("#modal").hidden = true;
    document.body.style.overflow = "";
  }

  /* ---------------- 히어로/칩 ---------------- */
  const CHIPS = [
    { label: "출결상황", q: "출결상황 결석 지각 조퇴" },
    { label: "창의적 체험활동", q: "창의적 체험활동 영역별 특기사항" },
    { label: "교과학습발달상황(세특)", q: "세부능력 및 특기사항 기재" },
    { label: "행동특성 및 종합의견", q: "행동특성 및 종합의견 입력" },
    { label: "봉사활동", q: "봉사활동 실적 인정 시간" },
    { label: "수상경력·자격증", q: "수상경력 교내상 자격증" },
    { label: "기재 금지사항", q: "기재할 수 없는 사항 금지" },
    { label: "정정대장", q: "정정대장 기재 및 관리" },
    { label: "글자수", q: "영역별 최대 글자수" },
  ];
  const SUGGEST = [
    "봉사활동 인정 시간",
    "병결 증빙서류",
    "세특 기재 금지",
    "전입생 출결",
    "교외체험학습 처리",
    "개근 특기사항",
  ];

  function renderChips() {
    $("#chips").innerHTML = CHIPS.map(
      (c) => `<button class="chip" type="button" data-q="${esc(c.q)}" data-label="${esc(c.label)}">${esc(c.label)}</button>`
    ).join("");
    $("#chips")
      .querySelectorAll("[data-q]")
      .forEach((b) => b.addEventListener("click", () => runSearch(b.dataset.q, b.dataset.label)));
  }

  function runSearch(q, label) {
    const query = (q || "").trim();
    if (!query) return;
    $("#q").value = label || query;
    document.querySelectorAll("#chips .chip").forEach((c) => c.classList.toggle("is-on", c.dataset.q === query));
    renderSearch(query);
    history.replaceState(null, "", "#q=" + encodeURIComponent(query));
    const y = $("#resultPanel").getBoundingClientRect().top + window.scrollY - 70;
    if (window.scrollY > y - 10) window.scrollTo({ top: y, behavior: "smooth" });
  }

  /* ---------------- 초기화 ---------------- */
  function init() {
    const m = D.meta;
    $("#metaText").textContent = `${m.contentPages}쪽 · 조항 ${m.chunks}개 색인`;
    $("#heroStats").innerHTML = `원문 PDF <b>${m.pdfPages}쪽</b> 중 본문 <b>${m.contentPages}쪽</b> 전체를 <b>${m.chunks}개 조항</b>으로 나눠 색인했습니다 · 데이터 기준 ${esc(m.built)}`;
    $("#footMeta").textContent = `${m.source} · 색인 ${m.chunks}건 · 월곡중학교 선생님들을 위해 제작`;

    renderChips();
    renderTOC();

    $("#searchForm").addEventListener("submit", (e) => {
      e.preventDefault();
      runSearch($("#q").value);
    });

    // 테마
    const saved = localStorage.getItem("sg-theme");
    if (saved) document.documentElement.dataset.theme = saved;
    $("#themeBtn").addEventListener("click", () => {
      const cur = document.documentElement.dataset.theme;
      const next = cur === "dark" ? "light" : cur === "light" ? "auto" : "dark";
      document.documentElement.dataset.theme = next;
      localStorage.setItem("sg-theme", next);
      toast(next === "auto" ? "시스템 설정을 따릅니다" : next === "dark" ? "다크 모드" : "라이트 모드");
    });

    // 목차 드로어
    $("#tocFab").addEventListener("click", () => $("#tocPanel").classList.add("is-open"));
    $("#tocClose").addEventListener("click", closeTOC);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeModal();
        closeTOC();
      }
      if (e.key === "/" && document.activeElement !== $("#q")) {
        e.preventDefault();
        $("#q").focus();
      }
    });

    $("#modalClose").addEventListener("click", closeModal);
    $("#modal").addEventListener("click", (e) => {
      if (e.target.id === "modal") closeModal();
    });

    const mq = new URLSearchParams(location.hash.replace(/^#/, ""));
    if (mq.get("q")) {
      $("#q").value = mq.get("q");
      renderSearch(mq.get("q"));
    } else {
      renderWelcome();
    }
  }

  function closeTOC() {
    $("#tocPanel").classList.remove("is-open");
  }

  function renderWelcome() {
    document.body.classList.remove("has-results");
    resultsEl.innerHTML = `
      <div class="card" style="padding:22px">
        <h2 style="margin:0 0 6px;font-size:17px;letter-spacing:-.3px">이렇게 찾아보세요</h2>
        <p style="margin:0 0 14px;color:var(--text-soft);font-size:14.4px">
          기재요령에 나오는 말을 그대로 넣을수록 정확합니다. 질문 형태로 넣어도 되고, 두세 개 낱말만 넣어도 됩니다.
        </p>
        <div class="chips" style="justify-content:flex-start;margin:0">
          ${SUGGEST.map((s) => `<button class="chip" data-q="${esc(s)}">${esc(s)}</button>`).join("")}
        </div>
      </div>
      <div class="card" style="background:var(--surface-2)">
        <div class="card-head">
          <span class="kind">안내</span>
          <span class="path">검색 팁</span>
          <span class="page-badge">${D.meta.contentPages}쪽</span>
        </div>
        <p class="card-body" style="margin:0">· 결과 카드의 <b>p.숫자</b>를 누르면 그 쪽 원문을 통째로 볼 수 있습니다.
· <b>내용 복사</b>로 조항 전문을 그대로 가져다 쓸 수 있습니다.
· 왼쪽(모바일은 아래 ☰ 목차) 목차에서 항목별로 훑어볼 수도 있습니다.</p>
      </div>`;
    bindDynamic();
  }

  init();
})();
