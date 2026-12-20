"""Defense Matrix & 1v1 Mid Matchup Engine for patch 7.42a.

Computes strictly from Valve's live hero ability metadata (`constants.valve_hero`) and OpenDota hero
constants:
  - `bkb_pierce`: enemy abilities that pierce Debuff Immunity (BKB), highlighting high-impact
    disables / ultimates (Duel, Primal Roar, Fiend's Grip, Berserker's Call, Dismember, etc.);
  - `linken_breakers`: enemy unit-targeted hero spells that pop Linken's Sphere (excluding attack
    modifiers and creep/tree-only spells), plus an automatic verdict on how strong Linken's is;
  - `tree_breakers`: enemy heroes/abilities that destroy trees or punish Monkey King's Tree Dance;
  - `mid_plan`: concrete 0–10 min 1v1 mid-lane plan (skill build 1–6, mandatory early items, lane
    execution) tailored to the selected hero (especially Monkey King & Zeus) vs the enemy midlaner.
"""

from __future__ import annotations

import re
from typing import Any

from .data import abilities as ab_mod
from .data import constants

BEHAVIOR_HIDDEN = 1
BEHAVIOR_PASSIVE = 2
BEHAVIOR_UNIT_TARGET = 8
BEHAVIOR_AUTOCAST = 4096
BEHAVIOR_ATTACK = 131072
TARGET_TEAM_ENEMY = 2
TARGET_TYPE_HERO = 1
PIERCES_IMMUNITY = 3
ULTIMATE_TYPE = 1

MONKEY_KING_ID = 114
ZEUS_ID = 22

# Curated high-confidence tree-destroying / tree-punishing heroes against Monkey King (7.42a)
TREE_BREAKER_KEYS: dict[str, str] = {
    "shredder": "Whirling Death / Timber Chain / Chakram мгновенно спиливают деревья",
    "batrider": "Firefly + Flamebreak ломают деревья и дают летающий вижн",
    "beastmaster": "Wild Axes рубят все деревья на линии + Ястреб палит вижн",
    "windrunner": "Powershot спиливает деревья с огромной дистанции",
    "enigma": "Midnight Pulse мгновенно сносит все деревья в области",
    "furion": "Sprout / Treants / Nature's Call уничтожают деревья",
    "lina": "Light Strike Array ломает деревья в зоне стана",
    "leshrac": "Split Earth + Diabolic Edict рушат деревья в файте",
    "mars": "Spear of Mars + Arena ломают деревья и прибивают тебя",
    "primal_beast": "Onslaught / Pulverize проламывают деревья",
    "hoodwink": "Bushwhack прямо привязывает тебя к твоему же дереву!",
    "storm_spirit": "Ball Lightning ломает деревья на пути",
    "phoenix": "Supernova / Sun Ray сжигают деревья вокруг",
    "magnataur": "Skewer проламывает деревья",
    "dawnbreaker": "Starbreaker / Solar Guardian ломают деревья",
    "tiny": "Tree Grab / Avalanche / Toss наказывают игру на деревьях",
    "zuus": "Lightning Bolt + Nimbus дают True Sight и палят тебя на деревьях",
    "night_stalker": "Dark Ascension даёт летающий вижн поверх деревьев",
    "keeper_of_the_light": "Blinding Light сбивает с деревьев",
}

TREE_RX = re.compile(r"уничтожа\w*\s+дерев|лома\w*\s+дерев|разруша\w*\s+дерев|сруба\w*\s+дерев|destroy\w*\s+tree", re.I)

# Ranged lane bullies / DoT harassers on mid (by hero key)
MID_BULLIES = {
    "viper", "huskar", "queenofpain", "lina", "sniper", "razor",
    "obsidian_destroyer", "nevermore", "necrolyte", "batrider", "zuus", "leshrac",
}

# Greedy / scaling mids that MK/tempos can punish early
MID_GREEDY = {
    "invoker", "storm_spirit", "ember_spirit", "void_spirit", "puck", "tinker",
    "arc_warden", "medusa", "alchemist", "morphling", "shadow_demon", "earthshaker",
    "pangolier", "kunkka", "tiny", "sand_king", "primal_beast", "monkey_king",
}


def _hero_info(hid: int) -> dict[str, Any]:
    return constants.hero_by_id().get(hid) or {}


def _is_melee(hid: int) -> bool:
    vh = constants.valve_hero(hid)
    if vh and vh.get("attack_capability") is not None:
        return int(vh["attack_capability"]) == 1
    od = (constants._load("heroes") or {}).get(str(hid)) or {}
    return str(od.get("attack_type") or "").lower() == "melee"


