// Shared by the machine (/<slug>) and the wheel (/<slug>/wheel): loads this page's team,
// puts its name in the tab title, preloads its logo, and shows a friendly card when the
// address doesn't belong to any team. Pages read the result from window.GV_TEAM (a promise
// of { slug, name, logoUrl, locked, logo: HTMLImageElement|null } or null).
'use strict';
window.GV_TEAM = (async () => {
  if (!/^https?:$/.test(location.protocol) || new URLSearchParams(location.search).get('api')) return null;
  const m = location.pathname.match(/^\/([a-z0-9-]{3,32})(?:\/|$)/i);
  if (!m) return null;
  const slug = m[1].toLowerCase();
  let team;
  try {
    const r = await fetch('/' + slug + '/api/team', { cache: 'no-store' });
    if (r.status === 404) { gvMissing(slug); return null; }
    if (!r.ok) return null;
    team = await r.json();
  } catch (e) { return null; }
  document.title = team.name + ' · ' + document.title;
  team.logo = null;
  if (team.logoUrl) {
    team.logo = await new Promise(ok => {
      const img = new Image(); img.referrerPolicy = 'no-referrer';
      img.onload = () => ok(img); img.onerror = () => ok(null); img.src = team.logoUrl;
      setTimeout(() => ok(null), 6000);
    });
  }
  return team;
})();

function gvMissing(slug) {
  const show = () => {
    const o = document.createElement('div');
    o.setAttribute('role', 'alertdialog'); o.setAttribute('aria-labelledby', 'gv-missing-t');
    o.style.cssText = 'position:fixed;inset:0;z-index:50;display:grid;place-items:center;padding:16px;background:rgba(16,4,38,.82);font-family:GVUI,system-ui,sans-serif';
    o.innerHTML =
      '<div style="width:min(460px,100%);background:#FFF6E5;color:#1d0b36;border:6px solid #1d0b36;border-radius:30px;box-shadow:0 14px 0 #1d0b36;padding:26px 26px 28px;text-align:center">' +
      '<span style="display:inline-block;background:#FF3B6E;color:#fff;border:4px solid #1d0b36;border-radius:9px;padding:4px 14px 3px;font:800 13px/1.2 GVUI,sans-serif;letter-spacing:.2em;box-shadow:0 4px 0 #1d0b36">WRONG STUDIO</span>' +
      '<h1 id="gv-missing-t" style="margin:16px 0 8px;font:900 34px/1.05 GVDisplay,\'Arial Black\',sans-serif;color:#FFC531;-webkit-text-stroke:.16em #1d0b36;paint-order:stroke fill;text-shadow:0 .08em 0 #1d0b36">No team here</h1>' +
      '<p style="margin:0 0 22px;font:700 16px/1.45 GVUI,sans-serif;color:#6b5a8a">Nobody has set up a Good Vibes Machine at <b style="color:#1d0b36"></b> yet. Check the link, or make it yours.</p>' +
      '<a href="/#create" style="display:inline-block;text-decoration:none;font:900 21px/1 GVDisplay,\'Arial Black\',sans-serif;color:#fff;-webkit-text-stroke:6px #1d0b36;paint-order:stroke fill;background:linear-gradient(#FFC531 0 56%,#E08A00 56%);border:5px solid #1d0b36;border-radius:999px;padding:15px 30px 13px;box-shadow:0 8px 0 #1d0b36,inset 0 5px 0 rgba(255,255,255,.5)">CREATE A TEAM</a>' +
      '</div>';
    o.querySelector('b').textContent = location.host + '/' + slug;
    document.body.appendChild(o);
    o.querySelector('a').focus();
  };
  if (document.body) show(); else addEventListener('DOMContentLoaded', show);
}
