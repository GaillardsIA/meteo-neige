// Alerte neige et glace : même calcul que index.html, envoyé sur le cellulaire via ntfy.
// Usage : node alerte/alerte.mjs auto|test   (auto : vérifie l'heure locale, voir cfg.heures)
// Variable d'environnement NTFY_TOPIC : le nom secret du canal ntfy.
import { readFileSync } from 'node:fs';

const cfg = JSON.parse(readFileSync(new URL('./config.json', import.meta.url), 'utf8'));
const MODE = process.argv[2] || 'test';
const TOPIC = process.env.NTFY_TOPIC;
const NTFY = process.env.NTFY_SERVER || 'https://ntfy.sh';
const DRY = process.env.DRY_RUN === '1';

const MODELS = [
  ['gem_hrdps_continental', 'GEM HRDPS'], ['gem_regional', 'GEM RDPS'], ['gem_global', 'GEM GDPS'],
  ['ncep_hrrr_conus', 'HRRR'], ['ncep_nbm_conus', 'NBM'], ['gfs_seamless', 'GFS'],
  ['ecmwf_ifs025', 'ECMWF IFS'], ['ecmwf_aifs025_single', 'ECMWF AIFS'], ['icon_seamless', 'ICON'],
  ['meteofrance_seamless', 'ARPEGE'], ['ukmo_seamless', 'UKMO'], ['jma_seamless', 'JMA'],
  ['cma_grapes_global', 'GRAPES'], ['bom_access_global', 'ACCESS-G'],
];
const H = 3600e3, DAYS = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
const FRZ = [56, 57, 66, 67];
const ms = t => Date.parse(t + 'Z');
const fmt = m => { const d = new Date(m); return DAYS[d.getUTCDay()] + ' ' + d.getUTCHours() + ' h'; };
const hh = m => new Date(m).getUTCHours() + ' h';
const cm = v => (v < 10 ? v.toFixed(1) : String(Math.round(v))).replace('.', ',') + ' cm';
const med = a => { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };

function localHour() {
  return +new Intl.DateTimeFormat('en-CA', { timeZone: cfg.fuseau, hour: 'numeric', hourCycle: 'h23' }).format(new Date());
}

