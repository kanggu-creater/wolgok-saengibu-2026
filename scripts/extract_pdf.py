#!/usr/bin/env python3
# 2026 학교생활기록부 기재요령(중) PDF -> 검색용 chunk JSON
import json, re
import pymupdf

PUA_MAP = {"\uf06c": "▪", "\uf06e": "▪", "\uf075": "▪", "\uf072": "▪", "\uf068": "▪",
           "\uf0e7": "→", "\uf0e8": "→", "\uf020": " ", "\uf0b7": "▪"}

PDF = "2026_생기부_기재요령_중.pdf"  # 저장소 루트에 PDF를 두고 실행
OFFSET = 6  # printed page = 1-based pdf page - 6

SECTIONS = [
    ("I", "학교생활기록부의 법적 근거", 1),
    ("II", "2026학년도 기재요령 안내", 16),
    ("II-01", "학교생활기록부 작성 시 유의사항", 18),
    ("II-02", "학교생활기록부 관련 문의 방법", 20),
    ("III", "「학교생활기록 작성 및 관리지침」 해설 및 기재요령", 22),
    ("01", "목적", 24),
    ("02", "적용범위", 25),
    ("03", "용어의 정의", 26),
    ("04", "처리요령", 27),
    ("05", "자료입력항목 및 출력서식", 31),
    ("06", "인적·학적사항", 32),
    ("07", "출결상황", 49),
    ("08", "수상경력", 62),
    ("09", "학교폭력 조치상황 관리", 67),
    ("10", "창의적 체험활동상황", 73),
    ("11", "일상생활 활동상황", 86),
    ("12", "교과학습발달상황", 88),
    ("13", "자유학기활동상황", 108),
    ("14", "독서활동상황", 113),
    ("15", "행동특성 및 종합의견", 115),
    ("16", "기타사항", 117),
    ("17", "자료의 보존", 119),
    ("18", "자료의 정정", 121),
    ("19", "자료의 제공", 128),
    ("20", "상업적 이용 제한", 131),
    ("21", "평가관리센터의 설치·운영 등", 131),
    ("22", "준용 등", 132),
    ("23", "재검토기한", 132),
    ("24", "부칙", 133),
    ("IV", "참고자료", 136),
    ("IV-01", "재외한국학교 현황", 138),
    ("IV-02", "청소년단체 현황", 140),
    ("IV-03", "대안학교 및 대안교육 특성화학교 현황", 142),
    ("IV-04", "시도교육청·교육지원청 직속(소속)기관 현황", 145),
    ("IV-05", "소년보호기관 관련 처리", 155),
    ("IV-06", "위탁학생, 병원학교·원격수업 등 학교 이외의 장소에서의 수강학생 처리", 161),
    ("IV-07", "학교생활기록부 영역별 입력 가능 최대 글자수", 162),
]

def section_for(page):
    cur = None
    for no, title, start in SECTIONS:
        if page >= start:
            cur = (no, title)
    return cur

BOLD_FONTS = {"TTAE6BB633tCID", "TT91EAE1BFtCID"}
SUBHEAD_FONT = "TTD9974692tCID"

H1_S = re.compile(r"^(\d{1,2})\.\s+(\S.*)$")
H2 = re.compile(r"^([가-하])\.\s*(\S.*)$")
BOX = re.compile(r"^[➊➋➌➍➎➏➐➑➒❿]\s*")
ART = re.compile(r"^제\d+조(의\d+)?\s*\(")
BANGJEOK = re.compile(r"^\[별표\s*\d+\]|^별표\s*\d+")
CIRCLED = re.compile(r"^[①-⑳]")

DROP_EXACT = {
    "2026학년도 학교생활기록부 기재요령 중학교",
    "17개 시도교육청",
}

def is_bold(it):
    return any(f in BOLD_FONTS and sz >= 10.3 for f, sz in it["f"])

def is_subhead(it):
    return any(f == SUBHEAD_FONT and sz >= 10.6 for f, sz in it["f"])

def build_lines(doc):
    pages = []
    for i, page in enumerate(doc):
        printed = i + 1 - OFFSET
        d = page.get_text("dict")
        items = []
        for b in d["blocks"]:
            if b["type"] != 0:
                continue
            for l in b["lines"]:
                txt = "".join(s["text"] for s in l["spans"])
                if not txt.strip():
                    continue
                fonts = [(s["font"], round(s["size"], 1)) for s in l["spans"] if s["text"].strip()]
                items.append({"y": round(l["bbox"][1], 1), "x": round(l["bbox"][0], 1),
                              "t": txt, "f": fonts})
        items.sort(key=lambda o: (o["y"], o["x"]))
        merged = []
        for it in items:
            if merged and abs(merged[-1]["y"] - it["y"]) < 3.2:
                prev = merged[-1]
                a, b = prev["t"].rstrip(), it["t"].lstrip()
                joiner = ""
                if a and b and a[-1] not in "([{「『‘“" and b[0] not in ")]}」』’”.,;:･·":
                    joiner = " "
                prev["t"] = a + joiner + b
                prev["f"] += it["f"]
            else:
                merged.append(dict(it))
        pages.append((printed, merged))
    return pages

