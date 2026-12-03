/*
 * 블로그 글(iframe) 안에서 열렸을 때, 페이지 높이를 부모 창에 알려 준다.
 * 부모(티스토리 글)의 수신 스크립트가 iframe 높이를 맞춘다. 수신 스크립트가 없으면 아무 일도 없다.
 * 메시지 형식: { type: 'lotto-tool-height', id: <페이지 이름>, h: <높이 px> }
 */
(function () {
  'use strict';
  if (window.self === window.top) return;
  const id = location.pathname.split('/').pop().replace(/\.html$/, '') || 'index';
  let last = 0;
  function post() {
    // documentElement.scrollHeight 는 iframe 높이보다 작아지지 않으므로 body 실제 높이를 쓴다
    const h = Math.ceil(document.body.getBoundingClientRect().height);
    if (h === last) return;
    last = h;
    window.parent.postMessage({ type: 'lotto-tool-height', id, h }, '*');
  }
  if ('ResizeObserver' in window) new ResizeObserver(post).observe(document.body);
  window.addEventListener('load', post);
  document.addEventListener('click', () => setTimeout(post, 50));
  post();
})();
