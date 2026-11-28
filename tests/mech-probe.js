/* 定位机制探针：在目标页面里 eval 后调用 window.__PGW_MECH__() */
window.__PGW_MECH__ = function () {
  const out = [];
  const add = (k, v) => out.push(k + ': ' + v);

  const html = document.documentElement;
  const body = document.body;
  const hr = html.getBoundingClientRect();
  add('html.rect', `[${Math.round(hr.left)},${Math.round(hr.top)} ${Math.round(hr.width)}x${Math.round(hr.height)}]`);
  add('html.transform', getComputedStyle(html).transform);
  add('body.position', getComputedStyle(body).position);
  add('body.overflow', getComputedStyle(body).overflow);
  add('body.computedHeight', getComputedStyle(body).height);
  add('viewport', `${innerWidth}x${innerHeight}`);

  function probe(label, css) {
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;width:104px;height:41px;background:red;' + css;
    body.appendChild(el);
    const r = el.getBoundingClientRect();
    const ok = r.top >= 0 && r.bottom <= innerHeight + 1 && r.left >= 0 && r.right <= innerWidth + 1;
    add(label, `${css} -> [${Math.round(r.left)},${Math.round(r.top)}]..[${Math.round(r.right)},${Math.round(r.bottom)}] 在视口内=${ok}`);
    el.remove();
  }

  // 现状
  probe('A 现状 bottom:76px', 'right:12px;bottom:76px;');
  probe('B bottom:0', 'right:12px;bottom:0;');
  // 候选修法
  probe('C top:calc(100dvh-117px)', 'right:12px;top:calc(100dvh - 117px);');
  probe('D top+dvh+translateY', 'right:12px;top:calc(100dvh - 76px);transform:translateY(-100%);');
  probe('E top:calc(100vh-117px)', 'right:12px;top:calc(100vh - 117px);');
  probe('F JS算top', `right:12px;top:${innerHeight - 76 - 41}px;`);
  // 面板用的方式（top/left 都是 px）
  probe('G 面板式 left/top px', 'left:20px;top:200px;');

  return out;
};
