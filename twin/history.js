const colors = ['#0b65df', '#168176', '#9460bf', '#b56822', '#50718c', '#c13d73', '#283e70'];

export function createHistory(canvas, legend, joints) {
  const ctx = canvas.getContext('2d');
  const points = [];
  let interrupted = false;
  joints.forEach(({ id, name }, i) => {
    const key = document.createElement('span');
    const mark = document.createElement('i');
    mark.style.background = colors[i];
    key.title = name;
    key.append(mark, 'ID ' + id);
    legend.append(key);
  });

  function add(time, values) {
    points.push({ time, values, gap: interrupted });
    interrupted = false;
  }

  function draw(now) {
    while (points.length && points[0].time < now - 30) points.shift();
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const dpr = Math.min(devicePixelRatio, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const left = 32, right = w - 4, top = 7, bottom = h - 19;
    const x = age => right - age / 30 * (right - left);
    let limit = 2;
    for (const p of points) {
      for (const v of p.values) limit = Math.max(limit, Math.ceil(Math.abs(v)));
    }
    const y = value => top + (1 - value / limit) * (bottom - top) / 2;
    ctx.font = '500 11px Pretendard, sans-serif';
    ctx.fillStyle = '#525c6b';
    ctx.textAlign = 'right';
    for (const v of [limit, 0, -limit]) {
      ctx.fillText(v, left - 8, y(v) + 3);
      ctx.fillStyle = v === 0 ? '#d6dee8' : '#e9edf3';
      ctx.fillRect(left, y(v), right - left, 1);
      ctx.fillStyle = '#525c6b';
    }
    for (const age of [30, 20, 10, 0]) {
      ctx.textAlign = age === 30 ? 'left' : age ? 'center' : 'right';
      ctx.fillText(age ? age + '초 전' : '현재', x(age), h - 2);
    }
    ctx.lineWidth = 1.65;
    ctx.lineJoin = 'round';
    colors.forEach((color, i) => {
      ctx.beginPath();
      ctx.strokeStyle = ctx.fillStyle = color;
      for (const p of points) {
        const px = x(now - p.time), py = y(p.values[i]);
        if (p.gap) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
        if (p.gap || p === points[0] || p === points.at(-1)) ctx.fillRect(px - 1.5, py - 1.5, 3, 3);
      }
      ctx.stroke();
    });
  }
  return {
    add, draw,
    pause() { interrupted = true; },
    clear() { points.length = 0; interrupted = false; }
  };
}
