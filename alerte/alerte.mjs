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
  ['gfs_graphcast025', 'GraphCast'], ['ncep_nam_conus', 'NAM'], ['kma_seamless', 'KMA'],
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
  const s = m.snow[i]; if (m.raw) return s; if (s != null) return s * cfg.ratio_neige_eau / 7;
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

// Prudent : on préfère sortir pour rien que manquer 3 cm. Équilibré : la majorité doit être d'accord.
function regles(p,P,M,thr,pi,mode){
  let snow,ice;
  if(mode==='equilibre'){snow=(p>=0.6&&M>=thr)?'go':(p>=0.3||M>=thr*0.6)?'watch':'sleep';ice=pi>=0.5?'go':pi>=0.25?'watch':'sleep'}
  else{snow=(p>=0.35||(P!=null&&P>=0.3))?'go':(p>=0.15||(P!=null&&P>=0.1)||M>=thr*0.5)?'watch':'sleep';ice=pi>=0.35?'go':pi>=0.15?'watch':'sleep'}
  return [snow,ice];
}
export function analyse(data, ws, we, thr) {
  const hours = []; for (let t = ws; t < we; t += H) hours.push(t);
  const ok = [], mem = [];
  for (const m of data) {
    const ix = new Map(m.time.map((t, i) => [ms(t), i]));
    const v = hours.map(t => ix.has(t) ? snowAt(m, ix.get(t)) : null);
    if (v.filter(x => x != null).length < hours.length * 0.9) continue;
    let c = 0, cross = null, start = null;
    v.forEach((x, j) => { x = x || 0; c += x; if (x >= 0.1 && start == null) start = hours[j]; if (cross == null && c >= thr) cross = hours[j] + H; });
    ok.push({ label: m.label, total: c, cross, start, ice: iceFor(m, ix, hours) });
    if (m.members) for (const a of m.members) mem.push(hours.reduce((z, t) => z + (ix.has(t) ? (a[ix.get(t)] || 0) : 0), 0) * cfg.ratio_neige_eau / 7);
  }
  const n = ok.length; if (!n) return null;
  const tot = ok.map(m => m.total), M = med(tot), k = tot.filter(x => x >= thr).length, p = k / n;
  const iv = ok.filter(m => m.ice), ki = iv.filter(m => m.ice.t != null), pi = iv.length ? ki.length / iv.length : 0;
  const P = mem.length ? mem.filter(x => x >= thr).length / mem.length : null;
  const [snowCls, iceCls] = regles(p, P, M, thr, pi, cfg.prudence);
  const rank = { sleep: 0, watch: 1, go: 2 };
  const cr = ok.map(m => m.cross).filter(x => x != null);
  const types = {}; ki.forEach(m => types[m.ice.type] = (types[m.ice.type] || 0) + 1);
  return {
    n, k, M, P, nm: mem.length, lo: Math.min(...tot), hi: Math.max(...tot), p, snowCls, iceCls, ki: ki.length, ni: iv.length, pi,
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
  if (r.P != null) s += `, ${Math.round(r.P * 100)} % de chances (${r.nm} scénarios)`;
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

// Sources supplémentaires : MET Norway (yr.no) et la prévision officielle d'Environnement Canada.
const locStr=(utcMs,off)=>new Date(utcMs+off*1000).toISOString().slice(0,16);
export async function getMet(loc,off,headers){
  const r=await fetch('https://api.met.no/weatherapi/locationforecast/2.0/complete?lat='+(+loc.lat).toFixed(4)+'&lon='+(+loc.lon).toFixed(4),headers?{headers}:undefined);
  if(!r.ok)throw new Error(r.status);
  const ts=((await r.json()).properties||{}).timeseries||[];
  const time=[],snow=[],pr=[],t=[],rain=[],sh=[],wc=[];
  for(const e of ts){const n1=e.data&&e.data.next_1_hours;if(!n1)continue;
    const p=(n1.details||{}).precipitation_amount,sym=((n1.summary||{}).symbol_code)||'',tc=((e.data.instant||{}).details||{}).air_temperature;
    const fs=/snow/.test(sym)?1:/sleet/.test(sym)?0.5:(p>0&&tc!=null&&tc<=0.5&&!/rain/.test(sym))?1:0;
    time.push(locStr(Date.parse(e.time),off));pr.push(p==null?null:p);t.push(tc==null?null:tc);
    snow.push(p==null?null:p*fs*0.7);rain.push(p==null?null:p*(1-fs));sh.push(0);wc.push(null)}
  return {id:'metno',label:'MET Norway (yr.no)',org:'Institut météo de Norvège',time,snow,pr,t,rain,sh,wc,off};
}
async function getEC(loc,off){
  const d=0.35,b=[loc.lon-d,loc.lat-d,+loc.lon+d,+loc.lat+d].join(',');
  const r=await fetch('https://api.weather.gc.ca/collections/citypageweather-realtime/items?f=json&limit=20&bbox='+b);
  if(!r.ok)throw new Error(r.status);
  const fs=(await r.json()).features||[];if(!fs.length)throw new Error('aucune ville proche');
  const dist=f=>{const c=(f.geometry||{}).coordinates||[0,0];return (c[0]-loc.lon)**2+(c[1]-loc.lat)**2};
  const f=fs.sort((a,b)=>dist(a)-dist(b))[0],P=f.properties||{};
  const tx=v=>v==null?'':typeof v==='object'?(v.en!=null?v.en:v.fr!=null?v.fr:(v.value!=null?tx(v.value):'')):String(v);
  const fg=P.forecastGroup||{},fc=fg.forecasts||fg.forecast||[];if(!fc.length)throw new Error('pas de prévision');
  const nowL=Date.now()+off*1000,d0=new Date(nowL),day=Date.UTC(d0.getUTCFullYear(),d0.getUTCMonth(),d0.getUTCDate());
  const name=p=>(tx((p.period||{}).textForecastName)+' '+tx(p.period)).toLowerCase();
  let start=/night|nuit/.test(name(fc[0]))?day+18*H:day+6*H;
  const hrs=new Map(),temps=new Map();
  for(const h of ((P.hourlyForecastGroup||{}).hourlyForecasts||[])){const ts=Date.parse(h.timestamp||tx(h.dateTimeUTC));const tv=parseFloat(tx(h.temperature));if(!isNaN(ts)&&!isNaN(tv))temps.set(Math.floor((ts+off*1000)/H)*H,tv)}
  for(const p of fc){
    const txt=tx(p.textSummary)+' '+JSON.stringify(p.precipitation||{});
    let cmv=0;const m=txt.match(/amount[^.]*?(\d+)(?:\s*(?:to|à)\s*(\d+))?\s*cm/i)||txt.match(/(\d+)(?:\s*(?:to|à)\s*(\d+))?\s*cm/i);
    if(m)cmv=m[2]?(+m[1]+ +m[2])/2:+m[1];else if(/flurries|snow/i.test(txt))cmv=/flurries/i.test(txt)?0.5:1;
    const frz=/freezing (rain|drizzle)|ice pellets|pluie verglaçante|bruine verglaçante|grésil/i.test(txt);
    for(let k=0;k<12;k++)hrs.set(start+k*H,{s:cmv/12,frz});
    start+=12*H;
  }
  const keys=[...hrs.keys()].sort((a,b)=>a-b);
  return {id:'eccc',label:'Environnement Canada (prévision officielle, '+tx(P.name)+')',org:'Prévision rédigée par les météorologues',raw:true,
    time:keys.map(k=>new Date(k).toISOString().slice(0,16)),snow:keys.map(k=>hrs.get(k).s),pr:keys.map(()=>null),t:keys.map(k=>temps.has(k)?temps.get(k):null),
    rain:keys.map(()=>null),sh:keys.map(()=>0),wc:keys.map(k=>hrs.get(k).frz?66:null),off};
}
const ENS=[['gem_global','Ensemble Canada (GEPS)','Environnement Canada, ~21 scénarios'],['gfs025','Ensemble É.-U. (GEFS)','NOAA, ~31 scénarios'],['ecmwf_ifs025','Ensemble Europe (ECMWF ENS)','Centre européen, ~51 scénarios'],['icon_seamless','Ensemble Allemagne (ICON EPS)','DWD, ~40 scénarios']];
async function getEns(e,loc){
  const r=await fetch('https://ensemble-api.open-meteo.com/v1/ensemble?latitude='+loc.lat+'&longitude='+loc.lon+'&hourly=snowfall,precipitation,rain,temperature_2m&models='+e[0]+'&timezone=auto&forecast_days=3&past_days=1');
  if(!r.ok)throw new Error(r.status);
  const j=await r.json(),h=j.hourly||{},time=h.time||[];
  const mean=v=>{const ks=Object.keys(h).filter(k=>k===v||k.startsWith(v+'_'));return time.map((_,i)=>{const xs=ks.map(k=>h[k][i]).filter(x=>x!=null);return xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null})};
  const n=Object.keys(h).filter(k=>k.startsWith('snowfall')).length;
  const members=Object.keys(h).filter(k=>k.startsWith('snowfall')).map(k=>h[k]);
  return {id:'ens_'+e[0],label:e[1],org:e[2].replace(/~\d+/,String(n||'~')),time,snow:mean('snowfall'),pr:mean('precipitation'),t:mean('temperature_2m'),rain:mean('rain'),sh:time.map(()=>0),wc:time.map(()=>null),members,off:j.utc_offset_seconds||0};
}

const UA = { 'User-Agent': 'meteo-neige/1.0 github.com/GaillardsIA/meteo-neige' };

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
    const off = data.length ? data[0].off : -5 * 3600;
    const ex = [() => getMet(s, off, UA), () => getEC(s, off), ...ENS.map(e => () => getEns(e, s))];
    for (const r of await Promise.allSettled(ex.map(f => f()))) if (r.status === 'fulfilled' && r.value.time.length) data.push(r.value); else console.log('source en plus échouée :', r.reason && r.reason.message);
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
