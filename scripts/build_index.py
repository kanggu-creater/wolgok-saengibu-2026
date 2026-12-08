#!/usr/bin/env python3
# chunks_raw.json -> data.js (정적 앱이 읽는 색인 데이터)
import json, re, datetime

SRC = "chunks_raw.json"
OUT = "data.js"

SECTIONS = [
    ("I", "I", "학교생활기록부의 법적 근거", "법령·훈령 원문"),
    ("II-01", "II-1", "학교생활기록부 작성 시 유의사항", "기재 금지·교사 고유권한"),
    ("II-02", "II-2", "학교생활기록부 관련 문의 방법", "질의 절차"),
    ("01", "01", "목적", ""),
    ("02", "02", "적용범위", ""),
    ("03", "03", "용어의 정의", ""),
    ("04", "04", "처리요령", "입력 주체·전출입"),
    ("05", "05", "자료입력항목 및 출력서식", ""),
    ("06", "06", "인적·학적사항", "학적 용어·정원 외"),
    ("07", "07", "출결상황", "결석·지각·조퇴·결과"),
    ("08", "08", "수상경력", "교내상"),
    ("09", "09", "학교폭력 조치상황 관리", ""),
    ("10", "10", "창의적 체험활동상황", "자율·동아리·진로·봉사"),
    ("11", "11", "일상생활 활동상황", "특수교육대상자"),
    ("12", "12", "교과학습발달상황", "성적·세특"),
    ("13", "13", "자유학기활동상황", ""),
    ("14", "14", "독서활동상황", ""),
    ("15", "15", "행동특성 및 종합의견", "행특"),
    ("16", "16", "기타사항", ""),
    ("17", "17", "자료의 보존", ""),
    ("18", "18", "자료의 정정", "정정대장"),
    ("19", "19", "자료의 제공", "동의서·진로"),
    ("20", "20", "상업적 이용 제한", ""),
    ("21", "21", "평가관리센터의 설치·운영 등", ""),
    ("22", "22", "준용 등", ""),
    ("23", "23", "재검토기한", ""),
    ("24", "24", "부칙", "적용 시기"),
    ("IV-01", "참고1", "재외한국학교 현황", ""),
    ("IV-02", "참고2", "청소년단체 현황", ""),
    ("IV-03", "참고3", "대안학교 및 대안교육 특성화학교 현황", ""),
    ("IV-04", "참고4", "시도교육청·교육지원청 기관 현황", ""),
    ("IV-05", "참고5", "소년보호기관 관련 처리", ""),
    ("IV-06", "참고6", "위탁학생·병원학교·원격수업 수강학생 처리", ""),
    ("IV-07", "참고7", "영역별 입력 가능 최대 글자수", "글자수 표"),
]
S_ORDER = {s[0]: i for i, s in enumerate(SECTIONS)}

KIND_LABEL = {
    "law": "조문", "head": "항목", "box": "서식·항목", "note": "유의", "ex": "예시", "table": "표", "body": "해설",
}


def clean(t):
    t = t.replace("\u0007", "").replace("\u0008", "")
    t = re.sub(r"[ \t]{2,}", " ", t)
    return t.strip()


def main():
    chunks = json.load(open(SRC))
    out = []
    for c in chunks:
        if c["p"] >= 166:  # 발간 정보(제작진)·표지
            continue
        t = clean(c["t"])
        if len(t) < 12:
            continue
        h1 = clean(c.get("h1") or "")
        h2 = clean(c.get("h2") or "")
        title = h2 if len(h2) >= 3 and not h2.startswith("▣") else (h1 if len(h1) >= 3 else "")
        if h2.startswith("▣"):
            title = h2.strip("▣ ").strip()
        out.append({
            "p": c["p"], "s": c["s"], "h1": h1, "h2": h2, "ti": title[:60],
            "k": c["kind"], "t": t,
        })
    for i, c in enumerate(out):
        c["i"] = i

    counts = {}
    for c in out:
        counts[c["s"]] = counts.get(c["s"], 0) + 1
    secs = []
    for sid, no, title, sub in SECTIONS:
        if counts.get(sid, 0) == 0:
            continue
        pages = [c["p"] for c in out if c["s"] == sid]
        secs.append({"id": sid, "no": no, "title": title, "sub": sub,
                     "start": min(pages), "n": counts[sid]})
    secs.sort(key=lambda s: S_ORDER[s["id"]])

    data = {
        "meta": {
            "title": "2026학년도 중학교 학교생활기록부 기재요령",
            "school": "월곡중학교",
            "source": "교육부·한국교육학술정보원, 2026 학교생활기록부 기재요령(중)",
            "pdfPages": 173,
            "contentPages": 167,
            "chunks": len(out),
            "built": "2026-12-08",
        },
        "sections": secs,
        "chunks": out,
    }
    with open(OUT, "w") as f:
        f.write("window.SAENGIBU_DATA=")
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")
    print("chunks", len(out), "chars", sum(len(c["t"]) for c in out), "sections", len(secs))


if __name__ == "__main__":
    main()
