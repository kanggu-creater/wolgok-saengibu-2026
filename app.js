/* 2026 생기부 AI 도우미 (월곡중학교)
   - 브라우저 안에서 근거를 찾고(기재요령 + 공식 Q&A 색인), Apps Script 중계(Gemini)로 답을 받는다.
   - 중계 URL이 없거나 실패하면 검색된 근거 카드로 자동 안내(fallback). */
(function () {
  "use strict";

  const D = window.SAENGIBU_DATA;
  if (!D) return;
  const CFG = window.SAENGIBU_CONFIG || {};
  const CH = D.chunks;
  const SECTIONS = D.sections;
  const SEC = {};
  SECTIONS.forEach((s) => (SEC[s.id] = s));
  const SRC = {};
  (D.meta.sources || []).forEach((s) => (SRC[s.id] = s));
  const srcOf = (c) => SRC[c.src] || { id: c.src, label: c.src, pri: 1 };
  const isRule = (c) => c.src === "rule2026";

  /* ---------------- 텍스트 정규화 ---------------- */
  const STOP = new Set([
    "의", "이", "가", "은", "는", "을", "를", "에", "와", "과", "도", "로", "으로", "에서", "에게",
    "하는", "하다", "한다", "한", "할", "되나요", "인가요", "있나요", "알려줘", "알려", "주세요",
    "어떻게", "무엇", "뭐", "관련", "대해", "대한", "경우", "때", "수", "것", "및", "등", "그", "저",
    "그럼", "그러면", "이건", "그건", "저건", "그거", "이거", "저거", "되나", "인가", "가요", "나요",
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
    ai: ["AI", "생성형"],
    인공지능: ["AI", "생성형"],
    챗gpt: ["AI", "생성형"],
    gemini: ["AI", "생성형"],
    점검: ["점검", "대조"],
    점검표: ["점검", "현장점검"],
    누가기록: ["누가기록"],
    학업성적관리위원회: ["학업성적관리위원회", "심의"],
    심의: ["심의"],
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

  /* ---------------- 색인 (토큰 BM25 + 구절 보강) ---------------- */
  const SUF = /(으로|에서|에게|께서|은|는|이|가|을|를|의|에|로|와|과|도|만|까지|부터|이다|입니다|했는데|했고|하면|했을|하는|하고|했다|됩니다|되나요|인가요|해|함|됨)$/;
  function stemK(t) {
    let prev = null;
    while (prev !== t) {
      prev = t;
      t = t.replace(SUF, "");
    }
    return t;
  }

  const PHRASES = [
    [/쓰면\s*안|써도\s*되|적어도\s*되|기재해도\s*되|입력해도\s*되/, ["가능"]],
    [/못\s*쓰|안\s*되는|금지|불가/, ["기재할 수 없", "금지", "입력 불가"]],
    [/몇\s*시간|시간\s*인정|인정\s*시간/, ["시간", "인정"]],
    [/몇\s*글자|글자\s*수/, ["글자수", "최대"]],
    [/누가\s*해|누가\s*하|담당/, ["입력 주체"]],
    [/달라|다른가|차이/, ["구분", "다르"]],
    [/증빙|서류/, ["증빙서류", "서류"]],
    [/인정돼|인정되|가능한가|가능해/, ["인정", "가능"]],
  ];

  function qTokens(q) {
    const map = new Map();
    const add = (term, w) => {
      const t = norm(term);
      if (!t || t.length < 2) return;
      const prev = map.get(t);
      if (!prev || prev.w < w) map.set(t, { t, w });
    };
    norm(q)
      .split(" ")
      .filter(Boolean)
      .forEach((t) => {
        if (t.length < 2) return;
        const st = stemK(t);
        if (STOP.has(t) || STOP.has(st)) return;
        add(t, 0.95);
        if (st !== t) add(st, 1.0);
        [t, st].forEach((k) => (SYN[k] || []).forEach((s) => s.split(" ").forEach((x) => add(x, 0.7))));
      });
    PHRASES.forEach(([re, extra]) => {
      if (re.test(q)) extra.forEach((x) => add(x, 0.8));
    });
    return [...map.values()];
  }

  const DOCS = CH.map((c) => {
    const title = norm((c.ti || "") + " " + (c.h1 || ""));
    const text = norm(c.t);
    const full = title + " " + title + " " + title + " " + text;
    return { title, text, full, spaced: full.replace(/ /g, ""), dl: full.split(" ").length };
  });
  const AVGDL = DOCS.reduce((a, d) => a + d.dl, 0) / DOCS.length || 1;
  const NCH = DOCS.length;
  const DFC = new Map();
  function dfOf(term) {
    if (DFC.has(term)) return DFC.get(term);
    let n = 0;
    for (let i = 0; i < DOCS.length; i++) if (DOCS[i].full.indexOf(term) >= 0) n++;
    DFC.set(term, n);
    return n;
  }
  function idfOf(term) {
    const n = dfOf(term);
    return Math.log(1 + (NCH - n + 0.5) / (n + 0.5));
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

  /* 출처별 가중치 — 2026 기재요령이 언제나 우선 */
  const SRC_W = { rule2026: 1.0, check2026: 0.985, guide2026: 0.975, qa2023: 0.93, minwon2025: 0.91 };
  const srcWeight = (c) => SRC_W[c.src] || 0.9;
  const K1 = 1.2, B = 0.62;
  const ASK_RE = /(되나요|인가요|가능|어떻게|어때|해야|되나|인지|궁금|맞나요|있나요|돼\?|될까)/;

  function search(q, opts) {
    const o = opts || {};
    const toks = qTokens(q);
    if (!toks.length) return [];
    const idfs = toks.map((t) => idfOf(t.t));
    const qc = norm(q).replace(/ /g, "");
    const per = new Map();
    const raw = [];
    for (let i = 0; i < CH.length; i++) {
      const d = DOCS[i];
      let num = 0, den = 0, hit = 0;
      for (let k = 0; k < toks.length; k++) {
        const term = toks[k].t, w = toks[k].w, idf = idfs[k];
        den += w * idf;
        const tf = countOcc(d.full, term);
        if (tf) {
          hit++;
          const tfp = (tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * d.dl) / AVGDL));
          num += w * idf * tfp;
        }
      }
      if (den <= 0 || num <= 0) continue;
      const cov = hit / toks.length;
      let s = (num / den) * (0.25 + 0.75 * cov);
      if (qc.length >= 6 && d.spaced.indexOf(qc) >= 0) s += 0.7;
      if (ASK_RE.test(q)) {
        if (CH[i].k === "qa") s *= 1.05;
        else if (CH[i].k === "check") s *= 1.03;
      }
      s *= srcWeight(CH[i]);
      if (s > 0) raw.push({ i, s });
    }
    if (!raw.length) return [];
    raw.sort((a, b) => b.s - a.s);
    const best = raw[0].s;
    const cut = Math.max(0.12, best * 0.3);
    const out = [];
    const seen = new Set();
    const cnt = {};
    const cap = o.perSource || 99;
    for (const r of raw) {
      if (r.s < cut) break;
      const c = CH[r.i];
      const key = DOCS[r.i].text.slice(0, 46);
      if (seen.has(key)) continue;
      if ((cnt[c.src] || 0) >= cap) continue;
      seen.add(key);
      cnt[c.src] = (cnt[c.src] || 0) + 1;
      out.push({ c, score: r.s });
      if (out.length >= (o.limit || 8)) break;
    }
    return out;
  }

  /* ---------------- 렌더 유틸 ---------------- */
  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
  const rxEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const KIND = {
    law: "조문", head: "항목", box: "서식", note: "유의", ex: "예시", table: "표", body: "해설",
    qa: "문답", check: "점검",
  };
  const GRP = {
    law: "law", head: "head", box: "head", note: "note", ex: "note", table: "head", body: "body",
    qa: "qa", check: "check",
  };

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
    qTokens(q).forEach((u) => {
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

  const pageLabel = (c) => (isRule(c) ? "p." + c.p : srcOf(c).label + " p." + c.p);
  const srcTag = (c) => (isRule(c) ? "2026 기재요령" : srcOf(c).label);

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
    const el = document.querySelector("#toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), 2200);
  }

  const $ = (sel) => document.querySelector(sel);

  /* ---------------- 카드 ---------------- */
  function cardHTML(item, opts) {
    markBudget = 18;
    const c = item.c || item;
    const terms = opts.terms || [];
    const open = !!opts.open;
    const body = open ? formatBody(c.t) : excerpt(c.t, terms, opts.size || 300);
    const title = c.ti || c.h2 || c.h1 || (SEC[c.s] ? SEC[c.s].title : "근거");
    return `
      <article class="card card-${isRule(c) ? "rule" : "qa"}${opts.primary ? " primary" : ""}${open ? " is-open" : ""}" data-i="${c.i}">
        <div class="card-head">
          <span class="src src-${c.src}">${esc(srcTag(c))}</span>
          <span class="kind ${GRP[c.k] || "body"}">${KIND[c.k] || "해설"}</span>
          <span class="path">${esc(pathOf(c))}</span>
          <button class="page-badge" data-act="page" data-page="${c.p}" data-src="${c.src}">${esc(pageLabel(c))}</button>
        </div>
        <h3 class="card-title">${highlight(title, terms)}</h3>
        <p class="card-body">${highlight(body, terms)}</p>
        <div class="card-actions">
          <button class="act" data-act="toggle">${open ? "접기" : "전문 보기"}</button>
          <button class="act" data-act="copy">내용 복사</button>
          <button class="act solid" data-act="page" data-page="${c.p}" data-src="${c.src}">이 쪽 원문</button>
        </div>
      </article>`;
  }

  function bindCards(root, terms) {
    root.querySelectorAll(".card").forEach((card) => {
      card.querySelectorAll("[data-act]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          const c = CH[+card.dataset.i];
          const act = btn.dataset.act;
          if (act === "toggle") {
            const open = !card.classList.contains("is-open");
            const tmp = document.createElement("div");
            tmp.innerHTML = cardHTML({ c }, { open, terms: terms || [], primary: card.classList.contains("primary") });
            card.replaceWith(tmp.firstElementChild);
            bindCards(root, terms);
          } else if (act === "copy") {
            copyText(`${c.t}\n\n— 「${srcOf(c).full || srcTag(c)}」 p.${c.p} (${pathOf(c)})`);
          } else if (act === "page") {
            openPage(+btn.dataset.page, btn.dataset.src);
          }
        });
      });
    });
  }

  /* ---------------- 페이지 원문 모달 ---------------- */
  function openPage(p, src) {
    const items = CH.filter((c) => c.p === p && c.src === src).sort((a, b) => a.i - b.i);
    const sec = items.length ? SEC[items[0].s] : null;
    const label = srcOf(items[0] || { src }).label;
    $("#modalTitle").textContent = `${label} p.${p} 원문${sec ? " · " + sec.no + " " + sec.title : ""}`;
    const body = items
      .map((c) => {
        const head = c.ti || c.h2 || c.h1;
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

  /* ---------------- 원문 찾기(탐색) ---------------- */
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
  const SUGGEST = ["봉사활동 인정 시간", "병결 증빙서류", "세특 기재 금지", "전입생 출결", "교외체험학습 처리", "개근 특기사항"];

  const resultsEl = $("#results");
  let currentQuery = "";

  function renderSearch(q) {
    currentQuery = q;
    document.body.classList.add("has-results");
    const res = search(q, { limit: 8 });
    const terms = termsOf(q);
    const head = `
      <div class="results-head">
        <h2>“<span class="q">${esc(q)}</span>” 검색 결과</h2>
        <span class="results-count">${res.length ? `관련 근거 ${res.length}건 · 위에서부터 관련도 순` : "일치하는 근거를 찾지 못했습니다"}</span>
      </div>`;

    if (!res.length) {
      resultsEl.innerHTML =
        head +
        `<div class="empty">
          <span class="emoji">🔎</span>
          <h3>근거를 찾지 못했어요</h3>
          <p>자료에 쓰인 표현으로 바꿔 보세요. 예를 들어 “세특” 대신 “세부능력 및 특기사항”, “병결” 대신 “질병으로 인한 결석”처럼 입력하면 더 잘 찾습니다.</p>
          <div class="chips">${SUGGEST.map((s) => `<button class="chip" data-q="${esc(s)}">${esc(s)}</button>`).join("")}</div>
        </div>`;
      bindBrowseDynamic();
      return;
    }
    const shown = res.slice(0, 6);
    resultsEl.innerHTML = head + shown.map((r, i) => cardHTML(r, { terms, primary: i === 0, open: false })).join("");
    bindBrowseDynamic(terms);
  }

  function bindBrowseDynamic(terms) {
    bindCards(resultsEl, terms);
    resultsEl.querySelectorAll("[data-q]").forEach((b) => b.addEventListener("click", () => runSearch(b.dataset.q)));
  }

  const tocList = $("#tocList");
  function renderTOC() {
    const groups = [
      { key: "2026 기재요령", test: (s) => s.src === "rule2026" && (s.no.startsWith("I") || /^\d/.test(s.no) || s.no.startsWith("참고")) },
      { key: "2026 길라잡이 · 현장점검", test: (s) => s.src === "check2026" || s.src === "guide2026" },
      { key: "질의회신 · 민원 사례집", test: (s) => s.src === "qa2023" || s.src === "minwon2025" },
    ];
    let html = "";
    groups.forEach((g) => {
      const list = SECTIONS.filter(g.test);
      if (!list.length) return;
      html += `<div class="toc-group">${g.key}</div>`;
      list.forEach((s) => {
        html += `<button class="toc-item" data-sec="${s.id}">
            <span class="toc-no">${esc(s.no)}</span>
            <span class="toc-title">${esc(s.title)}<span class="toc-sub">${s.src === "rule2026" ? "p." : ""}${s.start}${s.src === "rule2026" ? "" : "쪽"} · ${s.n}개${s.sub ? " · " + esc(s.sub) : ""}</span></span>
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
        <div class="kicker">${esc(s.no)} · ${esc(srcOf({ src: s.src }).label)}</div>
        <h2>${esc(s.title)}</h2>
        <p>${s.sub ? esc(s.sub) + " · " : ""}${s.n}개 항목</p>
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
    bindBrowseDynamic();
  }

  function renderChips() {
    $("#chips").innerHTML = CHIPS.map(
      (c) => `<button class="chip" type="button" data-q="${esc(c.q)}" data-label="${esc(c.label)}">${esc(c.label)}</button>`
    ).join("");
    $("#chips").querySelectorAll("[data-q]").forEach((b) => b.addEventListener("click", () => runSearch(b.dataset.q, b.dataset.label)));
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

  function closeTOC() {
    $("#tocPanel").classList.remove("is-open");
  }

  /* ================= AI 상담(챗봇) ================= */
  const chatLog = $("#chatLog");
  const chatInput = $("#chatInput");
  const ASK_CHIPS = [
    "1학년 2학기 자율동아리 봉사활동 실적 인정돼?",
    "병결로 3일 결석했는데 어떤 서류를 받아야 해?",
    "세특에 절대 쓰면 안 되는 내용은?",
    "생성형 AI로 다듬은 세특, 그대로 입력해도 되나?",
    "전입생 출결 특기사항은 어떻게 처리해?",
    "정정대장 4단 결재는 누가 해?",
    "개근은 어떻게 기재해?",
    "중3이랑 중1·2 창체 봉사활동 기준이 달라?",
  ];

  const chat = { messages: [], busy: false, ready: false };

  function renderAskChips() {
    $("#askChips").innerHTML = ASK_CHIPS.map(
      (q) => `<button class="chip ask-chip" type="button" data-ask="${esc(q)}">${esc(q)}</button>`
    ).join("");
    $("#askChips").querySelectorAll("[data-ask]").forEach((b) =>
      b.addEventListener("click", () => ask(b.dataset.ask))
    );
  }

  function pushMessage(msg) {
    chat.messages.push(msg);
    const el = document.createElement("div");
    el.className = "msg msg-" + (msg.role === "user" ? "user" : "ai");
    el.innerHTML =
      msg.role === "user"
        ? `<div class="bubble user-bubble">${esc(msg.text)}</div>`
        : msg.html;
    chatLog.appendChild(el);
    chatLog.scrollTop = chatLog.scrollHeight;
    return el;
  }

  function typingHTML() {
    return `<div class="avatar" aria-hidden="true">📘</div>
      <div class="bubble ai-bubble"><div class="typing"><span></span><span></span><span></span></div>
      <div class="typing-note" id="typingNote">근거를 찾고 답을 정리하는 중…</div></div>`;
  }

  /* 질문 → 검색어(앞 대화 맥락 반영) */
  function retrievalQuery(q) {
    const prev = [...chat.messages].reverse().find((m) => m.role === "user");
    const short = q.replace(/\s/g, "").length < 12;
    const anaphora = /(그럼|그러면|그건|이건|저건|그거|이거|저거|거기서|그 경우|그때|그 학생|그럼요)/.test(q);
    if (prev && (short || anaphora)) return prev.text + " " + q;
    return q;
  }

  function pickContexts(q) {
    const limit = CFG.maxContexts || 6;
    const rq = retrievalQuery(q);
    const all = search(rq, { limit: 14 });
    if (!all.length) return [];
    const bucket = { rule: [], qa: [], case: [] };
    all.forEach((r) => {
      const src = r.c.src;
      if (src === "rule2026") bucket.rule.push(r.c);
      else if (src === "guide2026" || src === "check2026") bucket.qa.push(r.c);
      else bucket.case.push(r.c);
    });
    // 기재요령이 없으면 기재요령만 따로 한 번 더 찾는다
    if (!bucket.rule.length) {
      search(q, { limit: 4 }).forEach((r) => {
        if (r.c.src === "rule2026") bucket.rule.push(r.c);
      });
    }
    const plan = [
      [bucket.rule, Math.min(2, bucket.rule.length)],
      [bucket.qa, Math.min(2, bucket.qa.length)],
      [bucket.case, Math.min(2, bucket.case.length)],
    ];
    const out = [];
    const used = new Set();
    plan.forEach(([list, n]) => {
      list.slice(0, n).forEach((c) => {
        if (used.has(c.i)) return;
        used.add(c.i);
        out.push(c);
      });
    });
    // 남는 자리는 관련도 순으로 (너무 낮은 근거는 넣지 않는다)
    const floor = all[0].score * 0.45;
    for (const r of all) {
      if (out.length >= limit || r.score < floor) break;
      if (used.has(r.c.i)) continue;
      used.add(r.c.i);
      out.push(r.c);
    }
    return out.slice(0, limit);
  }

  function contextsPayload(cs) {
    return cs.map((c) => ({
      label: srcTag(c),
      page: c.p,
      path: pathOf(c),
      text: (c.ti ? c.ti + "\n" : "") + c.t,
    }));
  }

  function historyPayload() {
    return chat.messages
      .filter((m) => m.role === "user" || m.role === "assistant")
      .slice(-6)
      .map((m) => ({ role: m.role, text: m.role === "assistant" ? (m.plain || "") : m.text }));
  }

  async function callApi(question, contexts) {
    if (!CFG.apiUrl) return { ok: false, error: "no_url" };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CFG.timeoutMs || 25000);
    try {
      const res = await fetch(CFG.apiUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ question, history: historyPayload(), contexts: contextsPayload(contexts) }),
        signal: ctrl.signal,
        redirect: "follow",
      });
      const text = await res.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch (e) {
        return { ok: false, error: "bad_response", detail: text.slice(0, 200) };
      }
      if (!data.ok || !data.answer) return { ok: false, error: data.error || "empty", detail: data.detail };
      return { ok: true, answer: String(data.answer), model: data.model };
    } catch (e) {
      return { ok: false, error: e.name === "AbortError" ? "timeout" : "network", detail: String(e.message || e) };
    } finally {
      clearTimeout(timer);
    }
  }

  /* 답변 텍스트 → HTML (굵게, 목록, 근거 괄호 표시) */
  function answerHTML(text) {
    const lines = String(text).replace(/\r/g, "").split("\n");
    let html = "";
    let listType = null;
    const closeList = () => {
      if (listType) {
        html += `</${listType}>`;
        listType = null;
      }
    };
    const SRC_RE = /(2026\s*기재요령|2026\s*길라잡이|2026\s*현장점검|질의회신\s*사례집|2025\s*민원\s*사례집)\s*p\.?\s*(\d{1,3}(?:\s*[,·]\s*\d{1,3})*)/g;
    const inline = (s) =>
      esc(s)
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/〔([^〕]{2,60})〕/g, '<span class="cite-inline">$1</span>')
        .replace(/\[([^\]]{2,60}?p\.\s?\d+[^\]]*)\]/g, '<span class="cite-inline">$1</span>')
        .replace(SRC_RE, (m0, label, pages, off, whole) => {
          const prev = whole[off - 1] || "";
          const pad = prev && !/[\s(（,，]/.test(prev) ? " " : "";
          return `${pad}<span class="cite-inline">${label} p.${pages.replace(/\s+/g, "")}</span>`;
        })
        .replace(/<\/span>\s*\./g, "</span>");

    lines.forEach((raw) => {
      const line = raw.trimEnd();
      if (!line.trim()) {
        closeList();
        return;
      }
      const ul = line.match(/^\s*[-•·▪]\s+(.*)$/);
      const ol = line.match(/^\s*(\d{1,2})[.)]\s+(.*)$/);
      if (ul) {
        if (listType !== "ul") {
          closeList();
          html += "<ul>";
          listType = "ul";
        }
        html += `<li>${inline(ul[1])}</li>`;
      } else if (ol) {
        if (listType !== "ol") {
          closeList();
          html += "<ol>";
          listType = "ol";
        }
        html += `<li>${inline(ol[2])}</li>`;
      } else if (/^#{1,3}\s/.test(line)) {
        closeList();
        html += `<p class="ans-h">${inline(line.replace(/^#{1,3}\s/, ""))}</p>`;
      } else {
        closeList();
        html += `<p>${inline(line)}</p>`;
      }
    });
    closeList();
    return html;
  }

  function citationsOf(answer, contexts) {
    const out = [];
    const push = (label, page) => {
      const k = label + "|" + page;
      if (out.some((o) => o.k === k)) return;
      out.push({ k, label, page });
    };
    const re = /(2026\s*기재요령|2026\s*길라잡이|2026\s*현장점검|질의회신\s*사례집|2025\s*민원\s*사례집)\s*p\.?\s*(\d{1,3}(?:\s*[,·]\s*\d{1,3})*)/g;
    let m;
    while ((m = re.exec(answer))) {
      const label = m[1].replace(/\s+/g, " ");
      m[2].split(/[,·]/).forEach((pg) => {
        const p = pg.trim();
        if (p) push(label, p);
      });
    }
    if (!out.length) contexts.slice(0, 4).forEach((c) => push(srcTag(c), c.p));
    return out;
  }

  function evidenceHTML(contexts, opts) {
    const terms = (opts && opts.terms) || [];
    const openFirst = !!(opts && opts.openFirst);
    return `
      <div class="evidence">
        <button class="ev-toggle" type="button" aria-expanded="${openFirst ? "true" : "false"}">
          <span>참고한 원문 근거 ${contexts.length}개</span><span class="ev-caret">▾</span>
        </button>
        <div class="ev-list" ${openFirst ? "" : "hidden"}>
          ${contexts.map((c, i) => cardHTML({ c }, { terms, open: false, size: 320, primary: false, idx: i })).join("")}
        </div>
      </div>`;
  }

  function bindEvidence(root, contexts, terms) {
    root.querySelectorAll(".ev-toggle").forEach((btn) =>
      btn.addEventListener("click", () => {
        const list = btn.parentElement.querySelector(".ev-list");
        const show = list.hidden;
        list.hidden = !show;
        btn.setAttribute("aria-expanded", String(show));
        btn.querySelector(".ev-caret").textContent = show ? "▴" : "▾";
      })
    );
    bindCards(root, terms);
  }

  function aiMessageHTML(answer, contexts, meta) {
    const cites = citationsOf(answer, contexts);
    const citeRow = cites
      .map((c) => `<span class="cite-badge">${esc(c.label)}${c.page ? " p." + esc(c.page) : ""}</span>`)
      .join("");
    const modelTag = meta && meta.model ? `<span class="model-tag">${esc(meta.model)}</span>` : "";
    return `<div class="avatar" aria-hidden="true">📘</div>
      <div class="bubble ai-bubble">
        <div class="answer">${answerHTML(answer)}</div>
        ${citeRow ? `<div class="cite-row">${citeRow}</div>` : ""}
        ${contexts.length ? evidenceHTML(contexts, { terms: meta && meta.terms }) : ""}
        <div class="msg-actions">
          <button class="act" data-copy-answer>답변 복사</button>
          ${modelTag}
        </div>
      </div>`;
  }

  function fallbackHTML(reason, contexts, q) {
    const why = {
      no_url: "AI 중계 주소가 아직 연결되지 않아, 검색된 근거를 그대로 보여 드립니다.",
      quota: "AI 사용 한도를 넘었습니다. 잠시 뒤 다시 물어보시고, 지금은 검색된 근거를 보여 드립니다.",
      timeout: "AI 응답이 늦어 검색된 근거로 안내합니다.",
      network: "AI 서버에 연결하지 못해 검색된 근거로 안내합니다.",
      bad_response: "AI 서버 응답을 읽지 못해 검색된 근거로 안내합니다.",
      upstream: "AI 모델이 응답하지 않아 검색된 근거로 안내합니다.",
    }[reason] || "AI 답변을 받지 못해 검색된 근거로 안내합니다.";

    const terms = termsOf(q);
    const head = contexts.slice(0, 3);
    return `<div class="avatar" aria-hidden="true">📘</div>
      <div class="bubble ai-bubble">
        <div class="fallback-note"><b>검색 모드</b> · ${esc(why)}</div>
        ${head.length
          ? `<div class="answer fallback-answer">
              <p>가장 관련 있는 근거 ${head.length}개를 먼저 보여 드립니다. 카드의 <b>전문 보기</b>로 조항 전체를, <b>이 쪽 원문</b>으로 그 쪽 전체를 확인하세요.</p>
            </div>`
          : `<div class="answer"><p>질문에 맞는 근거를 찾지 못했습니다. 기재요령에 쓰인 표현으로 다시 물어봐 주세요.</p></div>`}
        ${contexts.length ? evidenceHTML(contexts, { terms, openFirst: true }) : ""}
      </div>`;
  }

  function bindMessageActions(el) {
    el.querySelectorAll("[data-copy-answer]").forEach((b) =>
      b.addEventListener("click", () => {
        const answer = el.querySelector(".answer");
        copyText(answer ? answer.innerText : el.innerText);
      })
    );
  }

  async function ask(question) {
    const q = (question || "").trim();
    if (!q || chat.busy) return;
    chat.busy = true;
    $("#sendBtn").disabled = true;
    chatInput.value = "";
    autoGrow();
    document.body.classList.add("chat-live");

    pushMessage({ role: "user", text: q });
    const pending = document.createElement("div");
    pending.className = "msg msg-ai is-pending";
    pending.innerHTML = typingHTML();
    chatLog.appendChild(pending);
    chatLog.scrollTop = chatLog.scrollHeight;

    const contexts = pickContexts(q);
    const result = contexts.length
      ? await callApi(q, contexts)
      : { ok: false, error: "no_url" };

    pending.remove();

    if (result.ok) {
      const el = pushMessage({
        role: "assistant",
        plain: result.answer,
        html: aiMessageHTML(result.answer, contexts, { model: result.model, terms: termsOf(q) }),
        contexts,
      });
      bindEvidence(el, contexts, termsOf(q));
      bindMessageActions(el);
    } else {
      const el = pushMessage({
        role: "assistant",
        plain: "",
        html: fallbackHTML(result.error, contexts, q),
        contexts,
        fallback: true,
      });
      bindEvidence(el, contexts, termsOf(q));
      bindMessageActions(el);
    }
    chat.busy = false;
    $("#sendBtn").disabled = false;
    chatInput.focus();
    chatLog.scrollTop = chatLog.scrollHeight;
  }

  function newChat() {
    chat.messages = [];
    chatLog.innerHTML = "";
    document.body.classList.remove("chat-live");
    renderWelcomeChat();
    chatInput.focus();
  }

  function renderWelcomeChat() {
    chatLog.innerHTML = `
      <div class="msg msg-ai welcome">
        <div class="avatar" aria-hidden="true">📘</div>
        <div class="bubble ai-bubble">
          <p class="welcome-line">안녕하세요. <b>2026학년도 중학교 생기부</b>에 대해 물어보세요.</p>
          <p class="welcome-sub">기재요령 300개 조항 + 길라잡이 Q&amp;A·현장점검 + 질의회신 사례에서 근거를 찾아 답하고,
            답변마다 <b>출처와 쪽수</b>를 붙입니다. 답에 쓰인 원문은 카드로 펼쳐 확인할 수 있어요.</p>
          <ul class="welcome-list">
            <li>2026 기재요령이 과거 사례보다 <b>우선</b>합니다.</li>
            <li>근거에 없으면 추측하지 않고 <b>확인 불가</b>로 답합니다.</li>
            <li>이어서 물어보면 <b>앞 대화 맥락</b>을 함께 봅니다.</li>
          </ul>
        </div>
      </div>`;
  }

  function autoGrow() {
    chatInput.style.height = "auto";
    chatInput.style.height = Math.min(160, chatInput.scrollHeight) + "px";
  }

  /* 연결 상태 표시 */
  async function checkConn() {
    const el = $("#connState");
    if (!CFG.apiUrl) {
      el.className = "conn conn-search";
      el.textContent = "검색 모드 · AI 중계 주소 미연결";
      return;
    }
    el.className = "conn conn-checking";
    el.textContent = "AI 연결 확인 중…";
    try {
      const url = CFG.apiUrl + (CFG.apiUrl.includes("?") ? "&" : "?") + "ping=1";
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 8000);
      const res = await fetch(url, { signal: ctrl.signal, redirect: "follow" });
      clearTimeout(t);
      const data = await res.json();
      if (data && data.ok) {
        el.className = "conn conn-ok";
        el.textContent = "AI 연결됨 · " + (data.model || "gemini");
        chat.ready = true;
      } else {
        el.className = "conn conn-search";
        el.textContent = "AI 응답 이상 · 검색 모드로 안내";
      }
    } catch (e) {
      el.className = "conn conn-search";
      el.textContent = "AI 서버 연결 실패 · 검색 모드로 안내";
    }
  }

  /* ---------------- 화면 전환 ---------------- */
  function setView(view, opts) {
    const isChat = view !== "browse";
    $("#viewChat").hidden = !isChat;
    $("#viewBrowse").hidden = isChat;
    document.body.classList.toggle("is-browse", !isChat);
    if (isChat) closeTOC();
    document.querySelectorAll(".tab").forEach((t) => {
      const on = t.dataset.view === (isChat ? "chat" : "browse");
      t.classList.toggle("is-on", on);
      t.setAttribute("aria-selected", String(on));
    });
    if (!isChat) {
      if (!resultsEl.dataset.ready) {
        renderWelcomeBrowse();
        resultsEl.dataset.ready = "1";
      }
      if (opts && opts.q) runSearch(opts.q);
    }
    window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
  }

  function renderWelcomeBrowse() {
    document.body.classList.remove("has-results");
    resultsEl.innerHTML = `
      <div class="card" style="padding:22px">
        <h2 style="margin:0 0 6px;font-size:17px;letter-spacing:-.3px">원문에서 직접 찾아보기</h2>
        <p style="margin:0 0 14px;color:var(--text-soft);font-size:14.4px">
          기재요령에 나오는 말을 그대로 넣을수록 정확합니다. 질문 형태로 넣어도 되고, 두세 개 낱말만 넣어도 됩니다.
          길라잡이 Q&amp;A와 질의회신 사례도 함께 검색됩니다.
        </p>
        <div class="chips" style="justify-content:flex-start;margin:0">
          ${SUGGEST.map((s) => `<button class="chip" data-q="${esc(s)}">${esc(s)}</button>`).join("")}
        </div>
      </div>
      <div class="card" style="background:var(--surface-2)">
        <div class="card-head">
          <span class="src src-rule2026">2026 기재요령</span>
          <span class="kind">안내</span>
          <span class="path">검색 팁</span>
          <span class="page-badge">${D.meta.contentPages}쪽</span>
        </div>
        <p class="card-body" style="margin:0">· 결과 카드의 <b>p.숫자</b>를 누르면 그 쪽 원문을 통째로 볼 수 있습니다.
· <b>내용 복사</b>로 조항 전문을 그대로 가져다 쓸 수 있습니다.
· 길라잡이·사례집 카드는 <b>2026 길라잡이 p.96</b>처럼 출처를 함께 표시합니다.
· 왼쪽(모바일은 아래 ☰ 목차) 목차에서 항목별로 훑어볼 수도 있습니다.</p>
      </div>`;
    bindBrowseDynamic();
  }

  /* ---------------- 초기화 ---------------- */
  function init() {
    const m = D.meta;
    const counts = {};
    CH.forEach((c) => (counts[c.src] = (counts[c.src] || 0) + 1));
    $("#metaText").textContent = `${m.chunks}개 근거 색인`;
    $("#heroStats").innerHTML =
      `2026 기재요령 <b>${counts.rule2026 || 0}개 조항</b> + 길라잡이 Q&amp;A <b>${counts.guide2026 || 0}</b> · ` +
      `현장점검 <b>${counts.check2026 || 0}</b> · 질의회신 사례 <b>${(counts.qa2023 || 0) + (counts.minwon2025 || 0)}</b> = <b>${m.chunks}개 근거</b> · 데이터 기준 ${esc(m.built)}`;
    $("#footMeta").textContent = `색인 ${m.chunks}건 · 월곡중학교 선생님들을 위해 제작`;
    $("#srcPill").textContent = "기재요령 + Q&A " + m.chunks;

    renderChips();
    renderTOC();
    renderAskChips();
    renderWelcomeChat();
    checkConn();

    // 탭
    document.querySelectorAll(".tab").forEach((t) =>
      t.addEventListener("click", () => setView(t.dataset.view))
    );

    // 채팅
    $("#chatForm").addEventListener("submit", (e) => {
      e.preventDefault();
      ask(chatInput.value);
    });
    chatInput.addEventListener("input", autoGrow);
    chatInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        ask(chatInput.value);
      }
    });
    $("#newChatBtn").addEventListener("click", newChat);
    chatLog.addEventListener("click", (e) => {
      const b = e.target.closest("[data-ask]");
      if (b) ask(b.dataset.ask);
    });

    // 검색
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
      if (e.key === "/" && document.activeElement !== chatInput && document.activeElement !== $("#q")) {
        if ($("#viewChat").hidden) {
          e.preventDefault();
          $("#q").focus();
        } else {
          e.preventDefault();
          chatInput.focus();
        }
      }
    });

    $("#modalClose").addEventListener("click", closeModal);
    $("#modal").addEventListener("click", (e) => {
      if (e.target.id === "modal") closeModal();
    });

    // 시작 화면: #q=... 이면 원문 찾기로
    const mq = new URLSearchParams(location.hash.replace(/^#/, ""));
    if (mq.get("q")) {
      setView("browse", { q: mq.get("q") });
      $("#q").value = mq.get("q");
    } else {
      setView("chat");
    }
  }

  window.__SG_DEBUG = { search, CH, DOCS, termsOf, pickContexts, SRC, qTokens };

  init();
})();
