// Drag and zoom a photo inside a 3:4 frame, then save it small.
export async function cropper(file, canvas, zoom) {
  const img = new Image();
  img.src = URL.createObjectURL(file);
  await img.decode();
  URL.revokeObjectURL(img.src);

  const ctx = canvas.getContext('2d'), { width: W, height: H } = canvas;
  const fit = Math.max(W / img.naturalWidth, H / img.naturalHeight);
  let cx = img.naturalWidth / 2, cy = img.naturalHeight / 2;   // photo point at the frame's center

  function paint() {
    const s = fit * zoom.value, hw = W / 2 / s, hh = H / 2 / s;
    cx = Math.min(Math.max(cx, hw), img.naturalWidth - hw);
    cy = Math.min(Math.max(cy, hh), img.naturalHeight - hh);
    ctx.fillStyle = '#060203'; ctx.fillRect(0, 0, W, H);
    ctx.drawImage(img, W / 2 - cx * s, H / 2 - cy * s, img.naturalWidth * s, img.naturalHeight * s);
  }

  let last;
  canvas.onpointerdown = (e) => { canvas.setPointerCapture(e.pointerId); last = e; };
  canvas.onpointermove = (e) => {
    if (!canvas.hasPointerCapture(e.pointerId)) return;
    const s = fit * zoom.value * (canvas.clientWidth / W);
    cx -= (e.clientX - last.clientX) / s; cy -= (e.clientY - last.clientY) / s; last = e;
    paint();
  };
  zoom.oninput = paint;
  paint();

  const small = (w, h, limit) => {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(canvas, 0, 0, w, h);
    let q = 0.85, out = c.toDataURL('image/jpeg', q);
    while (out.length > limit && q > 0.3) out = c.toDataURL('image/jpeg', q -= 0.1);
    return out;
  };
  return { result: () => ({ image: small(810, 1080, 690000), thumb: small(210, 280, 78000) }) };
}
