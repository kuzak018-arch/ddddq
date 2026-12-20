"""Standalone offline mobile HTML trainer for Mid / Monkey King (patch 7.42a).

Generates one self-contained, zero-dependency HTML file (`mid_trainer.html`) that opens directly on
any phone (iOS/Android Safari/Chrome) during travel or offline practice:
  - Tab 1 («Квиз 7.42a»): real 5v5 drafts for Monkey King, Zeus, and Void Spirit mid, quizzing
    0–10 min laning plan, Linken's vs BKB vs tree-breaker threat detection, and defensive slot
    priority — all computed strictly from live 7.42a Valve hero data (`defense.py`).
  - Tab 2 («Шпаргалка MK»): interactive offline Defense Matrix & 1v1 Mid matchup calculator for
    any 1–5 enemies.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from . import config, defense
from .data import constants

FOCUS_HEROES = [
    (114, "Monkey King"),
    (22, "Zeus"),
    (126, "Void Spirit"),
]

# Curated realistic 7.42a drafts: (my_hero_key, opp_mid_key, [all 5 enemy keys], tag)
CURATED_DRAFTS: list[tuple[str, str, list[str], str]] = [
    ("monkey_king", "viper", ["viper", "legion_commander", "clinkz", "chen", "ringmaster"], "Тяжёлый лайн + BKB-пирс Дуэль"),
    ("monkey_king", "ember_spirit", ["ember_spirit", "shredder", "juggernaut", "hoodwink", "shadow_shaman"], "Мили-мид + ломка деревьев"),
    ("monkey_king", "void_spirit", ["void_spirit", "axe", "troll_warlord", "bane", "lion"], "Мили-мид + BKB-пирс контроль"),
    ("monkey_king", "queenofpain", ["queenofpain", "beastmaster", "phantom_assassin", "batrider", "dazzle"], "Харасс + 3 ломателя деревьев"),
    ("monkey_king", "sniper", ["sniper", "mars", "ursa", "windrunner", "oracle"], "Рендж-харасс + Mars/WR деревья"),
    ("monkey_king", "invoker", ["invoker", "legion_commander", "morphling", "jakiro", "witch_doctor"], "Линка против LC + BKB от магии"),
    ("monkey_king", "storm_spirit", ["storm_spirit", "pudge", "lifestealer", "enigma", "rubick"], "BKB-пирс Black Hole / Dismember"),
    ("monkey_king", "huskar", ["huskar", "primal_beast", "slark", "skywrath_mage", "crystal_maiden"], "Лайн-булли + много маг. прокаста"),
    ("monkey_king", "earthshaker", ["earthshaker", "magnataur", "sven", "ogre_magi", "disruptor"], "Мили-мид + BKB от Disruptor/ES"),
    ("monkey_king", "pangolier", ["pangolier", "doom_bringer", "faceless_void", "phoenix", "lich"], "Мили-мид + Doom (Линка!)"),
    ("monkey_king", "lina", ["lina", "centaur", "drow_ranger", "nyx_assassin", "warlock"], "Жёсткий маг. урон + ломка деревьев"),
    ("monkey_king", "kunkka", ["kunkka", "night_stalker", "medusa", "keeper_of_the_light", "grimstroke"], "Мили-мид + летающий вижн ночью"),
    ("zuus", "viper", ["viper", "skeleton_king", "troll_warlord", "shadow_shaman", "techies"], "Твой реплей: Зевс vs Вайпер"),
    ("zuus", "huskar", ["huskar", "legion_commander", "anti_mage", "disruptor", "pudge"], "Опасный размен + прыжок LC"),
    ("zuus", "void_spirit", ["void_spirit", "axe", "clinkz", "ringmaster", "chen"], "Сейв от прыжка и ранний темп"),
    ("zuus", "queenofpain", ["queenofpain", "beastmaster", "templar_assassin", "lion", "undying"], "Харасс-мид + BKB-пирс Roar"),
    ("void_spirit", "viper", ["viper", "legion_commander", "clinkz", "chen", "ringmaster"], "Рендж-булли + Линка в LC"),
    ("void_spirit", "sniper", ["sniper", "axe", "phantom_lancer", "shadow_shaman", "silencer"], "Контр-инициация + диспел сайленса"),
    ("void_spirit", "invoker", ["invoker", "doom_bringer", "troll_warlord", "bane", "crystal_maiden"], "Темп мид + Линка от Doom/Grip"),
    ("void_spirit", "queenofpain", ["queenofpain", "pudge", "luna", "lion", "hoodwink"], "Много контроля — ранний BKB/Eul"),
]


def _build_payload() -> dict[str, Any]:
    by_id = constants.hero_by_id()
    by_key = {str(v.get("key") or ""): hid for hid, v in by_id.items()}

    # Compact per-hero 7.42a defense profiles for offline interactive lookup
    heroes_out: list[dict[str, Any]] = []
    for hid, info in sorted(by_id.items(), key=lambda kv: str(kv[1].get("name") or "")):
        single = defense.analyze_enemies([hid], hero_id=defense.MONKEY_KING_ID)
        heroes_out.append({
            "id": hid,
            "key": str(info.get("key") or ""),
            "name": str(info.get("name") or f"#{hid}"),
            "melee": defense._is_melee(hid),
            "bully": str(info.get("key") or "") in defense.MID_BULLIES,
            "bkb_pierce": [x["ability_name"] for x in single["bkb_pierce"][:2]],
            "bkb_pierce_unit": [x["ability_name"] for x in single["bkb_pierce"] if x.get("unit_target")][:2],
            "linken": [x["ability_name"] for x in single["linken_breakers"][:3]],
            "tree": single["tree_breakers"][0]["reason"] if single["tree_breakers"] else None,
            "disables": int(single["non_pierce_disables"]),
        })

    # Pre-built quiz scenarios with verified answers from live defense.py
    scenarios: list[dict[str, Any]] = []
    for my_k, opp_k, en_ks, note in CURATED_DRAFTS:
        my_id = by_key.get(my_k)
        opp_id = by_key.get(opp_k)
        e_ids = [by_key[k] for k in en_ks if k in by_key]
        if not my_id or not opp_id or len(e_ids) < 4:
            continue
        mat = defense.analyze(hero_id=my_id, enemies=e_ids, pos=2, lane_opp=opp_id)
        mp = mat.get("mid_plan") or {}
        lv = mat["linken_verdict"]
        bp = mat["bkb_pierce"]
        tb = mat["tree_breakers"]

        # Q1: 0–10 min laning plan
        if mp.get("matchup") == "hard":
            q1_correct = 0
        elif mp.get("matchup") == "favored":
            q1_correct = 1
        else:
            q1_correct = 2
        q1_opts = [
            "Ранний Boots до 4:00 + Raindrops, не торговаться 1х1 — толкать пачку спеллами и уходить в лес/руны",
            "Давить 1х1 на пачке с 1-й минуты, наказывать за каждого крипа и забирать руны на :45",
            "Тянуть пачку крип-агро на ХГ, играть темпово от рун и пика 6-го уровня",
        ]

        # Q2: Defensive priority item
        rec = mat.get("recommended_save") or {"key": "black_king_bar", "name": "Black King Bar", "why": "Базовая защита в файте."}
        if rec["key"] == "sphere":
            q2_correct = 0
        elif mat["is_monkey_king"] and len(tb) >= 3 and mat["non_pierce_disables"] < 3:
            q2_correct = 2
        else:
            q2_correct = 1
        q2_opts = [
            "Linken's Sphere (врагам почти нечем её сбить, блокирует BKB-пирс инициацию)",
            "Black King Bar (много маг. прокаста / контролей — обязательно к мидгейму)",
            "BKB + игра с земли (у врагов 3+ ломателя деревьев — не сидеть на ветке в файте)",
        ]

        scenarios.append({
            "hero_id": my_id,
            "hero_name": str(by_id[my_id]["name"]),
            "opp_id": opp_id,
            "opp_name": str(by_id[opp_id]["name"]),
            "enemies": [{"id": e, "name": str(by_id[e]["name"])} for e in e_ids],
            "note": note,
            "mid_plan": mp,
            "bkb_pierce": [f"{x['hero_name']} ({x['ability_name']})" for x in bp[:4]],
            "linken_label": lv["label"],
            "linken_count": mat["linken_count"],
            "linken_detail": lv["detail"],
            "tree_breakers": [f"{x['hero_name']} — {x['reason']}" for x in tb[:4]],
            "q1": {"opts": q1_opts, "correct": q1_correct, "explain": f"{mp.get('skills', '')}. {mp.get('early_items', '')}. {mp.get('plan', '')}"},
            "q2": {"opts": q2_opts, "correct": q2_correct, "explain": f"{rec['name']}: {rec['why']}"},
        })

    return {
        "patch": "7.42a",
        "focus_heroes": [{"id": hid, "name": nm} for hid, nm in FOCUS_HEROES],
        "heroes": heroes_out,
        "scenarios": scenarios,
    }


def render_html() -> tuple[str, dict[str, Any]]:
    """Build self-contained mobile HTML trainer and return (html, metadata)."""
    data = _build_payload()
    blob = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")

    html = f"""<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