def analyze_enemies(enemies: list[int], hero_id: int | None = None) -> dict[str, Any]:
    """Compute BKB-pierce threats, Linken's breakers, and MK tree-breakers from live 7.42a Valve data."""
    bkb_pierce: list[dict[str, Any]] = []
    linken_breakers: list[dict[str, Any]] = []
    tree_breakers: list[dict[str, Any]] = []
    non_pierce_disables = 0
    seen_tree_heroes: set[int] = set()

    for eid in enemies:
        hinfo = _hero_info(eid)
        hname = str(hinfo.get("name") or f"#{eid}")
        hkey = str(hinfo.get("key") or "")
        vh = constants.valve_hero(eid)

        if hkey in TREE_BREAKER_KEYS:
            seen_tree_heroes.add(eid)
            tree_breakers.append({
                "hero": eid,
                "hero_name": hname,
                "reason": TREE_BREAKER_KEYS[hkey],
            })

        if not vh:
            continue

        for ab in vh.get("abilities") or []:
            key = str(ab.get("name") or "")
            loc = str(ab.get("name_loc") or "")
            if not loc or key.startswith("generic_hidden"):
                continue
            if str(ab.get("ability_is_innate")) == "True":
                continue
            beh = int(ab.get("behavior") or 0)
            if beh & BEHAVIOR_HIDDEN:
                continue
            ultimate = int(ab.get("type") or 0) == ULTIMATE_TYPE
            if (beh & BEHAVIOR_PASSIVE) and not ultimate:
                continue

            tt_team = int(ab.get("target_team") or 0)
            tt_type = int(ab.get("target_type") or 0)
            imm = int(ab.get("immunity") or 0)
            desc = str(ab.get("desc_loc") or "")
            low = desc.lower()
            tags = [label for _, label, rx in ab_mod.TAGS if re.search(rx, low)]
            is_disable = any(t in tags for t in ("оглушение", "безмолвие", "обездвиживание", "превращение", "обезоруживание"))
            targets_enemy = bool(tt_team & TARGET_TEAM_ENEMY)
            targets_hero = (tt_type == 0) or bool(tt_type & TARGET_TYPE_HERO)
            is_attack_mod = bool(beh & (BEHAVIOR_ATTACK | BEHAVIOR_AUTOCAST))

            # 1. Linken's Sphere breakers: unit-targeted active spell on enemy heroes (not attack orbs)
            is_linken = (
                bool(beh & BEHAVIOR_UNIT_TARGET)
                and targets_enemy
                and targets_hero
                and not is_attack_mod
                and not (beh & BEHAVIOR_PASSIVE)
            )
            if is_linken:
                linken_breakers.append({
                    "hero": eid,
                    "hero_name": hname,
                    "ability": key,
                    "ability_name": loc,
                    "ultimate": ultimate,
                    "pierces_bkb": imm == PIERCES_IMMUNITY,
                })

            # 2. BKB-piercing threats (enemy-affecting disable or offensive ultimate piercing immunity)
            if imm == PIERCES_IMMUNITY and (targets_enemy or is_disable or (ultimate and (tt_team == 0 or targets_enemy))):
                if ultimate or is_disable:
                    bkb_pierce.append({
                        "hero": eid,
                        "hero_name": hname,
                        "ability": key,
                        "ability_name": loc,
                        "ultimate": ultimate,
                        "unit_target": is_linken,
                        "tags": tags[:2],
                    })
            elif is_disable and not (beh & BEHAVIOR_PASSIVE):
                non_pierce_disables += 1

            # 3. Dynamic tree-destruction scan from ability text
            if eid not in seen_tree_heroes and TREE_RX.search(desc):
                seen_tree_heroes.add(eid)
                tree_breakers.append({
                    "hero": eid,
                    "hero_name": hname,
                    "reason": f"{loc} ломает деревья",
                })

    # Deduplicate & sort (ultimates first)
    bkb_pierce.sort(key=lambda x: (not x["ultimate"], not x["unit_target"]))
    linken_breakers.sort(key=lambda x: (not x["pierces_bkb"], not x["ultimate"]))

    # Compute Linken's verdict
    non_pierce_linken = [x for x in linken_breakers if not x["pierces_bkb"]]
    pierce_unit_targets = [x for x in linken_breakers if x["pierces_bkb"]]
    total_breakers = len(linken_breakers)

    if pierce_unit_targets and len(non_pierce_linken) <= 1:
        linken_verdict = {
            "grade": "great",
            "label": "Линка имба",
            "detail": (
                f"Блокирует {', '.join(x['ability_name'] for x in pierce_unit_targets[:2])} сквозь BKB — "
                f"у врагов почти нет других направленных скиллов ({len(non_pierce_linken)} на сбив)."
            ),
        }
    elif pierce_unit_targets and total_breakers <= 4:
        linken_verdict = {
            "grade": "good",
            "label": "Линка работает",
            "detail": (
                f"Спасает от {', '.join(x['ability_name'] for x in pierce_unit_targets[:2])}, "
                f"всего {total_breakers} направленных скиллов у врагов."
            ),
        }
    elif total_breakers <= 2 and enemies:
        linken_verdict = {
            "grade": "ok",
            "label": "Мало сбивов",
            "detail": f"Всего {total_breakers} направленных скиллов у врагов — Линка редко сбивается случайно.",
        }
    elif enemies:
        linken_verdict = {
            "grade": "weak",
            "label": "Легко собьют",
            "detail": f"У врагов {total_breakers} направленных скиллов — Линку собьют до ключевой кнопки, лучше BKB / Lotus.",
        }
    else:
        linken_verdict = {"grade": "none", "label": "Нет врагов", "detail": "Добавь врагов, чтобы оценить BKB и Линку."}

    # Recommended primary defensive save item
    recommended_save: dict[str, str] | None = None
    if enemies:
        if linken_verdict["grade"] == "great":
            recommended_save = {
                "key": "sphere",
                "name": "Linken's Sphere",
                "why": linken_verdict["detail"],
            }
        elif non_pierce_disables >= 3:
            recommended_save = {
                "key": "black_king_bar",
                "name": "Black King Bar",
                "why": f"У врагов {non_pierce_disables} контролей/дизейблов — BKB обязательно, но помни про BKB-пирс.",
            }
        elif pierce_unit_targets:
            recommended_save = {
                "key": "sphere",
                "name": "Linken's Sphere",
                "why": f"Защищает от {pierce_unit_targets[0]['ability_name']} ({pierce_unit_targets[0]['hero_name']}).",
            }
        elif non_pierce_disables >= 1:
            recommended_save = {
                "key": "black_king_bar",
                "name": "Black King Bar",
                "why": "Закрывает магический прокаст и контроль в ключевой драке.",
            }

    return {
        "bkb_pierce": bkb_pierce[:6],
        "linken_breakers": linken_breakers[:8],
        "linken_count": total_breakers,
        "linken_verdict": linken_verdict,
        "tree_breakers": tree_breakers[:6],
        "is_monkey_king": hero_id == MONKEY_KING_ID,
        "non_pierce_disables": non_pierce_disables,
        "recommended_save": recommended_save,
    }


