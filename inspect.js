/* 2026 생기부 점검 (월곡중학교)
   - 한글(.hwp/.hwpx)·엑셀(.xlsx/.xls/.csv)·PDF(.pdf)를 브라우저 안에서만 읽어 텍스트를 뽑고,
   - 1단계: 로컬 규칙 점검(기재요령 금지어·문체·날짜/시간 정합성·NEIS 바이트),
   - 2단계: Apps Script(Gemini) 'inspect' 모드로 정밀 점검을 받는다.
   - 원문은 어디에도 업로드하지 않는다(파싱은 브라우저 내부). AI 점검 시에는 마스킹한 텍스트만 보낸다. */
(function () {
  "use strict";

  const D = window.SAENGIBU_DATA || { chunks: [], sections: [] };
  const CH = D.chunks || [];
  const SEC = {};
  (D.sections || []).forEach((s) => (SEC[s.id] = s));
  const CFG = window.SAENGIBU_CONFIG || {};
  const ACADEMIC_YEAR = 2026;

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (s) =>
    String(s == null ? "" : s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));

  function toast(msg) {
    const el = $("#toast");
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (el.hidden = true), 2600);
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

  /* ============================================================
     1. 텍스트 계산 유틸 (NEIS 기준)
     ============================================================ */
  /* 교육정보시스템 입력 단위: 한글 3Byte, 영문·숫자 1Byte, 엔터 1Byte (기재요령 p.162) */
  function neisBytes(text) {
    let b = 0;
    for (const ch of String(text)) {
      if (ch === "\n") b += 1;
      else if (ch.charCodeAt(0) < 128) b += 1;
      else b += 3;
    }
    return b;
  }
  const CHAR_LIMIT = { char: 500, byte: 1500 }; // 특기사항 500자 = 1,500Byte (p.162)

  const WEEK = ["일", "월", "화", "수", "목", "금", "토"];
  function weekdayOf(y, m, d) {
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return WEEK[dt.getUTCDay()];
  }

  /* ============================================================
     2. 개인정보 마스킹 (기본 ON)
     ============================================================ */
  function maskText(text) {
    let t = String(text);
    let n = 0;
    const hit = () => n++;
    t = t.replace(/\b(\d{6})\s?-\s?([1-8])\d{6}\b/g, (m0, a, b) => (hit(), "●●●●●●-" + b + "●●●●●●"));
    t = t.replace(/\b(01[016789])\s?-\s?(\d{3,4})\s?-\s?(\d{4})\b/g, (m0, a, b, c) => (hit(), a + "-" + b.replace(/\d/g, "●") + "-" + c));
    t = t.replace(/\b0(2|3[1-9]|4[1-9]|5[1-9]|6[1-9]|7[0-9])\s?-\s?\d{3,4}\s?-\s?\d{4}\b/g, () => (hit(), "☎-●●●-●●●●"));
    t = t.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, (m0) => (hit(), m0.replace(/^[^@]+/, "●●●")));
    // 라벨이 붙은 성명만 (예: "성명: 김민준", "이름 홍길동")
    t = t.replace(/((?:성명|이름|학생명)\s*[:：]?\s*)([가-힣]{2,4})(?=[\s,()\n]|$)/g, (m0, a, name) => {
      hit();
      return a + name[0] + "●●";
    });
    // 문서 맨 앞 3줄 안의 '이름 한 줄'만 (활동·항목 이름은 건드리지 않는다)
    const lines = t.split("\n");
    let checked = 0;
    for (let i = 0; i < lines.length && checked < 3; i++) {
      const raw = lines[i].trim();
      if (!raw) continue;
      checked++;
      if (!/^[가-힣]{2,4}$/.test(raw)) continue;
      if (/^(성명|이름|학교|학년|반|번호|생기부|발췌|활동|실적|항목|자료|구분)$/.test(raw)) continue;
      hit();
      lines[i] = lines[i].replace(raw, raw[0] + "●●");
    }
    t = lines.join("\n");
    return { text: t, count: n };
  }

  /* ============================================================
     3. 파일 파서 (브라우저 내부에서만)
     ============================================================ */
  const U8 = (buf) => new Uint8Array(buf);

  function inflateAny(bytes) {
    if (window.pako) {
      try {
        return pako.inflateRaw(bytes);
      } catch (e) {
        try {
          return pako.inflate(bytes);
        } catch (e2) {
          return null;
        }
      }
    }
    return null;
  }

  async function readTextFromFile(file) {
    const name = (file.name || "").toLowerCase();
    const ext = name.slice(name.lastIndexOf("."));
    const buf = await file.arrayBuffer();
    const head = new Uint8Array(buf.slice(0, 8));
    const isZip = head[0] === 0x50 && head[1] === 0x4b;
    const isOle = head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0;
    const isPdf = head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46;

    if (ext === ".pdf" || isPdf) return await parsePdf(buf);
    if (ext === ".xlsx" || ext === ".xls" || ext === ".csv" || ext === ".tsv") return await parseSheet(buf, ext);
    if (isZip || ext === ".hwpx") return await parseHwpx(buf);
    if (isOle || ext === ".hwp") return parseHwp(buf);
    throw new Error("지원하지 않는 파일 형식입니다: " + (ext || "알 수 없음"));
  }

  /* --- 엑셀/CSV: SheetJS --- */
  function parseSheet(buf, ext) {
    if (!window.XLSX) throw new Error("엑셀 해석 라이브러리를 불러오지 못했습니다. 새로고침 후 다시 시도해 주세요.");
    const wb = XLSX.read(U8(buf), { type: "array", cellDates: false, cellText: true });
    const out = [];
    wb.SheetNames.forEach((sn) => {
      const ws = wb.Sheets[sn];
      if (!ws) return;
      const csv = XLSX.utils.sheet_to_csv(ws, { FS: "\t", RS: "\n", blankrows: false });
      const clean = csv
        .split("\n")
        .map((l) => l.replace(/\t+/g, " ").replace(/\s+$/, ""))
        .filter((l) => l.trim())
        .join("\n");
      if (clean.trim()) out.push("[" + sn + "]\n" + clean);
    });
    const text = out.join("\n\n");
    if (!text.trim()) throw new Error("엑셀에서 글자를 찾지 못했습니다. 셀에 내용이 있는지 확인해 주세요.");
    return { text, kind: ext === ".csv" ? "CSV" : "엑셀", sheets: wb.SheetNames.length };
  }

  /* --- PDF: pdf.js --- */
  async function parsePdf(buf) {
    const lib = window.pdfjsLib;
    if (!lib) throw new Error("PDF 해석 라이브러리를 불러오지 못했습니다. 새로고침 후 다시 시도해 주세요.");
    try {
      lib.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js";
    } catch (e) {}
    const doc = await lib.getDocument({ data: U8(buf), useSystemFonts: true }).promise;
    const pages = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      let lastY = null;
      let line = [];
      const lines = [];
      content.items.forEach((it) => {
        if (!it.str) return;
        const y = it.transform ? Math.round(it.transform[5]) : null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
          lines.push(line.join("").replace(/\s+$/, ""));
          line = [];
        }
        line.push(it.str);
        if (it.hasEOL) {
          lines.push(line.join("").replace(/\s+$/, ""));
          line = [];
        }
        lastY = y;
      });
      if (line.length) lines.push(line.join(""));
      const t = lines.filter((l) => l.trim()).join("\n");
      if (t.trim()) pages.push(t);
    }
    const text = pages.join("\n\n");
    if (!text.trim())
      throw new Error("이 PDF는 글자가 이미지로 들어 있어(스캔본) 텍스트를 뽑을 수 없습니다. 아래 붙여넣기 칸을 이용해 주세요.");
    return { text, kind: "PDF", pages: doc.numPages };
  }

  /* --- HWPX: zip + XML --- */
  async function parseHwpx(buf) {
    if (!window.JSZip) throw new Error("HWPX 해석 라이브러리를 불러오지 못했습니다. 새로고침 후 다시 시도해 주세요.");
    const zip = await JSZip.loadAsync(U8(buf));
    const names = Object.keys(zip.files)
      .filter((n) => /^Contents\/section\d+\.xml$/i.test(n))
      .sort((a, b) => (+a.replace(/\D/g, "") || 0) - (+b.replace(/\D/g, "") || 0));
    const parts = [];
    for (const n of names) {
      const xml = await zip.file(n).async("string");
      parts.push(hwpxXmlToText(xml));
    }
    let text = parts.filter(Boolean).join("\n\n");
    if (!text.trim()) {
      const prev = zip.file("Preview/PrvText.txt");
      if (prev) text = await prev.async("string");
    }
    if (!text.trim()) throw new Error("HWPX에서 글자를 찾지 못했습니다.");
    return { text: text.replace(/\n{3,}/g, "\n\n").trim(), kind: "HWPX", sections: names.length };
  }

  function hwpxXmlToText(xml) {
    let doc;
    try {
      doc = new DOMParser().parseFromString(xml, "application/xml");
    } catch (e) {
      return "";
    }
    if (!doc || doc.getElementsByTagName("parsererror").length) return "";
    const root = doc.documentElement;
    const out = [];
    const walk = (node) => {
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 1) {
          const ln = (c.localName || c.nodeName.split(":").pop() || "").toLowerCase();
          if (ln === "p") {
            if (out.length && out[out.length - 1] !== "\n") out.push("\n");
            walk(c);
            out.push("\n");
          } else if (ln === "t" || ln === "text") {
            out.push(c.textContent || "");
          } else if (ln === "br") {
            out.push("\n");
          } else if (ln === "linesegarray" || ln === "lineseg") {
            /* 배치 정보는 건너뜀 */
          } else {
            walk(c);
          }
        }
      }
    };
    walk(root);
    return out
      .join("")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  /* --- HWP 5.0: CFB(OLE2) + deflate + HWPTAG_PARA_TEXT(67) --- */
  function parseHwp(buf) {
    if (!window.CFB) throw new Error("한글 문서 해석 라이브러리를 불러오지 못했습니다. 새로고침 후 다시 시도해 주세요.");
    let cfb;
    try {
      cfb = CFB.read(U8(buf), { type: "array" });
    } catch (e) {
      throw new Error("한글 파일 구조를 읽지 못했습니다. 파일이 손상되었거나 배포용 문서일 수 있습니다.");
    }
    const findEntry = (path) => {
      const want = String(path).replace(/^Root Entry[\/\\]/, "");
      const paths = cfb.FullPaths || [];
      for (let i = 0; i < paths.length; i++) {
        const fp = String(paths[i] || "").replace(/^Root Entry[\/\\]/, "");
        if (fp === want) {
          const ent = (cfb.FileIndex || [])[i];
          if (ent && ent.content) return ent;
        }
      }
      try {
        return CFB.find(cfb, path);
      } catch (e) {
        return null;
      }
    };
    const header = findEntry("FileHeader");
    if (!header || !header.content) throw new Error("한글 5.0 문서가 아닙니다.");
    const hv = header.content;
    const props = hv.length >= 40 ? hv[36] | (hv[37] << 8) | (hv[38] << 16) | (hv[39] << 24) : 0;
    const compressed = (props & 1) === 1;
    const encrypted = (props & 2) === 2;
    if (encrypted) throw new Error("암호가 설정된 한글 문서는 점검할 수 없습니다. 암호를 풀어 저장한 뒤 올려 주세요.");

    const sections = [];
    for (let i = 0; i < cfb.FullPaths.length; i++) {
      const fp = cfb.FullPaths[i] || "";
      const m = fp.match(/BodyText[\/\\]Section(\d+)$/i);
      if (m) sections.push({ no: +m[1], path: fp.replace(/^Root Entry[\/\\]/, "") });
    }
    sections.sort((a, b) => a.no - b.no);

    const texts = [];
    let failedInflate = 0;
    sections.forEach((s) => {
      const entry = findEntry(s.path);
      if (!entry || !entry.content) return;
      let data = entry.content;
      if (compressed) {
        const inf = inflateAny(data);
        if (!inf) {
          failedInflate++;
          return;
        }
        data = inf;
      }
      hwpRecordsToText(data).forEach((t) => {
        const v = t.replace(/\n+$/g, "");
        if (v.trim()) texts.push(v);
      });
    });

    let text = texts.join("\n").replace(/\u0000/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

    if (!text.trim() || failedInflate) {
      const prev = findEntry("PrvText");
      if (prev && prev.content) {
        const pv = decodeUtf16(prev.content);
        if (pv && /[가-힣]{2,}/.test(pv) && pv.replace(/\s/g, "").length > text.replace(/\s/g, "").length) text = pv.trim();
      }
    }
    if (!text.trim()) throw new Error("한글 문서에서 글자를 찾지 못했습니다. (배포용·암호 문서이거나 표 안의 그림만 있을 수 있습니다)");
    return { text, kind: "HWP", sections: sections.length };
  }

  function decodeUtf16(bytes) {
    try {
      let s = "";
      const n = Math.floor(bytes.length / 2);
      for (let i = 0; i < n; i++) {
        const c = bytes[i * 2] | (bytes[i * 2 + 1] << 8);
        s += c === 10 || c === 13 ? "\n" : c === 0 ? "" : String.fromCharCode(c);
      }
      return s;
    } catch (e) {
      return "";
    }
  }

  function hwpRecordsToText(data) {
    const out = [];
    let i = 0;
    const n = data.length;
    const u32 = (p) => (data[p] | (data[p + 1] << 8) | (data[p + 2] << 16) | (data[p + 3] << 24)) >>> 0;
    const chunks = [];
    while (i + 4 <= n) {
      const head = u32(i);
      i += 4;
      const tag = head & 0x3ff;
      let size = (head >>> 20) & 0xfff;
      if (size === 0xfff) {
        if (i + 4 > n) break;
        size = u32(i);
        i += 4;
      }
      if (i + size > n) break;
      if (tag === 67) chunks.push(i);
      i += size;
    }
    // 기록을 건너뛰며 텍스트만 뽑는다
    let p = 0;
    const m = data.length;
    while (p + 4 <= m) {
      const head = (data[p] | (data[p + 1] << 8) | (data[p + 2] << 16) | (data[p + 3] << 24)) >>> 0;
      p += 4;
      const tag = head & 0x3ff;
      let size = (head >>> 20) & 0xfff;
      if (size === 0xfff) {
        size = (data[p] | (data[p + 1] << 8) | (data[p + 2] << 16) | (data[p + 3] << 24)) >>> 0;
        p += 4;
      }
      if (p + size > m) break;
      if (tag === 67) {
        const end = p + size - (size % 2);
        let q = p;
        let buf = "";
        while (q + 2 <= end) {
          const c = data[q] | (data[q + 1] << 8);
          if (c === 10 || c === 13) {
            buf += "\n";
            q += 2;
          } else if (c === 9) {
            buf += " ";
            q += 2;
          } else if (c < 32) {
            // 확장 제어 문자(24~31)는 8글자, 그 밖의 제어 문자는 1글자
            q += c >= 24 ? 16 : 2;
          } else {
            buf += String.fromCharCode(c);
            q += 2;
          }
        }
        out.push(buf);
      }
      p += size;
    }
    return out;
  }

  /* ============================================================
     4. 기재요령 근거 색인 (data.js 559건)
     ============================================================ */
  const SRC_LABEL = { rule2026: "2026 기재요령", guide2026: "2026 길라잡이", check2026: "2026 현장점검", qa2023: "질의회신 사례집", minwon2025: "2025 민원 사례집" };
  const PAGE_PATH = {};
  CH.forEach((c) => {
    const k = c.src + ":" + c.p;
    if (PAGE_PATH[k]) return;
    const s = SEC[c.s];
    const bits = [];
    if (s) bits.push(s.no + " " + s.title);
    if (c.h1 && c.h1 !== (s && s.title)) bits.push(c.h1);
    PAGE_PATH[k] = bits.join(" › ");
  });
  const basis = (page, src) => ({
    label: SRC_LABEL[src || "rule2026"] || "2026 기재요령",
    page: page,
    src: src || "rule2026",
    path: PAGE_PATH[(src || "rule2026") + ":" + page] || "",
  });

  function openPage(page, src) {
    if (window.__SG_UI && window.__SG_UI.openPage) return window.__SG_UI.openPage(page, src || "rule2026");
    const url = "./?p=" + page;
    toast("근거 " + page + "쪽");
  }

  /* ============================================================
     5. 로컬 규칙 점검
     ============================================================ */
  const SEV = { danger: "위험", warn: "주의", info: "확인" };
  const TYPE = { rule: "기재요령", style: "오타·문체", consistency: "일시·정합성" };

  const RULE_DICT = [
    {
      re: /\b(TOEIC|TOEFL|TEPS|HSK|JPT|JLPT|DELF|DALF|TESTDAF|DSH|DSD|TORFL|DELE|ZD)\b/gi,
      title: "공인어학시험 응시·성적 기재",
      sev: "danger",
      why: "공인어학시험 참여 사실과 그 성적·수상 실적은 ‘행동특성 및 종합의견’을 포함해 생기부 어느 항목에도 기재할 수 없습니다.",
      fix: "어학시험명·점수·등급과 그에 따른 능력 평가 표현을 삭제하세요.",
      page: 18,
    },
    {
      re: /(한자능력검정|상공회의소한자|실용한자|한자급수|YBM\s*상무한검|한자자격검정)/g,
      title: "한자급수시험 기재",
      sev: "danger",
      why: "한자급수시험은 기재불가 공인어학시험 목록에 포함되어 있습니다.",
      fix: "한자시험 응시·급수 관련 내용을 삭제하세요.",
      page: 18,
    },
    {
      re: /(경시대회|올림피아드|교외\s*대회|전국\s*대회|교내\s*대회|수상\s*실적|(?<![가-힣])(금상|은상|동상|장려상|최우수상|우수상|대상)(?![가-힣])|대상\s*수상)/g,
      title: "대회 참여·수상 실적 기재",
      sev: "danger",
      why: "교과·비교과 관련 교내·외 대회 참여 사실과 성적·수상 실적은 기재할 수 없습니다. 교내대회는 ‘수상경력’ 항목에만 입력할 수 있습니다.",
      fix: "대회명·수상 사실을 빼고, 활동 과정에서 보인 탐구 태도와 성장만 서술하세요.",
      page: 18,
    },
    {
      re: /(표창장|감사장|공로상|장관상|교육감상|시장상)/g,
      title: "교외상(표창·감사장) 기재",
      sev: "danger",
      why: "교외 기관·단체(장)에게 받은 교외상은 표창장·감사장·공로상까지 모두 기재할 수 없습니다.",
      fix: "수상·표창 관련 서술을 삭제하세요.",
      page: 18,
    },
    {
      re: /(인증시험)/g,
      title: "교내·외 인증시험 기재",
      sev: "danger",
      why: "교내·외 인증시험 참여 사실이나 그 성적은 기재할 수 없습니다.",
      fix: "인증시험 응시 사실과 성적을 삭제하세요.",
      page: 18,
    },
    {
      re: /(소논문|논문|학회지|학술지|투고|등재)/g,
      title: "논문 투고·등재 기재",
      sev: "danger",
      why: "논문을 학회지 등에 투고·등재하거나 학회 등에서 발표한 사실은 기재할 수 없습니다.",
      fix: "논문·학회 발표 관련 서술을 삭제하고 탐구 과정만 남기세요.",
      page: 18,
    },
    {
      re: /(도서\s*출간|저서|출간)/g,
      title: "도서 출간 기재",
      sev: "danger",
      why: "도서출간 사실은 기재할 수 없습니다.",
      fix: "출간 사실을 삭제하세요.",
      page: 18,
    },
    {
      re: /(특허|실용신안|지식재산권|상표권|디자인권|출원\s*(번호|사실|등록)|(?<!주민)등록번호)/g,
      title: "지식재산권 출원·등록 기재",
      sev: "danger",
      why: "지식재산권(특허·실용신안·상표·디자인 등) 출원 또는 등록 사실은 기재할 수 없습니다.",
      fix: "출원·등록 사실을 삭제하고 활동 내용만 서술하세요.",
      page: 18,
    },
    {
      re: /(어학연수|해외\s*봉사|해외\s*활동\s*실적|국제\s*교류\s*캠프)/g,
      title: "해외 어학연수·활동 실적 기재",
      sev: "danger",
      why: "어학연수, 봉사활동 등 해외 활동실적 및 관련 내용은 기재할 수 없습니다.",
      fix: "해외 활동 사실과 기간을 삭제하세요.",
      page: 18,
    },
    {
      re: /(모의고사|수능|학력평가|전국연합|모평)/g,
      title: "모의고사·수능 관련 기재",
      sev: "danger",
      why: "모의고사·수능 등 사교육 유발 요인이 큰 시험 관련 내용은 생기부에 기재할 수 없습니다. (기재 금지 항목: 각종 시험 참여 사실과 성적)",
      fix: "시험명·성적·등급 관련 서술을 삭제하세요.",
      page: 18,
    },
    {
      re: /(부모님|부모의|아버지|어머니|학부모|가정\s*환경|경제적\s*지위|직장명|직위명|직종명)/g,
      title: "부모의 사회·경제적 지위 암시",
      sev: "danger",
      cap: 1,
      why: "부모(친인척 포함)의 사회·경제적 지위(직종명, 직업명, 직장명, 직위명 등)를 암시하는 내용은 기재할 수 없습니다.",
      fix: "가정 배경·부모 직업 관련 서술을 삭제하고 학생의 행동과 성장만 남기세요.",
      page: 18,
    },
    {
      re: /(장학생|장학금)/g,
      title: "장학생·장학금 기재",
      sev: "danger",
      why: "장학생·장학금 관련 내용은 기재할 수 없습니다.",
      fix: "장학금 수혜 사실을 삭제하세요.",
      page: 19,
    },
    {
      re: /([가-힣]{2,6}대학교|[가-힣]{2,5}대(?:학)?(?=[\s,.)]|$)|KAIST|카이스트|POSTECH|포스텍|UNIST|GIST)/g,
      title: "특정 대학명 기재",
      sev: "danger",
      why: "구체적인 특정 대학명은 기재할 수 없습니다. 진로 희망은 분야·계열 수준으로 서술합니다.",
      fix: "대학명을 빼고 ‘생명과학 분야’, ‘공학 계열’처럼 분야로 표현하세요.",
      page: 19,
    },
    {
      re: /(\(주\)|㈜|재단법인|사단법인|협회|재단|연구원|위원회|센터|법인)/g,
      title: "기관명·단체명 기재 확인",
      sev: "warn",
      why: "구체적인 특정 기관명(기구·단체·조직 포함)은 원칙적으로 기재할 수 없습니다. 교육관련기관과 봉사활동의 ‘장소 또는 주관기관명’은 예외입니다.",
      fix: "교육관련기관이거나 봉사활동 장소·주관기관이면 그대로 두고, 그 밖의 단체명은 ‘지역 환경단체’처럼 일반화하세요.",
      page: 19,
    },
    {
      re: /([가-힣]{2,4}\s*강사|강사\s*[가-힣]{2,4}|[가-힣]{2,4}\s*교수님?)/g,
      title: "특정 강사명 기재",
      sev: "warn",
      why: "학생이 참여한 강의(교육활동)의 특정 강사명은 기재할 수 없습니다.",
      fix: "강사 이름을 빼고 ‘전문가 초청 강의’처럼 서술하세요.",
      page: 19,
    },
    {
      re: /(출판사|출판|저자|역자)/g,
      title: "출판사·저자 기재 확인",
      sev: "warn",
      why: "독서활동은 도서 제목과 저자까지만 입력하며, 출판사 등 상호명은 기재하지 않습니다.",
      fix: "출판사·상호명을 삭제하세요.",
      page: 19,
    },
    {
      re: /(ChatGPT|챗GPT|제미나이|Gemini|생성형\s*AI|AI\s*활용|인공지능으로\s*작성)/gi,
      title: "AI 생성 자료 기재",
      sev: "warn",
      why: "AI로 생성한 자료를 서술형 항목에 그대로 입력하는 행위는 금지됩니다. 윤문 등 보조 수단으로 쓴 경우에도 실제 수행과 다른 허위·과장 여부를 확인해야 합니다.",
      fix: "AI 언급을 빼고 교사가 직접 관찰한 내용으로 다시 쓰세요.",
      page: 19,
    },
    {
      re: /(제출하였음|제출함|작성하여\s*제출|학생이\s*작성)/g,
      title: "학생이 작성한 자료를 그대로 기재",
      sev: "warn",
      why: "서술형 항목에 기재될 내용을 학생이 작성해 제출하도록 하는 행위는 금지됩니다.",
      fix: "학생이 쓴 문장을 그대로 옮기지 말고, 교사가 관찰·평가한 내용으로 서술하세요.",
      page: 19,
    },
  ];

  const NOUN_HINT = /(함|임|음|됨|보임|기여함|나타남|드러남|보여줌|않음|있음|없음|갖춤|이끎|도움|다함|컸음|깊어짐)$/;
  const VERB_END = [
    [/했다$/, "함"],
    [/하였다$/, "함"],
    [/되었었다$/, "되었음"],
    [/되었다$/, "됨"],
    [/되어진다$/, "됨"],
    [/된다$/, "됨"],
    [/한다$/, "함"],
    [/있다$/, "있음"],
    [/없다$/, "없음"],
    [/이다$/, "임"],
    [/였다$/, "였음"],
    [/이었다$/, "이었음"],
    [/같다$/, "같음"],
    [/보인다$/, "보임"],
    [/보였다$/, "보임"],
    [/나타났다$/, "나타남"],
    [/기여했다$/, "기여함"],
    [/주었다$/, "줌"],
    [/받았다$/, "받음"],
    [/않았다$/, "않음"],
    [/컸다$/, "컸음"],
    [/높았다$/, "높음"],
    [/많았다$/, "많음"],
    [/노력했다$/, "노력함"],
    [/참여했다$/, "참여함"],
    [/완성했다$/, "완성함"],
    [/발표했다$/, "발표함"],
    [/정리했다$/, "정리함"],
    [/분석했다$/, "분석함"],
    [/탐구했다$/, "탐구함"],
    [/했습니다$/, "함"],
    [/하였습니다$/, "함"],
    [/됩니다$/, "됨"],
    [/입니다$/, "임"],
    [/합니다$/, "함"],
    [/있습니다$/, "있음"],
    [/없습니다$/, "없음"],
    [/됩니다$/, "됨"],
    [/보입니다$/, "보임"],
    [/입니다$/, "임"],
    [/했다\.$/, "함."],
  ];

  const TYPOS = [
    ["몇일", "며칠"],
    ["오랫만", "오랜만"],
    ["역활", "역할"],
    ["금새", "금세"],
    ["설겆이", "설거지"],
    ["찌게", "찌개"],
    ["됬", "됐"],
    ["갯수", "개수"],
    ["데이타", "데이터"],
    ["화일", "파일"],
    ["희안", "희한"],
    ["웬지", "왠지"],
    ["왠일", "웬일"],
    ["할려고", "하려고"],
    ["갈려고", "가려고"],
    ["먹을려고", "먹으려고"],
    ["바램", "바람"],
    ["담궈", "담가"],
    ["되어짐", "됨"],
    ["되어지는", "되는"],
    ["에 있어서", "에서"],
    ["을 통해", "을 통해"],
    ["그러므로", "그러므로"],
    ["더불어", "더불어"],
    ["각각의", "각"],
    ["상당히", "매우"],
    ["매우 매우", "매우"],
    ["아주 아주", "아주"],
    ["많은 많은", "많은"],
    ["것이다", "것임"],
    ["수 있었다", "수 있었음"],
    ["할 수 있다", "할 수 있음"],
    ["보여주었다", "보여줌"],
  ];

  function snippetAt(text, idx, len, pad) {
    const p = pad == null ? 34 : pad;
    const s = Math.max(0, idx - p);
    const e = Math.min(text.length, idx + len + p);
    return (s > 0 ? "… " : "") + text.slice(s, e).replace(/\s+/g, " ").trim() + (e < text.length ? " …" : "");
  }

  function splitSentences(text) {
    const out = [];
    const re = /[^\n.。!?]+[.。!?]?/g;
    let m;
    while ((m = re.exec(text))) {
      const s = m[0].trim();
      if (s) out.push({ s, i: m.index });
    }
    return out;
  }

  function runLocalRules(text) {
    const F = [];
    const push = (f) => {
      const key = f.type + "|" + f.title + "|" + (f.hit || f.snippet || "");
      if (F.some((x) => x._k === key)) return;
      const same = F.filter((x) => x.title === f.title).length;
      if (same >= (f.cap || 2)) return;
      f._k = key;
      f.source = "rule";
      F.push(f);
    };

    /* --- (1) 기재요령 금지어 --- */
    RULE_DICT.forEach((d) => {
      const re = new RegExp(d.re.source, d.re.flags.includes("g") ? d.re.flags : d.re.flags + "g");
      let m;
      let n = 0;
      while ((m = re.exec(text)) && n < 4) {
        if (!m[0]) break;
        push({
          type: "rule",
          sev: d.sev,
          cap: d.cap,
          title: d.title,
          hit: m[0],
          snippet: snippetAt(text, m.index, m[0].length),
          why: d.why,
          fix: d.fix,
          basis: basis(d.page, "rule2026"),
        });
        n++;
      }
    });

    /* --- (2) 서술형 종결(명사형 어미) --- */
    const sents = splitSentences(text);
    let nounCnt = 0;
    let verbCnt = 0;
    const verbHits = [];
    sents.forEach(({ s, i }) => {
      if (s.replace(/\s/g, "").length < 6) return;
      const core = s.replace(/[.。!?\s]+$/, "");
      let matched = null;
      for (const [re, to] of VERB_END) {
        if (re.test(core)) {
          matched = { re, to };
          break;
        }
      }
      if (matched) {
        verbCnt++;
        /* 어절 중간에서 잘리지 않도록 마지막 2~3어절을 잡는다 */
        const tailOf = (str) => {
          const w = str.split(" ").filter(Boolean);
          let out = w.slice(-1).join(" ");
          for (let k = w.length - 2; k >= 0 && out.length < 6; k--) out = w[k] + " " + out;
          return out;
        };
        const tail = tailOf(core);
        if (verbHits.length < 8)
          verbHits.push({
            type: "style",
            sev: "warn",
            cap: 5,
            title: "서술형 종결 어미(명사형 아님)",
            hit: tail,
            snippet: snippetAt(text, Math.max(i, i + s.length - 8), 8),
            why:
              "특기사항 등 서술형 문장은 명사형 어미로 종결해야 합니다. ‘" +
              tail +
              "’는 서술형 종결입니다. (같은 문서 안에서 명사형과 서술형이 섞이면 문체 일관성도 깨집니다)",
            fix:
              "‘" + tail + "’ → ‘" + core.replace(new RegExp(matched.re.source + "$"), matched.to) + "’ 형태로 바꾸세요.",
            basis: basis(30, "rule2026"),
          });
      } else if (NOUN_HINT.test(core)) {
        nounCnt++;
      }
    });
    verbHits.forEach(push);
    if (nounCnt && verbCnt) {
      push({
        type: "style",
        sev: "warn",
        title: "명사형·서술형 종결 혼용",
        hit: "혼용",
        snippet: "명사형 종결 " + nounCnt + "문장 / 서술형 종결 " + verbCnt + "문장",
        why: "한 문서(항목) 안에서 명사형(‘~함’, ‘~임’)과 서술형(‘~했다’, ‘~합니다’) 종결이 섞여 있습니다.",
        fix: "서술형 종결을 모두 명사형으로 통일하세요.",
        basis: basis(30, "rule2026"),
      });
    }

    /* --- (3) 특수문자·문단구분 기호 --- */
    const special = /([①②③④⑤⑥⑦⑧⑨⑩❶❷❸❹❺❻❼❽❾❿▶◀◆■□★☆→※])/g;
    let sm;
    const seenSpecial = new Set();
    let firstSpecial = -1;
    while ((sm = special.exec(text))) {
      seenSpecial.add(sm[1]);
      if (firstSpecial < 0) firstSpecial = sm.index;
      if (seenSpecial.size > 12) break;
    }
    if (seenSpecial.size) {
      push({
        type: "style",
        sev: "info",
        title: "특수문자·문단구분 기호 사용",
        hit: [...seenSpecial].join(" "),
        snippet: snippetAt(text, Math.max(0, firstSpecial), 2, 30),
        why: "서술형 항목 입력 시 특수문자와 문단구분 기호(번호) 입력은 지양합니다. 문서에서 " + [...seenSpecial].join(" ") + " 기호가 쓰였습니다.",
        fix: "기호를 빼고 문장으로 풀어 쓰거나 문단을 나누세요.",
        basis: basis(30, "rule2026"),
      });
    }

    /* --- (4) 오탈자·띄어쓰기·문장부호 --- */
    TYPOS.forEach(([bad, good]) => {
      if (!bad || bad === good) return;
      const idx = text.indexOf(bad);
      if (idx < 0) return;
      push({
        type: "style",
        sev: "warn",
        title: "오탈자·표현 오류: " + bad,
        hit: bad,
        snippet: snippetAt(text, idx, bad.length),
        why: "‘" + bad + "’ → ‘" + good + "’ (맞춤법)",
        fix: "‘" + bad + "’ → ‘" + good + "’",
        basis: null,
      });
    });

    const dd = text.match(/[^.\s]\.\.[^.\s]?/);
    if (dd) {
      push({
        type: "style",
        sev: "warn",
        title: "마침표 중복",
        hit: "..",
        snippet: snippetAt(text, text.indexOf(".."), 2),
        why: "문장부호가 중복되었습니다.",
        fix: "마침표를 하나만 남기세요.",
        basis: null,
      });
    }
    const cjk = text.match(/[가-힣]\s*。/);
    if (cjk) {
      push({
        type: "style",
        sev: "warn",
        title: "한글 문장부호(。) 사용",
        hit: "。",
        snippet: snippetAt(text, text.indexOf("。"), 1),
        why: "한글 문서에는 마침표(.)를 사용합니다.",
        fix: "‘。’ → ‘.’",
        basis: null,
      });
    }
    const spaceBeforeDot = text.match(/[가-힣]\s+\./);
    if (spaceBeforeDot) {
      push({
        type: "style",
        sev: "info",
        title: "마침표 앞 띄어쓰기",
        hit: " .",
        snippet: snippetAt(text, text.indexOf(spaceBeforeDot[0]), spaceBeforeDot[0].length),
        why: "마침표는 앞말에 붙여 씁니다.",
        fix: "‘ .’ → ‘.’",
        basis: null,
      });
    }
    const dblSpace = text.match(/[가-힣]\s{2,}[가-힣]/);
    if (dblSpace) {
      push({
        type: "style",
        sev: "info",
        title: "불필요한 이중 공백",
        hit: "  ",
        snippet: snippetAt(text, text.indexOf(dblSpace[0]), dblSpace[0].length),
        why: "글자 사이 공백이 두 칸 이상입니다.",
        fix: "공백을 한 칸으로 정리하세요.",
        basis: null,
      });
    }
    const repeatWord = text.match(/([가-힣]{2,5})\s+\1/);
    if (repeatWord) {
      push({
        type: "style",
        sev: "warn",
        title: "같은 말 반복",
        hit: repeatWord[0],
        snippet: snippetAt(text, text.indexOf(repeatWord[0]), repeatWord[0].length),
        why: "같은 단어가 연속으로 반복되었습니다.",
        fix: "한 번만 쓰세요.",
        basis: null,
      });
    }

    /* --- (5) 날짜·요일·학년도 --- */
    const seenDate = new Set();
    const dateRe = /(\d{4}|\d{1,2})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{1,2})\.?/g;
    let dm;
    while ((dm = dateRe.exec(text))) {
      const yRaw = dm[1];
      const m = +dm[2];
      const d = +dm[3];
      const hasYear = yRaw.length === 4;
      const y = hasYear ? +yRaw : ACADEMIC_YEAR;
      const after = text.slice(dm.index + dm[0].length, dm.index + dm[0].length + 12);
      const wm = after.match(/^\s*\(?\s*([월화수목금토일])\s*\)?/);
      const stated = wm ? wm[1] : null;
      const real = weekdayOf(y, m, d);
      const key = y + "-" + m + "-" + d + "-" + stated;
      if (seenDate.has(key)) continue;
      seenDate.add(key);
      if (!real) {
        push({
          type: "consistency",
          sev: "danger",
          title: "존재하지 않는 날짜",
          hit: dm[0],
          snippet: snippetAt(text, dm.index, dm[0].length),
          why: y + "년 " + m + "월 " + d + "일은 달력에 없는 날짜입니다.",
          fix: "실제 날짜로 바로잡고 요일도 함께 확인하세요.",
          basis: null,
        });
        continue;
      }
      if (stated && stated !== real) {
        push({
          type: "consistency",
          sev: "danger",
          title: "날짜와 요일 불일치",
          hit: dm[0],
          snippet: snippetAt(text, dm.index, dm[0].length),
          why: "기재된 날짜 " + y + ". " + m + ". " + d + ". 은 실제로 " + real + "요일입니다. 문서에는 (" + stated + ")로 적혀 있습니다.",
          fix: "(" + real + ")로 고치거나 날짜를 확인하세요.",
          basis: null,
        });
      }
      if (hasYear && (y < ACADEMIC_YEAR || y > ACADEMIC_YEAR + 1)) {
        push({
          type: "consistency",
          sev: "warn",
          title: "학년도와 다른 연도",
          hit: dm[0],
          snippet: snippetAt(text, dm.index, dm[0].length),
          why: "이 문서는 " + ACADEMIC_YEAR + "학년도 생기부로 보이는데 " + y + "년 날짜가 있습니다.",
          fix: "해당 학년도 활동인지 확인하고 연도를 맞추세요.",
          basis: null,
        });
      }
    }
    const yearRe = /(20\d{2})\s*학년도/g;
    let ym;
    while ((ym = yearRe.exec(text))) {
      if (+ym[1] !== ACADEMIC_YEAR) {
        push({
          type: "consistency",
          sev: "warn",
          title: "학년도 표기 불일치",
          hit: ym[0],
          snippet: snippetAt(text, ym.index, ym[0].length),
          why: "문서에 " + ym[0] + "가 있습니다. 2026학년도 생기부 기준으로 점검합니다.",
          fix: "학년도 표기를 확인하세요.",
          basis: null,
        });
        break;
      }
    }

    /* --- (6) 시간 역전·형식 --- */
    const timeRe = /(\d{1,2})\s*[:시]\s*(\d{1,2})?\s*분?\s*[~∼\-–]\s*(\d{1,2})\s*[:시]\s*(\d{1,2})?/g;
    let tm;
    const seenTime = new Set();
    while ((tm = timeRe.exec(text))) {
      if (seenTime.has(tm[0])) continue;
      seenTime.add(tm[0]);
      const h1 = +tm[1];
      const m1 = tm[2] ? +tm[2] : 0;
      const h2 = +tm[3];
      const m2 = tm[4] ? +tm[4] : 0;
      if (h1 > 24 || h2 > 24 || m1 > 59 || m2 > 59) {
        push({
          type: "consistency",
          sev: "danger",
          title: "시간 표기 오류",
          hit: tm[0],
          snippet: snippetAt(text, tm.index, tm[0].length),
          why: "24시를 넘거나 60분을 넘는 시각이 있습니다.",
          fix: "실제 시각으로 고치세요.",
          basis: null,
        });
      } else if (h2 * 60 + m2 <= h1 * 60 + m1) {
        push({
          type: "consistency",
          sev: "danger",
          title: "시간 역전(끝이 시작보다 빠름)",
          hit: tm[0],
          snippet: snippetAt(text, tm.index, tm[0].length),
          why: "종료 시각이 시작 시각보다 빠르거나 같습니다.",
          fix: "시작·종료 시각을 확인하세요.",
          basis: null,
        });
      }
    }

    /* --- (7) 봉사활동: 1일 8시간 초과 / 누계 검증 --- */
    const volRe = /(\d{4})\s*\.\s*(\d{1,2})\s*\.\s*(\d{1,2})\.?\s*(?:\([월화수목금토일]\))?[^\n]{0,80}?(\d{1,2})\s*시간/g;
    let vm;
    const byDay = {};
    const vols = [];
    while ((vm = volRe.exec(text))) {
      const key = vm[1] + "-" + vm[2] + "-" + vm[3];
      const hh = +vm[4];
      byDay[key] = (byDay[key] || 0) + hh;
      vols.push({ key, hh, idx: vm.index, raw: vm[0] });
    }
    Object.keys(byDay).forEach((k) => {
      if (byDay[k] > 8) {
        const v = vols.find((x) => x.key === k);
        push({
          type: "consistency",
          sev: "danger",
          title: "봉사활동 1일 8시간 초과",
          hit: byDay[k] + "시간",
          snippet: snippetAt(text, v ? v.idx : 0, 40),
          why: "봉사활동은 수업시간을 포함해 1일 최대 8시간까지만 인정됩니다(헌혈은 1회 4시간·연 3회). 이 날짜의 합계가 " + byDay[k] + "시간입니다.",
          fix: "인정 시간을 8시간 이내로 조정하세요.",
          basis: basis(82, "rule2026"),
        });
      }
    });
    const sumAll = vols.reduce((a, v) => a + v.hh, 0);
    const tot = text.match(/누계\s*(?:시간)?\s*[:：]?\s*(\d{1,3})\s*시간/);
    if (tot && vols.length) {
      const stated = +tot[1];
      if (stated !== sumAll) {
        push({
          type: "consistency",
          sev: "warn",
          title: "봉사활동 누계 불일치",
          hit: "누계 " + stated + "시간",
          snippet: snippetAt(text, tot.index, tot[0].length),
          why: "적힌 실적 " + vols.length + "건을 더하면 " + sumAll + "시간인데 누계는 " + stated + "시간입니다.",
          fix: "누계 시간을 " + sumAll + "시간으로 고치거나 실적 시간을 확인하세요.",
          basis: basis(73, "rule2026"),
        });
      }
    }

    /* --- (8) 500자(1,500Byte) 초과 --- */
    const blocks = text.split(/\n{2,}/).filter((b) => b.trim().length > 40);
    blocks.forEach((b) => {
      const by = neisBytes(b);
      if (by > CHAR_LIMIT.byte) {
        push({
          type: "consistency",
          sev: "warn",
          title: "특기사항 글자수 초과 가능",
          hit: by.toLocaleString() + "Byte",
          snippet: b.slice(0, 60).replace(/\s+/g, " ") + " …",
          why: "한 덩어리가 " + by.toLocaleString() + "Byte입니다. 특기사항은 항목별 500자(한글 1,500Byte)까지입니다.",
          fix: "항목 단위로 나누었을 때 500자를 넘지 않는지 확인하세요.",
          basis: basis(162, "rule2026"),
        });
      }
    });

    return F.map((f) => {
      delete f._k;
      return f;
    });
  }

  /* ============================================================
     6. AI 정밀 점검 (Apps Script inspect 모드)
     ============================================================ */
  /* 한 구간 4,500자 · 최대 30구간(약 13만 5천 자)까지 AI 점검.
     반 전체 생기부(30명 × 2,000~3,000자 ≒ 6만~9만 자)를 한 번에 넣을 수 있는 크기. */
  const CHUNK_CHARS = 4500;
  const MAX_CHUNKS = 30;

  function splitChunks(text, size) {
    const out = [];
    const lines = text.split("\n");
    let buf = "";
    lines.forEach((l) => {
      if (l.length > size) {
        if (buf) {
          out.push(buf);
          buf = "";
        }
        for (let i = 0; i < l.length; i += size) out.push(l.slice(i, i + size));
        return;
      }
      if (buf.length + l.length + 1 > size) {
        out.push(buf);
        buf = "";
      }
      buf += (buf ? "\n" : "") + l;
    });
    if (buf.trim()) out.push(buf);
    return out.filter((c) => c.trim());
  }

  /* AI에게 늘 함께 보여 줄 기재요령 쪽수: 기재 금지(18·19), 명사형 종결(30), 봉사 8시간(82), 글자수(162) */
  const FIXED_PAGES = [18, 19, 30, 82, 162];

  function contextsForChunk(chunk) {
    const out = [];
    const seen = new Set();
    const add = (c) => {
      if (!c || seen.has(c.src + ":" + c.i)) return;
      seen.add(c.src + ":" + c.i);
      out.push({
        label: SRC_LABEL[c.src] || "2026 기재요령",
        page: c.p,
        path: PAGE_PATH[c.src + ":" + c.p] || "",
        text: ((c.ti ? c.ti + "\n" : "") + c.t).slice(0, 1400),
      });
    };
    FIXED_PAGES.forEach((p) => {
      CH.filter((c) => c.src === "rule2026" && c.p === p)
        .slice(0, 2)
        .forEach(add);
    });
    const dbg = window.__SG_DEBUG;
    if (dbg && dbg.search) {
      const q = chunk.replace(/\n/g, " ").slice(0, 160);
      let hits = [];
      try {
        hits = dbg.search(q, { limit: 8 }) || [];
      } catch (e) {
        hits = [];
      }
      hits
        .filter((h) => h.c && h.c.src === "rule2026")
        .slice(0, 2)
        .forEach((h) => add(h.c));
    }
    return out.slice(0, 8);
  }

  const AI_FAIL_TEXT = {
    no_url: "AI 중계 주소가 없습니다.",
    timeout: "AI 응답이 늦었습니다.",
    network: "AI 서버에 연결하지 못했습니다.",
    bad_response: "AI 응답을 읽지 못했습니다.",
    upstream: "AI 모델이 응답하지 않았습니다.",
    quota: "AI 사용 한도를 넘었습니다.",
    no_key: "AI 키가 없거나 올바르지 않습니다.",
  };

  function aiFailText(res) {
    return (res && AI_FAIL_TEXT[res.error]) || "AI 점검을 마치지 못했습니다.";
  }

  /* 경과·남은 시간 표시용 (예: 2분 05초) */
  function fmtSpan(ms) {
    const s = Math.max(0, Math.round((ms || 0) / 1000));
    if (s < 60) return s + "초";
    return Math.floor(s / 60) + "분 " + String(s % 60).padStart(2, "0") + "초";
  }

  async function callInspect(payload) {
    // 공유용 페이지: 브라우저에서 본인 Gemini 키로 Google API 직접 호출
    if (window.__SG_DIRECT_GEMINI && typeof window.__SG_DIRECT_GEMINI.inspect === "function") {
      return window.__SG_DIRECT_GEMINI.inspect(payload);
    }
    if (!CFG.apiUrl) return { ok: false, error: "no_url" };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CFG.inspectTimeoutMs || 55000);
    try {
      const res = await fetch(CFG.apiUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
        redirect: "follow",
      });
      const txt = await res.text();
      let data;
      try {
        data = JSON.parse(txt);
      } catch (e) {
        return { ok: false, error: "bad_response", detail: txt.slice(0, 300) };
      }
      if (!data.ok) return { ok: false, error: data.error || "empty", detail: data.detail };
      return { ok: true, findings: data.findings || [], summary: data.summary || "", model: data.model, truncated: !!data.truncated };
    } catch (e) {
      return { ok: false, error: e.name === "AbortError" ? "timeout" : "network", detail: String(e.message || e) };
    } finally {
      clearTimeout(timer);
    }
  }

  /* ============================================================
     7. 화면 상태·렌더
     ============================================================ */
  const state = {
    file: null,
    fileInfo: null,
    rawText: "",
    text: "",
    masked: true,
    maskCount: 0,
    local: [],
    ai: [],
    aiState: "idle",
    filter: "all",
    busy: false,
  };

  const TYPE_BADGE = { rule: "기재요령", style: "문체", consistency: "정합성" };

  function sevClass(s) {
    return s === "danger" ? "sev-danger" : s === "warn" ? "sev-warn" : "sev-info";
  }

  function findingHTML(f, i) {
    const b = f.basis;
    const srcTag = f.source === "ai" ? '<span class="insp-src ai">AI</span>' : '<span class="insp-src rule">규칙</span>';
    return `<article class="finding ${sevClass(f.sev)}" data-i="${i}">
      <div class="finding-head">
        <span class="sev ${sevClass(f.sev)}">${SEV[f.sev] || "확인"}</span>
        <span class="ftype t-${f.type}">${TYPE_BADGE[f.type] || f.type}</span>
        ${srcTag}
        <h3>${esc(f.title)}</h3>
      </div>
      ${f.snippet ? `<p class="finding-snippet">${esc(f.snippet)}</p>` : ""}
      ${f.why ? `<p class="finding-why">${esc(f.why)}</p>` : ""}
      ${b ? `<div class="finding-foot">
          <button class="act" data-page="${b.page}" data-src="${b.src || "rule2026"}">근거 ${esc(b.label)} p.${b.page}</button>
          ${b.path ? `<span class="finding-path">${esc(b.path)}</span>` : ""}
        </div>` : ""}
      ${f.fix ? `<div class="finding-fix"><span>수정 제안</span><code>${esc(f.fix)}</code><button class="act tiny" data-copy="${esc(f.fix)}">복사</button></div>` : ""}
    </article>`;
  }

  function counts() {
    const all = state.local.concat(state.ai);
    return {
      all: all.length,
      rule: all.filter((f) => f.type === "rule").length,
      style: all.filter((f) => f.type === "style").length,
      consistency: all.filter((f) => f.type === "consistency").length,
      danger: all.filter((f) => f.sev === "danger").length,
      warn: all.filter((f) => f.sev === "warn").length,
      info: all.filter((f) => f.sev === "info").length,
    };
  }

  function renderSummary() {
    const el = $("#inspSummary");
    if (!el) return;
    const c = counts();
    if (!c.all) {
      el.innerHTML = "";
      el.hidden = true;
      return;
    }
    el.hidden = false;
    const chips = [
      ["all", "전체", c.all],
      ["danger", "위험", c.danger],
      ["warn", "주의", c.warn],
      ["info", "확인", c.info],
      ["rule", "기재요령", c.rule],
      ["style", "오타·문체", c.style],
      ["consistency", "일시·정합성", c.consistency],
    ];
    el.innerHTML = `
      <div class="sum-grid">
        <div class="sum-card"><span>전체 지적</span><strong>${c.all}</strong></div>
        <div class="sum-card danger"><span>위험</span><strong>${c.danger}</strong></div>
        <div class="sum-card warn"><span>주의</span><strong>${c.warn}</strong></div>
        <div class="sum-card info"><span>확인</span><strong>${c.info}</strong></div>
      </div>
      <div class="filter-chips">
        ${chips
          .map(
            ([k, label, n]) =>
              `<button class="chip ${state.filter === k ? "is-on" : ""}" data-filter="${k}">${label} ${n}</button>`
          )
          .join("")}
      </div>
      <p class="sum-note">${state.aiState === "done" ? "로컬 규칙 + AI 정밀 점검 결과" : "로컬 규칙 점검 결과"} · 기준: 2026학년도 중학교 기재요령</p>`;
  }

  function filtered() {
    const all = state.local.concat(state.ai);
    const f = state.filter;
    if (f === "all") return all;
    if (f === "danger" || f === "warn" || f === "info") return all.filter((x) => x.sev === f);
    return all.filter((x) => x.type === f);
  }

  function renderResults() {
    const el = $("#inspResults");
    if (!el) return;
    const list = filtered();
    if (!list.length) {
      el.innerHTML = state.busy
        ? ""
        : `<div class="insp-empty"><b>지적된 항목이 없습니다.</b><p>로컬 규칙에서 걸린 내용이 없습니다. AI 정밀 점검까지 실행해 보세요.</p></div>`;
      return;
    }
    const order = { danger: 0, warn: 1, info: 2 };
    const sorted = list.slice().sort((a, b) => (order[a.sev] - order[b.sev]) || 0);
    el.innerHTML = sorted.map((f, i) => findingHTML(f, i)).join("");
    bindResultActions();
  }

  function bindResultActions() {
    $$("#inspResults [data-page]").forEach((b) =>
      b.addEventListener("click", () => openPage(+b.dataset.page, b.dataset.src || "rule2026"))
    );
    $$("#inspResults [data-copy]").forEach((b) =>
      b.addEventListener("click", () => copyText(b.dataset.copy))
    );
  }

  function renderFileInfo() {
    const el = $("#inspFileInfo");
    if (!el) return;
    if (!state.text) {
      el.hidden = true;
      el.innerHTML = "";
      return;
    }
    el.hidden = false;
    const raw = state.rawText || "";
    const by = neisBytes(state.text);
    const chars = state.text.replace(/\s/g, "").length;
    const info = state.fileInfo || {};
    el.innerHTML = `
      <div class="file-line">
        <span class="file-name">${esc(state.file ? state.file.name : "붙여넣은 텍스트")}</span>
        ${info.kind ? `<span class="file-chip">${esc(info.kind)}</span>` : ""}
        ${state.file ? `<span class="file-chip">${(state.file.size / 1024).toFixed(1)}KB</span>` : ""}
        <span class="file-chip">${state.text.length.toLocaleString()}자(공백 포함)</span>
        <span class="file-chip">NEIS ${by.toLocaleString()}Byte</span>
        <span class="file-chip ${by > CHAR_LIMIT.byte ? "over" : ""}">500자 기준 ${Math.round((by / CHAR_LIMIT.byte) * 100)}%</span>
        ${state.maskCount ? `<span class="file-chip mask">개인정보 ${state.maskCount}곳 가림</span>` : ""}
        <button class="act tiny" id="inspPreviewBtn" aria-expanded="false">미리보기</button>
      </div>
      <pre class="insp-preview" id="inspPreview" hidden>${esc(state.text.slice(0, 6000))}${
      state.text.length > 6000 ? "\n… (앞 6,000자만 표시)" : ""
    }</pre>`;
    const pb = $("#inspPreviewBtn");
    if (pb)
      pb.addEventListener("click", () => {
        const p = $("#inspPreview");
        p.hidden = !p.hidden;
        pb.setAttribute("aria-expanded", String(!p.hidden));
        pb.textContent = p.hidden ? "미리보기" : "접기";
      });
    void raw;
  }

  function statusLine(msg, kind) {
    const el = $("#inspStatus");
    if (!el) return;
    if (!msg) {
      el.hidden = true;
      el.innerHTML = "";
      return;
    }
    el.hidden = false;
    el.className = "insp-status " + (kind || "");
    el.innerHTML = msg;
  }

  /* ============================================================
     8. 실행 흐름
     ============================================================ */
  function setText(raw, info) {
    state.rawText = raw;
    state.fileInfo = info || null;
    applyMask();
    state.local = [];
    state.ai = [];
    state.aiState = "idle";
    state.filter = "all";
    renderFileInfo();
    renderSummary();
    renderResults();
    statusLine("", "");
  }

  function applyMask() {
    if (state.masked) {
      const m = maskText(state.rawText);
      state.text = m.text;
      state.maskCount = m.count;
    } else {
      state.text = state.rawText;
      state.maskCount = 0;
    }
  }

  async function handleFiles(files) {
    const list = Array.from(files || []);
    if (!list.length) return;
    if (state.busy) return;
    state.busy = true;
    const file = list[0];
    statusLine('<span class="spin"></span> 파일을 읽는 중… (' + esc(file.name) + ")", "busy");
    try {
      const parsed = await readTextFromFile(file);
      state.file = file;
      setText(parsed.text, parsed);
      statusLine(`<b>${esc(file.name)}</b>에서 ${parsed.text.length.toLocaleString()}자를 읽었습니다. 아래 <b>규칙 점검</b>을 눌러 주세요.`, "ok");
      if (list.length > 1) toast("여러 파일 중 첫 번째 파일만 점검합니다.");
    } catch (e) {
      state.file = null;
      setText("", null);
      statusLine("<b>파일을 읽지 못했습니다.</b> " + esc(e.message || e) + "<br>아래 칸에 내용을 직접 붙여넣어 점검할 수 있습니다.", "err");
    } finally {
      state.busy = false;
    }
  }

  function runLocal() {
    const text = state.text.trim();
    if (!text) {
      statusLine("먼저 파일을 올리거나 내용을 붙여넣어 주세요.", "err");
      return;
    }
    state.local = runLocalRules(text);
    state.filter = "all";
    renderSummary();
    renderResults();
    const c = counts();
    statusLine(
      `로컬 규칙 점검 완료 · <b>${c.all}건</b> (위험 ${c.danger} · 주의 ${c.warn} · 확인 ${c.info})` +
        (state.aiState === "done" ? " — AI 정밀 점검 결과도 함께 표시 중" : " — 더 정확히 보려면 <b>AI 정밀 점검</b>을 실행하세요."),
      "ok"
    );
    const el = $("#inspSummary");
    if (el && el.scrollIntoView) el.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  const coreOf = (s) => String(s || "").replace(/[^0-9a-zA-Z가-힣]/g, "").slice(0, 14);

  function mergeAiFindings(list) {
    const out = state.ai.slice();
    const seen = new Set(out.map((f) => (f.type || "") + "|" + (f.title || "") + "|" + (f.snippet || "").slice(0, 40)));
    // 로컬 규칙이 이미 잡은 내용은 AI가 다시 지적해도 한 번만 보여 준다
    const normTitle = (t) => String(t || "").replace(/[^0-9a-zA-Z가-힣]/g, "");
    const localCores = state.local
      .map((f) => ({
        type: f.type,
        title: normTitle(f.title),
        core: coreOf(f.hit || f.snippet),
        snip: coreOf(f.snippet),
      }))
      .filter((x) => x.core.length >= 2 || x.title.length >= 3);
    list.forEach((f) => {
      const item = {
        type: f.type === "기재요령" || f.type === "rule" ? "rule" : f.type === "문체" || f.type === "style" ? "style" : "consistency",
        sev: f.severity === "위험" ? "danger" : f.severity === "주의" ? "warn" : "info",
        title: f.title || f.issue || "지적 사항",
        snippet: f.snippet || f.quote || "",
        why: f.why || f.reason || "",
        fix: f.suggestion || f.fix || "",
        basis: f.page ? basis(+f.page, f.label && /길라잡이/.test(f.label) ? "guide2026" : "rule2026") : f.basis && f.basis.page ? basis(+f.basis.page, "rule2026") : null,
        source: "ai",
      };
      const key = item.type + "|" + item.title + "|" + item.snippet.slice(0, 40);
      if (seen.has(key)) return;
      const core = coreOf(item.snippet);
      const tn = normTitle(item.title);
      const dup = localCores.some((l) => {
        if (l.type !== item.type) return false;
        if (l.title && tn && l.title.length >= 3 && tn.length >= 3 && (tn.indexOf(l.title) >= 0 || l.title.indexOf(tn) >= 0)) return true;
        if (core.length < 2) return false;
        return l.core.indexOf(core) >= 0 || core.indexOf(l.core) >= 0 || (l.snip && l.snip.indexOf(core) >= 0);
      });
      if (dup) return;
      // 날짜·요일·시간·시수 계산 문제는 기재요령 쪽수가 없는 항목이라, 엉뚱한 쪽수를 붙이지 않는다
      if (item.type === "consistency" && item.basis && [82, 73, 162].indexOf(item.basis.page) < 0) item.basis = null;
      if (item.type === "consistency" && !item.basis && /날짜|요일|시간|시수|누계/.test(item.title + item.why)) item.basis = null;
      seen.add(key);
      out.push(item);
    });
    // 구간이 많은 긴 문서에서 뒤 구간 지적이 잘리지 않도록 넉넉히 둔다
    state.ai = out.slice(0, 200);
  }

  async function runAI() {
    const text = state.text.trim();
    if (!text) {
      statusLine("먼저 파일을 올리거나 내용을 붙여넣어 주세요.", "err");
      return;
    }
    if (!CFG.apiUrl && !(window.__SG_DIRECT_GEMINI && typeof window.__SG_DIRECT_GEMINI.inspect === "function")) {
      statusLine("AI 중계 주소가 설정되어 있지 않습니다. 로컬 규칙 점검 결과를 확인해 주세요.", "err");
      return;
    }
    // 공유용: 본인 Gemini 키가 없으면 키 입력 창을 띄우고 멈춘다 (규칙 점검은 그대로 사용 가능)
    const DG = window.__SG_DIRECT_GEMINI;
    if (DG && typeof DG.hasKey === "function" && !DG.hasKey()) {
      statusLine(
        "<b>AI 정밀 점검은 본인의 Gemini API 키가 필요합니다.</b> Google AI Studio에서 1분이면 무료로 발급받을 수 있어요. " +
          "키 없이도 <b>규칙 점검</b>은 바로 쓸 수 있습니다.",
        "err"
      );
      if (window.__SG_SHARE_UI) window.__SG_SHARE_UI.openKeyModal({ reason: "inspect", onSaved: runAI });
      return;
    }
    if (state.busy) return;
    if (!state.local.length) state.local = runLocalRules(text);
    state.busy = true;
    $("#inspRunAI").disabled = true;
    $("#inspRunLocal").disabled = true;
    state.aiState = "running";
    state.ai = [];
    renderSummary();

    const chunks = splitChunks(text, CHUNK_CHARS);
    const use = chunks.slice(0, MAX_CHUNKS);
    const checkedChars = use.reduce((n, c) => n + c.length, 0);
    const localAll = state.local;
    const startedAt = Date.now();
    let model = "";
    let fail = null;
    let failCount = 0;
    let failWhy = "";

    for (let i = 0; i < use.length; i++) {
      const elapsed = Date.now() - startedAt;
      statusLine(
        `<span class="spin"></span> AI 정밀 점검 ${i + 1}/${use.length} 구간 분석 중… (${use[i].length.toLocaleString()}자)` +
          (i > 0
            ? ` · ${fmtSpan(elapsed)} 경과 · 남은 약 ${fmtSpan((elapsed / i) * (use.length - i))}`
            : ` · 전체 ${use.length}구간, 끝날 때까지 창을 닫지 마세요`),
        "busy"
      );
      const chunkFindings = localAll
        .filter((f) => use[i].indexOf((f.hit || "").trim()) >= 0 || (f.snippet && use[i].indexOf(f.snippet.slice(2, 14)) >= 0))
        .slice(0, 8)
        .map((f) => ({ type: TYPE[f.type], severity: SEV[f.sev], title: f.title, snippet: f.snippet ? f.snippet.slice(0, 120) : "" }));
      const res = await callInspect({
        mode: "inspect",
        fileName: state.file ? state.file.name : "붙여넣은 텍스트",
        chunk: i + 1,
        chunks: use.length,
        text: use[i],
        localHits: chunkFindings,
        contexts: contextsForChunk(use[i]),
        academicYear: ACADEMIC_YEAR,
      });
      if (!res.ok) {
        // 한 구간이 실패해도 나머지 구간은 계속 점검한다 (한도·키 문제는 예외)
        fail = res;
        failCount++;
        if (!failWhy) failWhy = aiFailText(res);
        if (["no_url", "no_key", "quota", "no_text"].indexOf(res.error) >= 0) break;
        continue;
      }
      model = res.model || model;
      mergeAiFindings(res.findings || []);
      renderSummary();
      renderResults();
    }

    state.busy = false;
    $("#inspRunAI").disabled = false;
    $("#inspRunLocal").disabled = false;
    state.aiState = failCount >= use.length ? "idle" : "done";

    // 키가 거부되어 한 구간도 못 돌았다면 키 입력 창을 다시 띄운다
    if (fail && fail.error === "no_key" && window.__SG_SHARE_UI) {
      window.__SG_SHARE_UI.openKeyModal({ reason: "inspect", onSaved: runAI });
    }

    const c = counts();
    const summary = `전체 <b>${c.all}건</b> (위험 ${c.danger} · 주의 ${c.warn} · 확인 ${c.info})`;
    const notes = [];
    if (chunks.length > use.length) {
      notes.push(
        `문서가 길어 전체 ${text.length.toLocaleString()}자 중 앞 <b>${checkedChars.toLocaleString()}자</b>(${use.length}구간)까지만 점검했습니다. 나머지는 로컬 규칙 결과를 참고하세요.`
      );
    }
    if (failCount && failCount < use.length) {
      notes.push(`${use.length}개 구간 중 ${failCount}개 구간은 응답을 받지 못했습니다(${esc(failWhy)}). 다시 한 번 실행하면 모든 구간을 처음부터 점검합니다.`);
    }

    if (!failCount) {
      statusLine(
        `AI 정밀 점검 완료 · ${summary} · ${use.length}개 구간 · ${esc(model || "gemini")}` +
          notes.map((n) => `<br>${n}`).join(""),
        "ok"
      );
    } else if (failCount < use.length) {
      statusLine(
        `<b>일부 구간을 점검하지 못했습니다.</b> ${use.length - failCount}/${use.length} 구간 완료 · ${summary} · ${esc(model || "gemini")}` +
          notes.map((n) => `<br>${n}`).join("") +
          (fail && fail.detail ? `<br><small>${esc(String(fail.detail).slice(0, 160))}</small>` : ""),
        "err"
      );
    } else {
      statusLine(
        `<b>${esc(aiFailText(fail))}</b> 로컬 규칙 점검 결과(${c.all}건)는 그대로 있습니다.` +
          (fail && fail.detail ? `<br><small>${esc(String(fail.detail).slice(0, 160))}</small>` : ""),
        "err"
      );
    }
    renderSummary();
    renderResults();
  }

  /* ============================================================
     9. 샘플 생기부 (바로 테스트)
     ============================================================ */
  const SAMPLE = `2026학년도 1학기 학교생활기록부 발췌(샘플)

[인적사항]
성명: 김민준
주민등록번호: 110213-3456789
연락처: 010-1234-5678

[교과학습발달상황]
과학 / 2학년 1학기 세부능력 및 특기사항
과학적 탐구력을 바탕으로 자유탐구 활동에서 미세먼지 측정기를 직접 제작함. 모둠원과 협력하여 측정 데이터를 분석하고 결과를 보고서로 정리했다. TOEIC 900점을 취득하여 영어 독해 능력이 우수함. 서울대학교 과학영재교육원에서 주최한 캠프에 참가함. ① 탐구 계획 수립 ② 실험 수행 ③ 결과 공유의 과정을 주도함..

[창의적 체험활동상황]
자율·자치활동
학급 부회장으로서 2026.12.9.(화) 학급회의를 주도함. 2026.02.30. 학급 봉사활동 계획을 수립함.
동아리활동
과학탐구반에서 홍보 역활을 맡아 활동함.
진로활동
KAIST 입학을 목표로 생명과학 분야 진로를 탐색함. 08:30~09:00 오리엔테이션, 13:00~12:30 실험 안전교육을 이수함.

[봉사활동 실적]
2026.04.05.(일) ○○구 자원봉사센터 환경정화 4시간
2026.04.12.(일) ○○구 자원봉사센터 급식봉사 5시간
2026.06.07.(일) ○○구 자원봉사센터 나눔장터 10시간
누계 17시간

[행동특성 및 종합의견]
성실하고 책임감이 강한 학생임. 학급 활동에 적극적으로 참여합니다. 부모님이 의사로 활동하시며 가정환경이 안정적임. 몇일간 결석했으나 보충 학습을 하였다.`;

  /* ============================================================
     10. 초기화
     ============================================================ */
  function switchView(view) {
    const isInspect = view === "inspect";
    document.body.classList.toggle("view-inspect", isInspect);
    $("#viewChat").hidden = isInspect;
    $("#viewInspect").hidden = !isInspect;
    $$(".topbar-tabs .tab").forEach((b) => {
      const on = b.dataset.view === view;
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-selected", String(on));
    });
    if (!isInspect) {
      const p = $("#tocPanel");
      if (p) p.classList.remove("is-open");
      const bd = $("#tocBackdrop");
      if (bd) bd.hidden = true;
      document.body.classList.remove("toc-open");
    }
    try {
      history.replaceState(null, "", isInspect ? "#inspect" : location.pathname + location.search);
    } catch (e) {}
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  function init() {
    if (!$("#viewInspect")) return;

    $$(".topbar-tabs .tab").forEach((b) =>
      b.addEventListener("click", () => switchView(b.dataset.view))
    );

    const fileInput = $("#inspFile");
    $("#inspPick").addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => {
      handleFiles(fileInput.files);
      fileInput.value = "";
    });

    const drop = $("#inspDrop");
    ["dragenter", "dragover"].forEach((ev) =>
      drop.addEventListener(ev, (e) => {
        e.preventDefault();
        drop.classList.add("is-over");
      })
    );
    ["dragleave", "drop"].forEach((ev) =>
      drop.addEventListener(ev, (e) => {
        e.preventDefault();
        drop.classList.remove("is-over");
      })
    );
    drop.addEventListener("drop", (e) => {
      if (e.dataTransfer && e.dataTransfer.files) handleFiles(e.dataTransfer.files);
    });

    $("#inspSample").addEventListener("click", () => {
      state.file = null;
      setText(SAMPLE, { kind: "샘플" });
      statusLine("샘플 생기부를 불러왔습니다. <b>규칙 점검</b> 또는 <b>AI 정밀 점검</b>을 눌러 보세요.", "ok");
      setTimeout(runLocal, 60);
    });

    const paste = $("#inspPaste");
    let pasteTimer = null;
    paste.addEventListener("input", () => {
      clearTimeout(pasteTimer);
      pasteTimer = setTimeout(() => {
        const t = paste.value;
        if (!t.trim()) {
          state.file = null;
          setText("", null);
          return;
        }
        state.file = null;
        setText(t, { kind: "붙여넣기" });
      }, 400);
    });

    const maskToggle = $("#inspMask");
    maskToggle.checked = true;
    maskToggle.addEventListener("change", () => {
      state.masked = maskToggle.checked;
      applyMask();
      renderFileInfo();
      if (state.rawText) {
        state.local = runLocalRules(state.text);
        state.ai = [];
        state.aiState = "idle";
        renderSummary();
        renderResults();
      }
    });

    $("#inspRunLocal").addEventListener("click", runLocal);
    $("#inspRunAI").addEventListener("click", runAI);
    $("#inspClear").addEventListener("click", () => {
      state.file = null;
      paste.value = "";
      setText("", null);
      statusLine("", "");
    });

    if (location.hash === "#inspect") switchView("inspect");

    const q = new URLSearchParams(location.search).get("p");
    if (q) openPage(+q, "rule2026");

  }

  window.__SG_INSPECT = {
    runLocalRules, readTextFromFile, maskText, neisBytes, splitChunks, state, switchView, SAMPLE,
    parseHwp, parseHwpx, parseSheet, parsePdf, basis, counts, init,
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
