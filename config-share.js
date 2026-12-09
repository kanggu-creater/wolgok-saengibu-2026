/* 공유용 페이지 설정 (share.html 전용)
   - 이 페이지는 강구 님 Apps Script(…/exec)를 절대 호출하지 않습니다. apiUrl 은 비워 둡니다.
   - AI 상담·AI 정밀 점검은 방문한 선생님 본인의 Gemini API 키로
     브라우저에서 Google API(generativelanguage.googleapis.com)를 직접 호출합니다. */
window.SAENGIBU_CONFIG = {
  apiUrl: "",              // 공유용: 비워 둠 (Apps Script 사용 안 함)
  directGemini: true,      // direct-gemini.js 어댑터 사용
  shareMode: true,         // 브랜딩·안내 문구를 공유용으로
  directModels: [          // Code.gs 와 같은 폴백 순서 (마지막 한 개는 alias 안전망)
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-2.5-flash-lite",
    "gemini-flash-lite-latest"
  ],
  timeoutMs: 45000,        // AI 답변 대기 시간
  inspectTimeoutMs: 70000, // AI 정밀 점검 한 구간 대기 시간
  maxContexts: 6           // 한 번에 근거로 보낼 원문 수
};