def mid_matchup_plan(hero_id: int | None, opp_id: int | None) -> dict[str, Any] | None:
    """Concrete 0–10 min 1v1 mid-lane plan tailored to hero vs enemy midlaner (7.42a)."""
    if not hero_id or not opp_id:
        return None
    me = _hero_info(hero_id)
    opp = _hero_info(opp_id)
    if not me or not opp:
        return None

    me_name = str(me.get("name") or f"#{hero_id}")
    me_key = str(me.get("key") or "")
    opp_name = str(opp.get("name") or f"#{opp_id}")
    opp_key = str(opp.get("key") or "")
    opp_melee = _is_melee(opp_id)
    opp_bully = opp_key in MID_BULLIES

    # 1. Monkey King mid (7.42a)
    if hero_id == MONKEY_KING_ID or me_key == "monkey_king":
        if opp_melee:
            return {
                "hero": hero_id,
                "opp": opp_id,
                "opp_name": opp_name,
                "matchup": "favored",
                "matchup_label": "Твоя линия (милишник)",
                "skills": "E (Jingu) → Q (Boundless) → E → W (Tree Dance) → макс Q + E, ульт на 6-м",
                "early_items": "Quelling + Tango + 2 ветки → Bottle (2:00) → Orb of Corrosion → Power Treads",
                "plan": (
                    f"{opp_name} — милишник: наказывай каждый его подход к крипам тычками под Jingu. "
                    "С 3–4 стаками гони его с пачки, на 1:45 / 3:45 / 5:45 прыгай на дерево и забирай обе руны."
                ),
            }
        if opp_bully:
            return {
                "hero": hero_id,
                "opp": opp_id,
                "opp_name": opp_name,
                "matchup": "hard",
                "matchup_label": "Тяжёлый лайн (харасс)",
                "skills": "W (Tree Dance) → Q (Boundless) → W → E (Jingu) → макс W (Primal Spring) + Q",
                "early_items": "Tango + ветки + Magic Stick → Bottle → ранний Boots до 4:00 + Infused Raindrops",
                "plan": (
                    f"Не беги в лоб на {opp_name} ради 4 стаков Jingu — заплевают до подхода. "
                    "Качай Primal Spring с деревьев в пачку, толкай крипов и уходи за рунами / в ближний лес / на ганк сайдов."
                ),
            }
        return {
            "hero": hero_id,
            "opp": opp_id,
            "opp_name": opp_name,
            "matchup": "even",
            "matchup_label": "Темповый лайн (рендж)",
            "skills": "W (Tree Dance) → E (Jingu) → Q (Boundless) → макс Q + W/E по ситуации",
            "early_items": "Quelling + Tango + Circlet → Bottle → Boots (3:30) + Orb of Corrosion → PT",
            "plan": (
                f"Подтягивай пачку через крип-агро к себе на ХГ. Прыгай с дерева в {opp_name} через Primal Spring, "
                "когда он подходит за дальником; контролируй руны силы с деревьев с 6-й минуты."
            ),
        }

    # 2. Zeus mid (7.42a)
    if hero_id == ZEUS_ID or me_key == "zuus":
        if opp_bully:
            return {
                "hero": hero_id,
                "opp": opp_id,
                "opp_name": opp_name,
                "matchup": "hard",
                "matchup_label": "Опасный размен (не дерись 1х1)",
                "skills": "Q (Arc Lightning) → E (Jump) → Q → W → Q → R → Q (строго макс Q!)",
                "early_items": "Bottle (1:30) → Boots к 3:30 + Infused Raindrops + Clarity · НИКАКОГО Мидаса!",
                "plan": (
                    f"Не бей {opp_name} Болтом на линии. Добивай и толкай пачку с ренджи 850 через Q, "
                    "сразу уходи стакать/чистить ближний кемп в лесу. Jump держи строго на эскейп."
                ),
            }
        return {
            "hero": hero_id,
            "opp": opp_id,
            "opp_name": opp_name,
            "matchup": "even",
            "matchup_label": "Фарм + глобал-импакт",
            "skills": "Q (Arc Lightning) → W (Bolt) → Q → E (Jump) → макс Q, потом W",
            "early_items": "Bottle → Boots до 4:30 → Arcane Boots / Kaya / Phylactery + сейв (Force / Ghost)",
            "plan": (
                f"Забирай дальника и пушь пачку под руны (1:45 / 3:45 / 5:45) против {opp_name}. "
                "На 6-м смотри на ХП врагов на сайдах под ульт и не стой без Jump в рендже килла."
            ),
        }

    # 3. General smart 1v1 mid template for any other mid hero
    me_melee = _is_melee(hero_id)
    if opp_bully:
        return {
            "hero": hero_id,
            "opp": opp_id,
            "opp_name": opp_name,
            "matchup": "hard",
            "matchup_label": "Опасный лайн-булли",
            "skills": "Макси основной скилл на быстрый пуш пачки (AoE/нюк), единичка в эскейп к 2–4 ур.",
            "early_items": "Bottle → ранний Boots до 4:00 + Infused Raindrops + Magic Stick (без жадного Мидаса)",
            "plan": (
                f"Не торгуйся с {opp_name} в долгих разменах. Подтягивай крипов через крип-агро, "
                "быстро толкай пачку спеллами и забирай ближний кемп + руны."
            ),
        }
    if me_melee and not opp_melee:
        return {
            "hero": hero_id,
            "opp": opp_id,
            "opp_name": opp_name,
            "matchup": "even",
            "matchup_label": "Мили против ренджа",
            "skills": "Скилл на добивание дальника + мобильность/эскейп к 4-му уровню",
            "early_items": "Quelling + Tango + Stick → Bottle → Boots до 4:30 + Raindrops",
            "plan": (
                f"Агрессивно используй крип-агро, чтобы не получать бесплатные тычки от {opp_name}. "
                "Толкай линию на :45 под руны и ищи окно килла на своём 6-м уровне."
            ),
        }
    return {
        "hero": hero_id,
        "opp": opp_id,
        "opp_name": opp_name,
        "matchup": "favored" if opp_key in MID_GREEDY else "even",
        "matchup_label": "Темп и контроль рун",
        "skills": "Макси главный нюк для пуша пачек и давления на 6-м уровне",
        "early_items": "Bottle (2:00) → Boots до 4:30 → базовый темповый слот",
        "plan": (
            f"Толкай пачку под {opp_name} на 1:45 / 3:45 / 5:45, чтобы забирать руны и смещаться на сайд-лайны с 6-го уровня."
        ),
    }


def analyze(
    *,
    hero_id: int | None,
    enemies: list[int],
    pos: int = 2,
    lane_opp: int | None = None,
) -> dict[str, Any]:
    """Combined Defense Matrix + optional 1v1 Mid Matchup plan."""
    mat = analyze_enemies(enemies, hero_id=hero_id)
    opp = lane_opp if (lane_opp and lane_opp in enemies) else (enemies[0] if (pos == 2 and len(enemies) == 1) else None)
    mat["mid_plan"] = mid_matchup_plan(hero_id, opp) if (pos == 2 or lane_opp is not None) else None
    mat["lane_opp"] = opp
    return mat
