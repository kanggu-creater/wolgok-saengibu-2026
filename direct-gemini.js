/* 공유용 페이지 — 브라우저에서 본인 Gemini API 키로 직접 호출하는 어댑터
   ------------------------------------------------------------------
   · 강구 님 Apps Script(…/exec)는 절대 사용하지 않습니다.
   · 키는 이 브라우저 localStorage(키 이름: sg-share-gemini-key)에만 저장되고,
     AI 요청 때 Google Generative Language API 로만 전송됩니다.
   · Code.gs 의 SYSTEM_PROMPT / INSPECT_SYSTEM_PROMPT / 프롬프트 조립 /
     모델 폴백(gemini-3.5-flash-lite → 3.1-flash-lite → 2.5-flash-lite)을 그대로 옮겼습니다.
   · app.js / inspect.js 는 window.__SG_DIRECT_GEMINI 가 있으면 이 어댑터로 보냅니다.
   · 키 입력 UI 는 window.__SG_SHARE_UI.openKeyModal({ reason, onSaved }) 로 엽니다. */
(function () {
  "use strict";

  const CFG = window.SAENGIBU_CONFIG || {};
  const STORE_KEY = "sg-share-gemini-key";
  const MODELS = (Array.isArray(CFG.directModels) && CFG.directModels.length
    ? CFG.directModels
    : ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash-lite"]
  ).slice();
  const API_BASE = "https://generativelanguage.googleapis.com/v1beta/models/";
  const MAX_CONTEXT_CHARS = 9000;
  const MAX_TURNS = 6;
  const INSPECT_MAX_CHARS = 6000;
  const INSPECT_MAX_FINDINGS = 14;
  const HARD_STOP_MS = 150000; // 모델 폴백 전체 상한

  const SYSTEM_PROMPT = [
    "당신은 2026학년도 중학교 학교생활기록부 기재요령 전문 상담 AI입니다.",
    "제공된 [근거] 자료에 기반해서만 정확히 답합니다.",
    "2026학년도 기재요령과 과거 질의·회신사례집의 내용이 다를 경우 반드시 2026학년도 기재요령을 우선합니다.",
    '답변에는 근거의 출처와 쪽수를 〔2026 기재요령 p.82〕처럼 표시하고, 근거에 없는 내용은 추측하지 말고 "제공된 근거에서는 확인할 수 없습니다"라고 답합니다.',
    "",
    "답변 형식(한국어, 교사가 바로 읽고 쓸 수 있게):",
    "1) 첫 문장에 결론을 한 줄로 씁니다.",
    '2) 필요하면 "절차" 또는 "기준"을 2~5개 항목으로 나눠 씁니다.',
    "3) 출처는 문장 끝에 〔2026 기재요령 p.55〕처럼 전각괄호 안에 \"출처명 p.쪽수\"로만 씁니다.",
    "4) 근거 자료의 번호([1], [2] 같은 것)는 절대 답변에 쓰지 않습니다.",
    '5) 마지막에 "근거" 줄을 두고 사용한 출처를 "· 2026 기재요령 p.55" 형태로 나열합니다.',
    "6) 전체 400~700자. 인사말·서론·되풀이는 쓰지 않습니다.",
    "7) 학교마다 다를 수 있는 사항(학교장 결정, 학업성적관리위원회 심의 등)은 그 점을 한 줄로 밝힙니다.",
    "8) 근거가 질문의 일부만 다루면 아는 범위까지 답하고, 근거에 없는 부분만 확인할 수 없다고 밝힙니다."
  ].join("\n");

  const INSPECT_SYSTEM_PROMPT = [
    "당신은 2026학년도 중학교 학교생활기록부 기재요령에 따라 교사가 작성한 생기부 문장을 점검하는 검토자입니다.",
    "점검 범주는 세 가지입니다.",
    "1) 기재요령 위반: 사교육 유발(공인어학시험·교외수상·인증시험·모의고사/수능), 논문·도서출간·지식재산권, 해외 어학연수·활동, 부모의 사회경제적 지위 암시, 특정 대학명·기관명·상호명·강사명, 장학금, AI 생성 자료 그대로 입력 등.",
    "2) 오타·맞춤법·문체: 명사형 종결(예: ~함, ~임, ~음) 원칙 위반과 혼용, 오탈자·비문, 띄어쓰기, 마침표 누락·중복, 특수문자·문단구분 기호.",
    "3) 일시·시간·숫자 정합성: 존재하지 않는 날짜, 날짜와 요일 불일치, 학년도/학기 불일치, 시간 역전, 봉사활동 1일 8시간 초과, 시수·누계 불합계.",
    "반드시 [근거]에 있는 2026 기재요령 조항과 쪽수만 근거로 씁니다. 근거에 없는 조항을 만들어내지 않습니다.",
    "본문에 실제로 있는 문구만 발췌합니다. 없는 내용을 지어내지 않습니다.",
    "사소한 문체 취향은 지적하지 않고, 교사가 실제로 고쳐야 하는 것만 최대 12건 고릅니다.",
    "결과는 설명 없이 JSON 하나만 출력합니다."
  ].join("\n");

  /* ---------------------------- 키 보관 ---------------------------- */
  let memKey = "";

  function getKey() {
    try {
      const v = (localStorage.getItem(STORE_KEY) || "").trim();
      if (v) return v;
    } catch (e) {}
    return memKey;
  }
  function setKey(k) {
    memKey = String(k || "").trim();
    try {
      localStorage.setItem(STORE_KEY, memKey);
    } catch (e) {}
  }
  function clearKey() {
    memKey = "";
    try {
      localStorage.removeItem(STORE_KEY);
    } catch (e) {}
  }
  function hasKey() {
    return !!getKey();
  }
  function keyHint() {
    const k = getKey();
    return k ? "···" + k.slice(-4) : "";
  }

  /* ---------------------------- Gemini 호출 ---------------------------- */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function classifyError(err) {
    if (!err) return "upstream";
    if (err.name === "AbortError") return "timeout";
    const msg = String(err.message || err);
    const st = err.apiStatus || "";
    if (err.httpStatus === 429 || st === "RESOURCE_EXHAUSTED") return "quota";
    if (
      err.httpStatus === 400 ||
      err.httpStatus === 401 ||
      err.httpStatus === 403 ||
      st === "INVALID_ARGUMENT" ||
      st === "PERMISSION_DENIED" ||
      st === "UNAUTHENTICATED" ||
      /API key not valid|API_KEY_INVALID|invalid api key/i.test(msg)
    ) {
      return /API key not valid|API_KEY_INVALID|invalid api key/i.test(msg) || err.httpStatus === 403 ? "no_key" : "upstream";
    }
    if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) return "network";
    return "upstream";
  }

  async function callModel(model, key, prompt, systemPrompt, gen, timeoutMs) {
    const url = API_BASE + encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(key);
    const cfg = {
      temperature: gen && gen.temperature != null ? gen.temperature : 0.2,
      topP: gen && gen.topP != null ? gen.topP : 0.9,
      maxOutputTokens: (gen && gen.maxOutputTokens) || 2048
    };
    if (gen && gen.responseMimeType) cfg.responseMimeType = gen.responseMimeType;
    const body = {
      systemInstruction: { parts: [{ text: systemPrompt || SYSTEM_PROMPT }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: cfg
    };

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Math.max(8000, timeoutMs || 45000));
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: ctrl.signal
      });
      const txt = await res.text();
      let data = null;
      try {
        data = JSON.parse(txt);
      } catch (e) {}
      if (!res.ok || (data && data.error)) {
        const em = (data && data.error && data.error.message) || txt.slice(0, 240) || "HTTP " + res.status;
        const err = new Error("HTTP " + res.status + " " + em);
        err.httpStatus = res.status;
        err.apiStatus = (data && data.error && data.error.status) || "";
        throw err;
      }
      const cand = (data.candidates || [])[0];
      if (!cand) throw new Error("NO_CANDIDATE " + ((data.promptFeedback && data.promptFeedback.blockReason) || ""));
      const text = ((cand.content && cand.content.parts) || [])
        .map((p) => p.text || "")
        .join("")
        .trim();
      if (!text) throw new Error("EMPTY_ANSWER finish=" + cand.finishReason);
      return { text: text, model: data.modelVersion || model, usage: data.usageMetadata || null };
    } finally {
      clearTimeout(timer);
    }
  }

  /* 모델 폴백 + 503/429 재시도 (Code.gs 와 같은 순서) */
  async function runModels(key, prompt, systemPrompt, gen, timeoutMs) {
    const started = Date.now();
    let last = null;
    for (let i = 0; i < MODELS.length; i++) {
      const model = MODELS[i];
      for (let attempt = 0; attempt < 2; attempt++) {
        if (Date.now() - started > HARD_STOP_MS) break;
        try {
          return await callModel(model, key, prompt, systemPrompt, gen, timeoutMs);
        } catch (err) {
          last = err;
          const msg = String((err && err.message) || err);
          const retry = err && (err.httpStatus === 429 || err.httpStatus === 503);
          if (retry) {
            await sleep(700 + attempt * 900);
            continue;
          }
          break;
        }
      }
    }
    const e = new Error("ALL_MODELS_FAILED");
    e.last = last;
    e.reason = classifyError(last);
    throw e;
  }

  /* ---------------------------- 프롬프트 조립 (Code.gs 동일) ---------------------------- */
  function buildPrompt(question, history, contexts) {
    const parts = [];
    let used = 0;
    if (contexts.length) {
      parts.push("[근거]");
      for (let i = 0; i < contexts.length; i++) {
        const c = contexts[i] || {};
        const cite = "〔" + (c.label || "근거") + (c.page ? " p." + c.page : "") + "〕";
        const head = cite + (c.path ? " · " + c.path : "");
        let text = String(c.text || "").replace(/\s+\n/g, "\n").trim();
        if (text.length > 1800) text = text.slice(0, 1800) + " …";
        const block = head + "\n" + text + "\n";
        if (used + block.length > MAX_CONTEXT_CHARS) break;
        used += block.length;
        parts.push(block);
      }
    } else {
      parts.push("[근거]\n(검색된 근거 없음)");
    }

    if (history && history.length) {
      parts.push("[이어지는 대화]");
      const tail = history.slice(-MAX_TURNS);
      for (let j = 0; j < tail.length; j++) {
        const h = tail[j] || {};
        const who = h.role === "assistant" ? "AI" : "선생님";
        const t = String(h.text || "").slice(0, 400);
        if (t) parts.push(who + ": " + t);
      }
    }

    parts.push("[질문]\n" + question);
    parts.push(
      "위 [근거]에 있는 내용만으로 답하세요. 근거에 없으면 추측하지 말고 확인할 수 없다고 밝히세요. " +
        "2026학년도 기재요령 내용을 과거 사례보다 우선하세요."
    );
    return parts.join("\n\n");
  }

  function buildInspectPrompt(text, body) {
    const parts = [];
    const local = body.localHits || [];
    const contexts = body.contexts || [];

    parts.push("[점검 대상]");
    parts.push("파일: " + String(body.fileName || "생기부") + (body.chunks ? " (" + (body.chunk || 1) + "/" + body.chunks + " 구간)" : ""));
    parts.push("학년도: " + (body.academicYear || 2026) + "학년도 중학교");

    if (contexts.length) {
      parts.push("");
      parts.push("[근거]");
      let used = 0;
      for (let i = 0; i < contexts.length; i++) {
        const c = contexts[i] || {};
        const head = "〔" + (c.label || "2026 기재요령") + (c.page ? " p." + c.page : "") + "〕" + (c.path ? " · " + c.path : "");
        const t = String(c.text || "").slice(0, 1500);
        if (used + t.length > MAX_CONTEXT_CHARS) break;
        used += t.length;
        parts.push(head);
        parts.push(t);
      }
    } else {
      parts.push("");
      parts.push("[근거]");
      parts.push("2026학년도 중학교 학교생활기록부 기재요령(교육부·한국교육학술정보원).");
    }

    if (local.length) {
      parts.push("");
      parts.push("[이미 규칙 점검에서 걸린 항목] (중복 지적은 피하고, 다른 문제를 찾으세요)");
      for (let j = 0; j < local.length && j < 8; j++) {
        const h = local[j] || {};
        parts.push("- (" + (h.severity || "주의") + "·" + (h.type || "") + ") " + String(h.title || "") + (h.snippet ? ' / "' + String(h.snippet).slice(0, 80) + '"' : ""));
      }
    }

    parts.push("");
    parts.push("[점검할 본문]");
    parts.push("<<<");
    parts.push(text);
    parts.push(">>>");
    parts.push("");
    parts.push("위 본문을 점검해 아래 JSON 형식으로만 답하세요.");
    parts.push('{"summary":"한 줄 총평","findings":[{"type":"기재요령|문체|정합성","severity":"위험|주의|확인","title":"지적 제목(20자 내)","snippet":"본문에서 그대로 따온 문제 구절","why":"왜 문제인지 1~2문장","page":18,"suggestion":"고친 문구 또는 삭제 안내"}]}');
    parts.push("page에는 [근거]에 실제로 있는 2026 기재요령 쪽수만 적고, 모르면 page를 빼세요. 문제가 없으면 findings를 빈 배열로 두세요.");
    return parts.join("\n");
  }

  function parseJsonLoose(text) {
    let s = String(text || "").trim();
    s = s.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
    const start = s.indexOf("{");
    const end = s.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    const body = s.slice(start, end + 1);
    try {
      return JSON.parse(body);
    } catch (e) {
      const fixed = body.replace(/,\s*([}\]])/g, "$1");
      try {
        return JSON.parse(fixed);
      } catch (e2) {
        return null;
      }
    }
  }

  function normalizeFindings(list) {
    const out = [];
    if (!list || !list.length) return out;
    for (let i = 0; i < list.length && out.length < INSPECT_MAX_FINDINGS; i++) {
      let f = list[i] || {};
      if (typeof f === "string") f = { title: f };
      const title = String(f.title || f.issue || f.problem || "").trim();
      const why = String(f.why || f.reason || f.detail || "").trim();
      if (!title && !why) continue;
      let sev = String(f.severity || f.level || "주의");
      if (sev.indexOf("위험") >= 0) sev = "위험";
      else if (sev.indexOf("확인") >= 0 || sev.indexOf("정보") >= 0) sev = "확인";
      else sev = "주의";
      let type = String(f.type || f.category || "기재요령");
      if (type.indexOf("문체") >= 0 || type.indexOf("오타") >= 0) type = "문체";
      else if (type.indexOf("정합") >= 0 || type.indexOf("일시") >= 0 || type.indexOf("날짜") >= 0) type = "정합성";
      else type = "기재요령";
      const page = parseInt(f.page || (f.basis && f.basis.page) || 0, 10);
      out.push({
        type: type,
        severity: sev,
        title: title || why.slice(0, 40),
        snippet: String(f.snippet || f.quote || f.text || "").slice(0, 240),
        why: why,
        page: page > 0 && page < 400 ? page : null,
        suggestion: String(f.suggestion || f.fix || "").slice(0, 300)
      });
    }
    return out;
  }

  /* ---------------------------- 어댑터 공개 API ---------------------------- */
  const ADAPTER = {
    hasKey: hasKey,
    keyHint: keyHint,
    setKey: setKey,
    clearKey: clearKey,
    models: MODELS.slice(),

    /* app.js callApi 대체: { question, history, contexts } → { ok, answer, model } */
    async chat(req) {
      const key = getKey();
      if (!key) return { ok: false, error: "no_key" };
      const question = String((req && req.question) || "").trim();
      if (!question) return { ok: false, error: "no_question" };
      const prompt = buildPrompt(question, (req && req.history) || [], (req && req.contexts) || []);
      try {
        const out = await runModels(key, prompt, SYSTEM_PROMPT, { temperature: 0.2, topP: 0.9, maxOutputTokens: 2048 }, CFG.timeoutMs || 45000);
        return { ok: true, answer: out.text, model: out.model };
      } catch (err) {
        const reason = err.reason || classifyError(err && err.last);
        const last = err && err.last;
        return {
          ok: false,
          error: reason === "no_key" ? "no_key" : reason,
          detail: last ? String(last.message || last).slice(0, 300) : String(err.message || err)
        };
      }
    },

    /* inspect.js callInspect 대체: 점검 payload → { ok, findings, summary, model } */
    async inspect(req) {
      const key = getKey();
      if (!key) return { ok: false, error: "no_key" };
      let text = String((req && req.text) || "").replace(/\u0000/g, "").trim();
      if (!text) return { ok: false, error: "no_text" };
      let truncated = false;
      if (text.length > INSPECT_MAX_CHARS) {
        text = text.slice(0, INSPECT_MAX_CHARS);
        truncated = true;
      }
      const prompt = buildInspectPrompt(text, req || {});
      try {
        const out = await runModels(
          key,
          prompt,
          INSPECT_SYSTEM_PROMPT,
          { temperature: 0.15, topP: 0.9, maxOutputTokens: 3072, responseMimeType: "application/json" },
          CFG.inspectTimeoutMs || 70000
        );
        const parsed = parseJsonLoose(out.text);
        if (!parsed) return { ok: false, error: "bad_response", detail: String(out.text).slice(0, 200) };
        return {
          ok: true,
          findings: normalizeFindings(parsed.findings || parsed.issues || parsed.result || []),
          summary: String(parsed.summary || parsed.overview || "").slice(0, 400),
          model: out.model,
          truncated: truncated
        };
      } catch (err) {
        const reason = err.reason || classifyError(err && err.last);
        const last = err && err.last;
        return {
          ok: false,
          error: reason === "no_key" ? "no_key" : reason,
          detail: last ? String(last.message || last).slice(0, 300) : String(err.message || err)
        };
      }
    }
  };
  window.__SG_DIRECT_GEMINI = ADAPTER;

  /* ---------------------------- 키 입력 UI ---------------------------- */
  const AISTUDIO = "https://aistudio.google.com/apikey";
  let modalEl = null;
  let pending = null; // { reason, onSaved }
  let els = null;

  function buildModal() {
    modalEl = document.createElement("div");
    modalEl.className = "modal key-modal";
    modalEl.id = "keyModal";
    modalEl.hidden = true;
    modalEl.innerHTML = `
      <div class="modal-card key-card" role="dialog" aria-modal="true" aria-labelledby="keyTitle">
        <div class="modal-head">
          <h2 id="keyTitle">🔑 내 Gemini API 키 설정</h2>
          <button class="icon-btn" id="keyClose" aria-label="닫기">✕</button>
        </div>
        <div class="modal-body key-body">
          <p class="key-lead">AI 상담과 AI 정밀 점검은 <b>이 브라우저에 저장한 본인의 Gemini API 키</b>로
            Google에 직접 요청합니다. 강구 님(월곡중) 서버나 계정은 전혀 거치지 않습니다.</p>

          <div class="key-guide">
            <b>키가 없으신가요?</b> <a href="${AISTUDIO}" target="_blank" rel="noopener noreferrer">Google AI Studio → API 키 만들기</a>
            에서 구글 계정으로 로그인해 <b>1분이면 무료 키</b>를 만들 수 있습니다(신용카드 필요 없음).
            무료 사용량 안에서 씁니다.
          </div>

          <label class="key-label" for="keyInput">Gemini API 키</label>
          <div class="key-field">
            <input type="password" id="keyInput" autocomplete="off" spellcheck="false" placeholder="API 키를 붙여넣기" aria-describedby="keyNote" />
            <button type="button" class="ghost-btn" id="keyShow" aria-label="키 보이기">보이기</button>
          </div>
          <p class="key-note" id="keyNote">키는 이 브라우저(localStorage)에만 저장되고, AI 요청 때 Google로만 전송됩니다.
            공용 컴퓨터라면 사용 후 <b>삭제</b>하세요.</p>
          <p class="key-msg" id="keyMsg" hidden></p>

          <div class="key-actions">
            <button type="button" class="btn-primary" id="keySave">저장</button>
            <button type="button" class="act" id="keyDelete">저장된 키 삭제</button>
            <button type="button" class="act tiny" id="keyLater">나중에</button>
          </div>
          <p class="key-foot">AI 점검 시 주민번호·전화·성명은 자동으로 가린 뒤 전송됩니다. 그래도 학생 이름 등은 한 번 더 확인하세요.</p>
        </div>
      </div>`;
    document.body.appendChild(modalEl);

    els = {
      input: modalEl.querySelector("#keyInput"),
      show: modalEl.querySelector("#keyShow"),
      save: modalEl.querySelector("#keySave"),
      del: modalEl.querySelector("#keyDelete"),
      later: modalEl.querySelector("#keyLater"),
      close: modalEl.querySelector("#keyClose"),
      msg: modalEl.querySelector("#keyMsg")
    };

    const close = () => closeKeyModal();
    els.close.addEventListener("click", close);
    els.later.addEventListener("click", close);
    modalEl.addEventListener("click", (e) => {
      if (e.target === modalEl) close();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && modalEl && !modalEl.hidden) close();
    });
    els.show.addEventListener("click", () => {
      const on = els.input.type === "text";
      els.input.type = on ? "password" : "text";
      els.show.textContent = on ? "보이기" : "가리기";
    });
    els.save.addEventListener("click", () => {
      const k = (els.input.value || "").trim();
      if (!k) {
        showMsg("키를 입력해 주세요.", true);
        els.input.focus();
        return;
      }
      if (/\s/.test(k) || k.length < 20) {
        showMsg("키 형식이 올바르지 않은 것 같습니다. 복사한 키 전체를 붙여 넣어 주세요.", true);
        els.input.focus();
        return;
      }
      setKey(k);
      els.input.value = "";
      els.input.type = "password";
      els.show.textContent = "보이기";
      refreshBadge();
      closeKeyModal(true);
      toast("내 Gemini 키를 저장했습니다" + (keyHint() ? " (" + keyHint() + ")" : ""));
      runPending();
    });
    els.del.addEventListener("click", () => {
      clearKey();
      els.input.value = "";
      els.del.hidden = true;
      els.save.textContent = "저장";
      refreshBadge();
      showMsg("저장된 키를 삭제했습니다. 이 브라우저에서는 AI 기능이 꺼집니다.", false);
      toast("저장된 Gemini 키를 삭제했습니다");
      if (window.__SG_APP && window.__SG_APP.checkConn) window.__SG_APP.checkConn();
    });
    els.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        els.save.click();
      }
    });
  }

  function showMsg(text, isErr) {
    if (!els) return;
    els.msg.textContent = text;
    els.msg.hidden = false;
    els.msg.className = "key-msg" + (isErr ? " is-err" : "");
  }

  function toast(text) {
    if (window.__SG_UI && typeof window.__SG_UI.toast === "function") {
      try {
        window.__SG_UI.toast(text);
        return;
      } catch (e) {}
    }
    const t = document.getElementById("toast");
    if (!t) return;
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (t.hidden = true), 2600);
  }

  function refreshBadge() {
    const on = hasKey();
    const btn = document.getElementById("keyBtn");
    if (btn) {
      btn.classList.toggle("is-on", on);
      btn.title = on
        ? "내 Gemini API 키가 설정되어 있습니다 (" + keyHint() + "). 눌러서 바꾸거나 삭제할 수 있습니다."
        : "내 Gemini API 키를 넣으면 AI 상담·AI 정밀 점검이 켜집니다.";
      const label = btn.querySelector(".key-badge-text");
      if (label) label.textContent = on ? "내 Gemini 키 " + keyHint() : "내 Gemini API 키";
      btn.setAttribute("aria-label", on ? "내 Gemini API 키 설정 (설정됨 " + keyHint() + ")" : "내 Gemini API 키 설정");
    }
    const btn2 = document.getElementById("keyBtn2");
    if (btn2) btn2.textContent = on ? "🔑 내 Gemini 키 " + keyHint() + " · 바꾸기" : "🔑 내 Gemini API 키 설정";
    const banner = document.getElementById("keyBanner");
    if (banner) banner.classList.toggle("is-on", on);
    const btext = document.getElementById("keyBannerText");
    if (btext) {
      btext.innerHTML = on
        ? `<b>내 Gemini 키 사용 중</b> (${keyHint()}) · AI 상담과 AI 정밀 점검이 이 브라우저에서 켜져 있습니다. 키는 이 브라우저에만 저장되고, Google 외에는 전송되지 않습니다.`
        : `<b>공유용 페이지</b> · AI 답변은 <b>본인의 Gemini API 키</b>로 동작하고, 키는 이 브라우저에만 저장됩니다.
              키가 없어도 <b>목차·원문 검색</b>과 <b>규칙 점검</b>은 그대로 쓸 수 있어요.`;
    }
  }

  function openKeyModal(opts) {
    if (!modalEl) buildModal();
    pending = opts && typeof opts.onSaved === "function" ? opts : null;
    const reason = (opts && opts.reason) || "";
    if (els) {
      els.msg.hidden = true;
      els.input.value = "";
      els.del.hidden = !hasKey();
      els.save.textContent = hasKey() ? "키 바꾸기" : "저장";
      if (reason === "inspect") els.input.placeholder = "API 키 붙여넣기 (AI 정밀 점검에 필요)";
      else els.input.placeholder = "API 키를 붙여넣기 (AIza… 또는 AQ.…)";
    }
    modalEl.hidden = false;
    document.body.classList.add("key-open");
    setTimeout(() => els && els.input.focus(), 60);
  }

  function closeKeyModal(saved) {
    if (modalEl) modalEl.hidden = true;
    document.body.classList.remove("key-open");
    if (!saved) pending = null;
    if (window.__SG_APP && window.__SG_APP.checkConn) window.__SG_APP.checkConn();
  }

  function runPending() {
    const p = pending;
    pending = null;
    if (p && p.onSaved) setTimeout(() => p.onSaved(), 30);
  }

  window.__SG_SHARE_UI = {
    openKeyModal: openKeyModal,
    closeKeyModal: closeKeyModal,
    refreshBadge: refreshBadge,
    hasKey: hasKey,
    keyHint: keyHint
  };

  function init() {
    document.querySelectorAll(".js-key-open").forEach((b) => {
      b.addEventListener("click", () => openKeyModal({ reason: "manual" }));
    });
    refreshBadge();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
