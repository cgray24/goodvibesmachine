/* HEIC / HEIF photos (iPhone, Mac) -> JPEG, in the browser, before upload.
 * Most browsers other than Safari can't show HEIC, so the site only ever stores JPG/PNG/WebP.
 * Safari can open HEIC itself, so callers try a normal <img> first and only call toJpeg() when that fails.
 * The converter (vendor/heic-to.js: heic-to 1.6.7 with libheif, LGPL-3.0, unmodified) is about 3 MB,
 * so it is loaded only the first time someone actually picks a HEIC file.
 *   gvHeic.isHeic(file)  -> Promise<boolean>   (by type, name, or the file's own header)
 *   gvHeic.toJpeg(file, { max, quality }) -> Promise<File>   (longest side at most `max` px)
 */
(function () {
  'use strict';
  let loading = null;
  function load() {
    if (window.HeicTo) return Promise.resolve(window.HeicTo);
    loading ||= new Promise((ok, no) => {
      const s = document.createElement('script');
      s.src = (/^https?:$/.test(location.protocol) ? '/' : '') + 'vendor/heic-to.js';
      s.onload = () => window.HeicTo ? ok(window.HeicTo) : no(new Error('no converter'));
      s.onerror = () => no(new Error('no converter'));
      document.head.append(s);
    }).catch(e => { loading = null; throw e; });
    return loading;
  }
  async function isHeic(file) {
    if (!file) return false;
    if (/^image\/hei[cf](-sequence)?$/i.test(file.type || '') || /\.hei[cf]$/i.test(file.name || '')) return true;
    try {      // the 'ftyp' box: bytes 4-7 'ftyp', then a brand like heic, heix, mif1, msf1, hevc
      const b = new Uint8Array(await file.slice(0, 12).arrayBuffer());
      const s = String.fromCharCode(...b);
      return s.slice(4, 8) === 'ftyp' && /^(heic|heix|heim|heis|hevc|hevx|mif1|msf1)$/.test(s.slice(8, 12));
    } catch (e) { return false; }
  }
  async function toJpeg(file, { max = 2400, quality = 0.9 } = {}) {
    let H;
    try { H = await load(); } catch (e) { throw new Error('The HEIC photo converter didn’t load. Check your connection, or pick a JPG or PNG.'); }
    let bmp;
    try { bmp = await H({ blob: file, type: 'bitmap' }); }
    catch (e) { throw new Error('That HEIC photo couldn’t be opened. Try exporting it as a JPG first.'); }
    const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * s)); c.height = Math.max(1, Math.round(bmp.height * s));
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(bmp, 0, 0, c.width, c.height);
    if (bmp.close) bmp.close();
    const blob = await new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('That photo couldn’t be prepared. Try another one.')), 'image/jpeg', quality));
    return new File([blob], String(file.name || 'photo').replace(/\.[^.]*$/, '') + '.jpg', { type: 'image/jpeg' });
  }
  window.gvHeic = { isHeic, toJpeg };
})();