<meta name="theme-color" content="#0b0f17" />
<title>Dota Drafter · Тренажёр Мида & MK (7.42a)</title>
<style>
:root {{
  --bg:#0b0f17; --card:#131a27; --card2:#192334; --line:rgba(255,255,255,.1);
  --txt:#eef2f7; --mut:#94a3b8; --acc:#5ee6a0; --bad:#ff6b6b; --warn:#ffcf5a; --blue:#6aa8ff;
}}
*{{box-sizing:border-box;-webkit-tap-highlight-color:transparent}}
body{{margin:0;background:radial-gradient(120% 80% at 15% 0%,rgba(94,230,160,.11),transparent 55%),var(--bg);color:var(--txt);font:15px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:12px 12px 48px}}
.wrap{{max-width:560px;margin:0 auto;display:flex;flex-direction:column;gap:12px}}
header{{display:flex;align-items:center;justify-content:space-between;gap:8px}}
h1{{margin:0;font-size:18px;letter-spacing:-.01em}}
.badge{{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:99px;font-size:12px;font-weight:600;background:rgba(94,230,160,.14);color:var(--acc);border:1px solid rgba(94,230,160,.3)}}
.tabs{{display:grid;grid-template-columns:1fr 1fr;gap:6px;background:var(--card);padding:4px;border-radius:14px;border:1px solid var(--line)}}
.tab{{border:0;background:transparent;color:var(--mut);padding:9px;border-radius:10px;font-weight:600;font-size:14px;cursor:pointer}}
.tab.on{{background:var(--card2);color:var(--txt);box-shadow:inset 0 0 0 1px var(--line)}}
.card{{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:14px;display:flex;flex-direction:column;gap:10px}}
.kicker{{font-size:11px;text-transform:uppercase;letter-spacing:.07em;color:var(--mut);font-weight:700}}
.row{{display:flex;flex-wrap:wrap;gap:6px;align-items:center}}
.chip{{border:1px solid var(--line);background:var(--card2);color:var(--txt);padding:6px 11px;border-radius:99px;font-size:13px;font-weight:600;cursor:pointer}}
.chip.on{{background:rgba(94,230,160,.16);border-color:rgba(94,230,160,.5);color:var(--acc)}}
.chip.opp{{background:rgba(255,107,107,.16);border-color:rgba(255,107,107,.5);color:#ff9b9b}}
.pill{{display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:8px;font-size:12px;font-weight:600;background:rgba(255,255,255,.06);border:1px solid var(--line)}}
.pill.bad{{background:rgba(255,107,107,.14);border-color:rgba(255,107,107,.35);color:#ff9b9b}}
.pill.good{{background:rgba(94,230,160,.14);border-color:rgba(94,230,160,.35);color:var(--acc)}}
.pill.warn{{background:rgba(255,207,90,.14);border-color:rgba(255,207,90,.35);color:var(--warn)}}
.opt{{width:100%;text-align:left;padding:11px 12px;border-radius:12px;border:1px solid var(--line);background:var(--card2);color:var(--txt);font-size:13.5px;line-height:1.38;cursor:pointer}}
.opt.ok{{background:rgba(94,230,160,.16);border-color:var(--acc)}}
.opt.no{{background:rgba(255,107,107,.16);border-color:var(--bad)}}
.btn{{border:0;background:var(--acc);color:#06140d;font-weight:700;padding:11px 16px;border-radius:12px;font-size:14px;cursor:pointer;width:100%}}
.btn.sec{{background:var(--card2);color:var(--txt);border:1px solid var(--line)}}
.exp{{background:rgba(255,255,255,.035);border-left:3px solid var(--acc);padding:9px 11px;border-radius:8px;font-size:13px;color:#dbe4ef}}
.mut{{color:var(--mut);font-size:13px}}
input.search{{width:100%;padding:10px 12px;border-radius:12px;border:1px solid var(--line);background:var(--card2);color:var(--txt);font-size:14px}}
.hlist{{display:flex;flex-wrap:wrap;gap:6px;max-height:170px;overflow:auto}}
.statbar{{display:flex;justify-content:space-between;font-size:12.5px;color:var(--mut)}}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>Тренажёр Мида & MK</h1>
      <div class="mut">Dota Drafter · оффлайн 7.42a</div>
    </div>
    <span class="badge" id="streakBadge">Серия: 0</span>
  </header>

  <div class="tabs">
    <button class="tab on" id="tQuiz" onclick="setTab('quiz')">Квиз драфтов</button>
    <button class="tab" id="tRef" onclick="setTab('ref')">Шпаргалка MK</button>
  </div>

  <div id="paneQuiz"></div>
  <div id="paneRef" style="display:none"></div>
</div>
<script>
const DATA = {blob};
const LS_KEY = 'dd_mid_trainer_v1';
let st = Object.assign({{ok:0,tot:0,streak:0,heroFilter:114}}, JSON.parse(localStorage.getItem(LS_KEY)||'{{}}'));
let tab = 'quiz', idx = 0, a1 = null, a2 = null;
let refHero = 114, refEnemies = [], refOpp = null, refQuery = '';

function save(){{ localStorage.setItem(LS_KEY, JSON.stringify(st)); }}
function setTab(t){{
  tab = t;
  document.getElementById('tQuiz').classList.toggle('on', t==='quiz');
  document.getElementById('tRef').classList.toggle('on', t==='ref');
  document.getElementById('paneQuiz').style.display = t==='quiz' ? '' : 'none';
  document.getElementById('paneRef').style.display = t==='ref' ? '' : 'none';
  render();
}}
function esc(s){{ return String(s||'').replace(/[&<>"]/g, c=>({{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}}[c])); }}

function pool(){{
  const f = st.heroFilter;
  const list = f ? DATA.scenarios.filter(s=>s.hero_id===f) : DATA.scenarios;
  return list.length ? list : DATA.scenarios;
}}

function pickAnswer(q, i){{
  const sc = pool()[idx % pool().length];
  if(q===1 && a1===null){{
    a1 = i;
    st.tot++; if(i===sc.q1.correct){{ st.ok++; st.streak++; }} else {{ st.streak = 0; }}
    save(); render();
  }}
  if(q===2 && a2===null){{
    a2 = i;
    st.tot++; if(i===sc.q2.correct){{ st.ok++; st.streak++; }} else {{ st.streak = 0; }}
    save(); render();
  }}
}}

function nextScenario(){{ idx = (idx + 1) % pool().length; a1 = null; a2 = null; render(); }}
function setFilter(h){{ st.heroFilter = h; idx = 0; a1 = null; a2 = null; save(); render(); }}

function renderQuiz(){{
  const list = pool();
  const sc = list[idx % list.length];
  const acc = st.tot ? Math.round(st.ok/st.tot*100) : 0;
  const filters = [{{id:0,name:'Все'}}, ...DATA.focus_heroes];
  let html = `
    <div class="card">
      <div class="statbar"><span>Сценарий ${{(idx%list.length)+1}} / ${{list.length}}</span><span>Точность: ${{acc}}% (${{st.ok}}/${{st.tot}})</span></div>
      <div class="row">${{filters.map(f=>`<button class="chip ${{st.heroFilter===f.id?'on':''}}" onclick="setFilter(${{f.id}})">${{esc(f.name)}}</button>`).join('')}}</div>
    </div>
    <div class="card">
      <span class="kicker">Твой пик · Мид (pos 2)</span>
      <div class="row"><span class="pill good">${{esc(sc.hero_name)}}</span> <span class="mut">против мидера</span> <span class="pill bad">${{esc(sc.opp_name)}}</span></div>
      <div class="mut">${{esc(sc.note)}}</div>
      <span class="kicker">Вражеский драфт (5 героев)</span>
      <div class="row">${{sc.enemies.map(e=>`<span class="pill ${{e.id===sc.opp_id?'bad':''}}">${{esc(e.name)}}</span>`).join('')}}</div>
    </div>
    <div class="card">
      <span class="kicker">Вопрос 1 · План на линию 0–10 мин</span>
      ${{sc.q1.opts.map((o,i)=>`<button class="opt ${{a1===null?'':(i===sc.q1.correct?'ok':i===a1?'no':'')}}" onclick="pickAnswer(1,${{i}})">${{esc(o)}}</button>`).join('')}}
      ${{a1!==null ? `<div class="exp"><b>Разбор 1х1:</b> ${{esc(sc.q1.explain)}}</div>` : ''}}
    </div>
    <div class="card">
      <span class="kicker">Вопрос 2 · Защитный слот и главная угроза</span>
      ${{sc.q2.opts.map((o,i)=>`<button class="opt ${{a2===null?'':(i===sc.q2.correct?'ok':i===a2?'no':'')}}" onclick="pickAnswer(2,${{i}})">${{esc(o)}}</button>`).join('')}}
      ${{a2!==null ? `
        <div class="exp">
          <b>Разбор сейва:</b> ${{esc(sc.q2.explain)}}<br/>
          <b>Сквозь BKB:</b> ${{sc.bkb_pierce.length ? esc(sc.bkb_pierce.join(', ')) : 'нет'}}<br/>
          <b>Линка:</b> ${{esc(sc.linken_label)}} (${{sc.linken_count}} сбивов) — ${{esc(sc.linken_detail)}}
          ${{sc.tree_breakers.length ? `<br/><b>Ломают деревья:</b> ${{esc(sc.tree_breakers.slice(0,3).join(' · '))}}` : ''}}
        </div>` : ''}}
    </div>
    <button class="btn" onclick="nextScenario()">Следующий драфт →</button>
  `;
  document.getElementById('paneQuiz').innerHTML = html;
}}

function toggleEnemy(id){{
  const i = refEnemies.indexOf(id);
  if(i>=0){{ refEnemies.splice(i,1); if(refOpp===id) refOpp = refEnemies[0]||null; }}
  else if(refEnemies.length<5){{ refEnemies.push(id); if(!refOpp) refOpp = id; }}
  renderRef();
}}

function renderRef(){{
  const byId = Object.fromEntries(DATA.heroes.map(h=>[h.id,h]));
  const picked = refEnemies.map(id=>byId[id]).filter(Boolean);
  const bkbP = picked.flatMap(h=>h.bkb_pierce.map(a=>`${{h.name}} (${{a}})`));
  const lAll = picked.flatMap(h=>h.linken.map(a=>`${{h.name}}: ${{a}}`));
  const lUnitP = picked.flatMap(h=>h.bkb_pierce_unit);
  const trees = picked.filter(h=>h.tree);
  const opp = refOpp ? byId[refOpp] : null;
  let lVerdict = 'Добавь врагов';
  if(picked.length){{
    const nonP = Math.max(0, lAll.length - lUnitP.length);
    lVerdict = (lUnitP.length && nonP<=1) ? 'Линка имба!' : (lUnitP.length && lAll.length<=4) ? 'Линка работает' : (lAll.length<=2 ? 'Мало сбивов' : 'Легко собьют — лучше BKB');
  }}
  let midTxt = '';
  if(opp){{
    if(refHero===114){{
      midTxt = opp.melee
        ? `Твоя линия (милишник): макс Jingu + Boundless, Bottle → Orb of Corrosion → PT, наказывай за каждого крипа.`
        : opp.bully
          ? `Тяжёлый лайн (харасс): НЕ беги в лоб на Jingu! Tree Dance + Primal Spring в пачку, ранний Boots до 4:00 + Raindrops, играй от рун и леса.`
          : `Темповый лайн: крип-агро на ХГ, прыжки Primal Spring с дерева когда ${{opp.name}} идёт за дальником, контроль рун.`;
    }} else if(refHero===22){{
      midTxt = opp.bully
        ? `Опасный размен: строго макс Arc Lightning (Q) + 1 в Jump. Bottle → Boots к 3:30 + Raindrops, БЕЗ Мидаса! Толкай пачку и уходи в лес.`
        : `Стандартный мид: макс Q + W, контроль дальника и помощь сайдам ультой на 6-м.`;
    }} else {{
      midTxt = opp.bully
        ? `Опасный лайн-булли: Bottle → ранний Boots + Raindrops, пушь пачку спеллами и смещайся с 6-го уровня.`
        : `Темп мид: толкай пачку на :45 под руны и ищи килл на 6-м уровне.`;
    }}
  }}
  const q = refQuery.trim().toLowerCase();
  const filtered = DATA.heroes.filter(h=>!q || h.name.toLowerCase().includes(q) || h.key.includes(q)).slice(0, 42);

  document.getElementById('paneRef').innerHTML = `
    <div class="card">
      <span class="kicker">Твой мидер</span>
      <div class="row">${{DATA.focus_heroes.map(h=>`<button class="chip ${{refHero===h.id?'on':''}}" onclick="refHero=${{h.id}};renderRef()">${{esc(h.name)}}</button>`).join('')}}</div>
      <span class="kicker">Выбери до 5 врагов (нажми на выбранного ниже, чтобы задать мидера)</span>
      <div class="row">
        ${{picked.length ? picked.map(h=>`<button class="chip ${{refOpp===h.id?'opp':'on'}}" onclick="refOpp=${{h.id}};renderRef()">${{esc(h.name)}}${{refOpp===h.id?' · мид':''}}</button>`).join('') : '<span class="mut">Пока никого не выбрано</span>'}}
        ${{picked.length ? `<button class="chip" onclick="refEnemies=[];refOpp=null;renderRef()">Сброс</button>` : ''}}
      </div>
      <input class="search" placeholder="Поиск врага (Viper, Legion, Mars…)" value="${{esc(refQuery)}}" oninput="refQuery=this.value;renderRef()" />
      <div class="hlist">${{filtered.map(h=>`<button class="chip ${{refEnemies.includes(h.id)?'on':''}}" onclick="toggleEnemy(${{h.id}})">${{esc(h.name)}}</button>`).join('')}}</div>
    </div>
    ${{picked.length ? `
    <div class="card">
      <span class="kicker">Матрица сейва (7.42a)</span>
      <div><b>Сквозь BKB:</b> ${{bkbP.length ? bkbP.map(x=>`<span class="pill bad">${{esc(x)}}</span>`).join(' ') : '<span class="pill good">Нет</span>'}}</div>
      <div><b>Линка:</b> <span class="pill ${{lVerdict.includes('имба')||lVerdict.includes('работает')?'good':'warn'}}">${{esc(lVerdict)}} · ${{lAll.length}} сбивов</span></div>
      ${{trees.length ? `<div><b>Ломают деревья (MK):</b> ${{trees.map(t=>`<span class="pill warn" title="${{esc(t.tree)}}">${{esc(t.name)}}</span>`).join(' ')}}</div>` : (refHero===114 ? '<div><span class="pill good">Нет жёстких ломателей деревьев!</span></div>' : '')}}
      ${{opp ? `<div class="exp"><b>1х1 vs ${{esc(opp.name)}} (0–10 мин):</b><br/>${{esc(midTxt)}}</div>` : ''}}
    </div>` : ''}}
  `;
}}

function render(){{
  document.getElementById('streakBadge').textContent = 'Серия: ' + st.streak;
  if(tab==='quiz') renderQuiz(); else renderRef();
}}
render();
</script>
</body>
</html>"""

    meta = {
        "patch": data["patch"],
        "scenarios": len(data["scenarios"]),
        "heroes": len(data["heroes"]),
        "size_kb": round(len(html.encode("utf-8")) / 1024.0, 1),
    }
    return html, meta


def export_file(dest: Path | None = None) -> dict[str, Any]:
    """Write standalone mobile trainer HTML to `dest` (default: exports/mid_trainer.html)."""
    html, meta = render_html()
    out = dest or (config.BASE / "exports" / "mid_trainer.html")
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".html.tmp")
    tmp.write_text(html, encoding="utf-8")
    tmp.replace(out)
    return {**meta, "path": str(out)}
