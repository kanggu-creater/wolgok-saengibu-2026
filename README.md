# 2026 생기부 기재요령 검색 도우미 (월곡중학교)

2026학년도 중학교 학교생활기록부 기재요령(교육부·한국교육학술정보원, 2026.2.) 167쪽 전체를
조항 단위로 색인한 정적 검색 웹앱입니다. 서버도 API 키도 없이 브라우저에서만 동작합니다.

- 주소: https://kanggu-creater.github.io/wolgok-saengibu-2026/
- 원문: 「2026 학교생활기록부 기재요령(중)」 173쪽(PDF) / 본문 167쪽
- 색인: scripts/build_data.py 로 PDF → data.js 생성 (조항 303개)

## 구성
- `index.html`, `styles.css`, `app.js` : 앱 본체
- `data.js` : PDF에서 추출한 조항 색인(쪽수·항목·본문)