def main():
    doc = pymupdf.open(PDF)
    pages = build_lines(doc)
    chunks = []
    cur = None
    head = {"1": "", "2": ""}
    prev_sec = None

    def flush():
        nonlocal cur
        if cur and cur["t"].strip():
            cur["t"] = re.sub(r"[ \t]+", " ", cur["t"]).strip()
            chunks.append(cur)
        cur = None

    def start(printed, sec):
        nonlocal cur
        cur = {"i": len(chunks), "p": printed, "s": sec[0], "st": sec[1],
               "h1": head["1"], "h2": head["2"], "t": "", "kind": "body"}

    for printed, lines in pages:
        if printed < 1 or printed in (16, 17, 23, 137):
            continue
        sec = section_for(printed)
        if sec != prev_sec:
            head["1"] = head["2"] = ""
            prev_sec = sec
        for it in lines:
            s = it["t"].strip().replace("\u0007", "").replace("\u0008", "")
            for k, v in PUA_MAP.items():
                s = s.replace(k, v)
            s = "".join(ch for ch in s if not ("\uf000" <= ch <= "\uf0ff"))
            if not s:
                continue
            if s == str(printed) or re.fullmatch(r"\d{1,3}", s):
                continue
            if s in DROP_EXACT:
                continue
            if any(sz >= 17 for _, sz in it["f"]):
                head["1"] = ""
                head["2"] = ""
                continue
            if "·····" in s or "……" in s:
                continue
            if re.fullmatch(r"\d{2}", s) and any(sz >= 15 for _, sz in it["f"]):
                continue

            kind, lvl = "body", 0
            if BANGJEOK.match(s) and len(s) < 60:
                kind, lvl = "head", 2
            elif ART.match(s) and is_subhead(it):
                kind, lvl = "law", 1
            elif (BOX.match(s) or s.startswith("▣")) and (is_subhead(it) or is_bold(it)) and len(s) < 45:
                kind, lvl = "box", 2
            elif is_bold(it) and len(s) < 38 and H1_S.match(s) and not s.endswith(("다.", "함.", "음.")):
                kind, lvl = "head", 1
            elif is_bold(it) and len(s) < 30 and H2.match(s) and not s.endswith(("다.", "함.", "음.")):
                kind, lvl = "head", 2
            elif s == "기재 방법" and is_subhead(it):
                kind, lvl = "box", 2
            elif s.startswith("<예시>") or s.startswith("<참고>") or s.startswith("[참고") or s.startswith("<관련"):
                kind = "ex"
            elif s.startswith(("※", "▪", "∙", "▸", "◆", "→")):
                kind = "note"

            if lvl == 1:
                if cur is not None and cur["s"] == (sec[0] if sec else ""):
                    flush()
                head["1"] = s
                head["2"] = ""
            elif lvl == 2:
                if cur is not None and len(cur["t"]) > 220:
                    flush()
                head["2"] = s

            if cur is not None and cur["p"] != printed:
                flush()
            if cur is not None and lvl and len(cur["t"]) > 220:
                flush()
            if cur is not None and len(cur["t"]) > 650 and kind in ("note", "ex"):
                flush()
            if cur is not None and len(cur["t"]) > 950:
                flush()

            if cur is None:
                start(printed, sec)
            if kind == "table" and cur["kind"] == "body":
                cur["kind"] = "table"
            if kind in ("law", "box", "head") and cur["kind"] == "body":
                cur["kind"] = kind
            if cur["t"]:
                sep = "\n" if kind in ("head", "table", "box", "law", "ex") else " "
            else:
                sep = ""
            cur["t"] += sep + s
        if cur is not None and len(cur["t"]) > 500:
            flush()
    flush()

    out = []
    for c in chunks:
        c["t"] = re.sub(r"[ \t]{2,}", " ", c["t"]).strip()
        if len(c["t"]) < 15:
            continue
        out.append(c)
    # 아주 짧은 조각(제목만 있는 줄 등)은 같은 쪽 다음 조각에 붙인다
    merged = []
    for c in out:
        if merged and len(merged[-1]["t"]) < 110 and merged[-1]["p"] == c["p"]:
            prev = merged[-1]
            prev["t"] = (prev["t"] + "\n" + c["t"]).strip()
            if c["p"] == prev["p"] and len(c["t"]) > len(prev["h2"] or ""):
                prev["h2"] = prev["h2"] or c["h2"]
            continue
        merged.append(c)
    out = merged
    # 131~132쪽은 한 쪽에 여러 조문이 있어 조문 기준으로 소재를 다시 매김
    art_map = {"제20조의2": ("20", "상업적 이용 제한"),
               "제20조의3": ("21", "평가관리센터의 설치·운영 등"),
               "제21조": ("22", "준용 등"),
               "제22조": ("23", "재검토기한")}
    for c in out:
        if c["p"] in (131, 132):
            m = re.search(r"제20조의(2|3)\(|제(21|22)조\(", c["t"][:80])
            if m:
                key = "제20조의2" if m.group(1) == "2" else "제20조의3" if m.group(1) == "3" else ("제21조" if m.group(2) == "21" else "제22조")
                if key in art_map:
                    c["s"], c["st"] = art_map[key]
        if c["p"] in (133, 134):
            c["s"], c["st"] = "24", "부칙"
    for n, c in enumerate(out):
        c["i"] = n
    json.dump(out, open("chunks_raw.json", "w"), ensure_ascii=False)
    print("chunks:", len(out), "chars:", sum(len(c["t"]) for c in out), "pages:", len(pages) - OFFSET)
    # coverage check
    raw = {}
    for printed, lines in pages:
        raw[printed] = sum(len(x["t"].strip()) for x in lines)
    got = {}
    for c in out:
        got[c["p"]] = got.get(c["p"], 0) + len(c["t"])
    for p in sorted(raw):
        if p < 1:
            continue
        if raw[p] > 200 and got.get(p, 0) < raw[p] * 0.55:
            print("LOW", p, raw[p], got.get(p, 0))

if __name__ == "__main__":
    main()