export async function getModel(m, loc, fetchFn = fetch) {
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}&hourly=snowfall,precipitation,rain,showers,temperature_2m,weather_code&models=${m[0]}&timezone=auto&forecast_days=3&past_days=1`;
  for (let a = 0; a < 3; a++) {
    try {
      const r = await fetchFn(u);
      if (!r.ok) { if (r.status === 400) throw new Error('400'); continue; }
      const j = await r.json(), h = j.hourly || {};
      const k = n => h[Object.keys(h).find(x => x === n || x.startsWith(n + '_'))] || [];
      return { id: m[0], label: m[1], time: h.time || [], snow: k('snowfall'), pr: k('precipitation'), t: k('temperature_2m'), rain: k('rain'), sh: k('showers'), wc: k('weather_code'), off: j.utc_offset_seconds || 0 };
    } catch (e) { if (e.message === '400') throw e; await new Promise(r => setTimeout(r, 2000)); }
  }
  throw new Error('pas de réponse');
}

function snowAt(m, i) {
  const s = m.snow[i]; if (s != null) return s * cfg.ratio_neige_eau / 7;
  const p = m.pr[i], t = m.t[i]; if (p != null && t != null) return t <= 0.5 ? p * cfg.ratio_neige_eau / 10 : 0;
  return null;
}
function liq(m, i) {
  const r = m.rain[i]; if (r != null) return r + (m.sh[i] || 0);
  const p = m.pr[i], t = m.t[i]; return p != null && t != null ? (t > 0.5 ? p : 0) : null;
}
function iceFor(m, ix, hours) {
  const T = t => { const i = ix.get(t); return i == null ? null : m.t[i]; };
  if (hours.filter(t => T(t) != null).length < hours.length * 0.9) return null;
  let first = null, type = null;
  for (const t of hours) {
    const i = ix.get(t), tc = T(t); if (tc == null) continue;
    const lq = liq(m, i) || 0, w = m.wc[i];
    if (FRZ.includes(w) || (lq >= 0.1 && tc <= 0)) { first = t; type = 'verglas'; break; }
    if (tc <= -1) {
      let rain = false, melt = false;
      for (let b = 1; b <= 12; b++) { const k = ix.get(t - b * H); if (k == null) continue; const tb = m.t[k]; if (tb == null) continue; if ((liq(m, k) || 0) >= 0.2 && tb > 0) rain = true; if (tb >= 1) melt = true; }
      if (rain || melt) { first = t; type = rain ? 'pluie puis gel' : 'fonte puis gel'; break; }
    }
  }
  return { t: first, type };
}

export function analyse(data, ws, we, thr) {
  const hours = []; for (let t = ws; t < we; t += H) hours.push(t);
  const ok = [];
  for (const m of data) {
    const ix = new Map(m.time.map((t, i) => [ms(t), i]));
    const v = hours.map(t => ix.has(t) ? snowAt(m, ix.get(t)) : null);
    if (v.filter(x => x != null).length < hours.length * 0.9) continue;
    let c = 0, cross = null, start = null;
    v.forEach((x, j) => { x = x || 0; c += x; if (x >= 0.1 && start == null) start = hours[j]; if (cross == null && c >= thr) cross = hours[j] + H; });
    ok.push({ label: m.label, total: c, cross, start, ice: iceFor(m, ix, hours) });
  }
  const n = ok.length; if (!n) return null;
  const tot = ok.map(m => m.total), M = med(tot), k = tot.filter(x => x >= thr).length, p = k / n;
  const snowCls = (p >= 0.6 && M >= thr) ? 'go' : (p >= 0.3 || M >= thr * 0.6) ? 'watch' : 'sleep';
  const iv = ok.filter(m => m.ice), ki = iv.filter(m => m.ice.t != null), pi = iv.length ? ki.length / iv.length : 0;
  const iceCls = pi >= 0.5 ? 'go' : pi >= 0.25 ? 'watch' : 'sleep';
  const rank = { sleep: 0, watch: 1, go: 2 };
  const cr = ok.map(m => m.cross).filter(x => x != null);
  const types = {}; ki.forEach(m => types[m.ice.type] = (types[m.ice.type] || 0) + 1);
  return {
    n, k, M, lo: Math.min(...tot), hi: Math.max(...tot), p, snowCls, iceCls, ki: ki.length, ni: iv.length, pi,
    cls: rank[iceCls] > rank[snowCls] ? iceCls : snowCls,
    cross: cr.length ? Math.round(med(cr) / H) * H : null,
    iceT: ki.length ? Math.round(med(ki.map(m => m.ice.t)) / H) * H : null,
    iceType: Object.keys(types).sort((a, b) => types[b] - types[a])[0] || null,
  };
}

function windowFor(mode, off) {
  const now = Date.now() + off * 1000, cur = Math.floor(now / H) * H, d = new Date(cur);
  const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()), end = cfg.fin_de_nuit_h;
  if (mode === 'resume') return [Math.max(cur, day + 17 * H), day + (24 + end) * H];
  return [cur, cur + cfg.horizon_h * H];
}

const WORD = { go: 'Réveillez l’équipe', watch: 'À surveiller', sleep: 'Dormez tranquilles' };
const RANK = { sleep: 0, watch: 1, go: 2 };
function texte(nom, r) {
  if (!r) return `${nom} : pas de données.`;
  const act = []; if (r.snowCls !== 'sleep') act.push(r.snowCls === 'go' ? 'déneiger' : 'neige possible'); if (r.iceCls !== 'sleep') act.push(r.iceCls === 'go' ? 'saler' : 'glace possible');
  let s = `${nom} : ${WORD[r.cls].toUpperCase()}${act.length ? ' (' + act.join(' et ') + ')' : ''}\n`;
  s += `Neige ${cm(r.M)} (sources entre ${cm(r.lo).replace(' cm', '')} et ${cm(r.hi)}), ${r.k}/${r.n} sources ≥ ${cfg.seuil_cm} cm`;
  if (r.cross) s += `, seuil vers ${fmt(r.cross)}`;
  s += '.\n';
  s += r.ki ? `Glace : ${r.ki}/${r.ni} sources, surtout ${r.iceType}, vers ${fmt(r.iceT)}.` : `Glace : aucun risque prévu (${r.ni} sources).`;
  return s;
}
// Étiquettes ntfy : s<secteur>-<neige|glace>-<niveau>, et "resume" pour le résumé de 17 h.
const tagsFor = res => res.flatMap((x, i) => x.r ? [`s${i}-neige-${x.r.snowCls}`, `s${i}-glace-${x.r.iceCls}`] : []);

async function historique(heures) {
  try {
    const r = await fetch(`${NTFY}/${TOPIC}/json?poll=1&since=${heures}h`);
    return (await r.text()).split('\n').filter(Boolean).flatMap(l => { try { return JSON.parse(l).tags || []; } catch { return []; } });
  } catch { return []; }
}

async function envoyer(title, message, priority, tags) {
  if (DRY || !TOPIC) { console.log(`--- ${title} (priorité ${priority}, ${tags.join(',')})\n${message}`); if (!TOPIC && !DRY) console.log('NTFY_TOPIC manquant : rien envoyé.'); return; }
  const r = await fetch(NTFY, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topic: TOPIC, title, message, priority, tags, click: 'https://gaillardsia.github.io/meteo-neige/' }) });
  console.log('ntfy', r.status);
  if (!r.ok) process.exit(1);
}

async function main() {
  const h = localHour();
  let mode = MODE;
  if (MODE === 'auto') {
    if (!cfg.heures.includes(h)) { console.log(`Heure locale ${h} h : pas une heure de vérification.`); return; }
    mode = h === cfg.heure_resume ? 'resume' : 'veille';
  }
  if (mode === 'resume' && !DRY && TOPIC && (await historique(2)).includes('resume')) { console.log('Résumé déjà envoyé.'); return; }

  const res = [];
  for (const s of cfg.secteurs) {
    const settled = await Promise.allSettled(MODELS.map(m => getModel(m, s)));
    const data = settled.filter(x => x.status === 'fulfilled' && x.value.time.length).map(x => x.value);
    const off = data.length ? data[0].off : 0;
    const [ws, we] = windowFor(mode === 'veille' ? 'veille' : 'resume', off);
    res.push({ s, r: data.length ? analyse(data, ws, we, cfg.seuil_cm) : null });
    console.log(s.nom, data.length, 'sources');
  }
  const pire = res.reduce((a, x) => x.r && RANK[x.r.cls] > RANK[a] ? x.r.cls : a, 'sleep');
  const tags = tagsFor(res);
  const msg = res.map(x => texte(x.s.nom, x.r)).join('\n\n');
  const icon = { go: 'rotating_light', watch: 'warning', sleep: 'zzz' };

  if (mode === 'veille') {
    // Sonne seulement si la neige ou la glace d'un secteur monte d'un niveau par rapport à ce qui a été annoncé (depuis le dernier résumé).
    const vu = await historique(cfg.memoire_h);
    const deja = (i, k) => Math.max(0, ...['watch', 'go'].filter(c => vu.includes(`s${i}-${k}-${c}`)).map(c => RANK[c]));
    const pires = res.flatMap((x, i) => x.r ? ['neige', 'glace'].filter(k => RANK[k === 'neige' ? x.r.snowCls : x.r.iceCls] > deja(i, k)).map(k => k === 'neige' ? x.r.snowCls : x.r.iceCls) : []);
    if (!pires.length) { console.log('Pas pire que ce qui a été annoncé : pas de notification.'); return; }
    const niv = pires.includes('go') ? 'go' : 'watch';
    await envoyer(`Mise à jour ${h} h : ça empire, ${WORD[niv].toLowerCase()}`, msg, niv === 'go' ? 5 : 4, [icon[niv], ...tags]);
    return;
  }
  const title = (mode === 'test' ? 'TEST · ' : '') + 'Météo de la nuit : ' + WORD[pire].toLowerCase();
  await envoyer(title, msg, { go: 5, watch: 4, sleep: 2 }[pire], [icon[pire], ...(mode === 'test' ? [] : ['resume', ...tags])]);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) main().catch(e => { console.error(e); process.exit(1); });
