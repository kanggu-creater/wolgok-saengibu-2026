/* 생기부 AI 도우미 설정
   apiUrl 에 Apps Script 웹앱 주소(…/exec)를 넣으면 AI 답변이 켜집니다.
   비워 두면 검색된 근거 카드만 보여 주는 '검색 모드'로 동작합니다. */
window.SAENGIBU_CONFIG = {
  apiUrl: "",              // 예: "https://script.google.com/macros/s/AKfy…/exec"
  timeoutMs: 25000,        // AI 응답 대기 시간
  maxContexts: 6           // 한 번에 근거로 보낼 원문 수
};
