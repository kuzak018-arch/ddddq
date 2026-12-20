"""AI Draft & Match Coach supporting free cloud LLMs (Groq, Google Gemini AI Studio, OpenRouter),
OpenAI, AND a built-in zero-key local tactical engine so it works immediately out of the box.

Keys are stored strictly in the user's local `%LOCALAPPDATA%/DotaDrafter/.env` (never committed).
Every item returned by an LLM is validated against live `7.42a` `items.json` (excluding retired
items) so icons and 1-click «+ В план» pins into the Gold widget always work reliably.
"""

from __future__ import annotations

import json
import os
import re
import time
from typing import Any

import httpx

from . import config, defense
from .builds import counter as counter_mod, tags as hero_tags
from .data import constants

PROVIDERS = {
    "auto": {"label": "Авто (бесплатный ключ → локально)", "env": None},
    "groq": {
        "label": "Groq (бесплатно, без карты · Llama 3.3 70B)",
        "env": "AI_GROQ_KEY",
        "url": "https://api.groq.com/openai/v1/chat/completions",
        "default_model": "llama-3.3-70b-versatile",
        "signup": "https://console.groq.com/keys",
    },
    "gemini": {
        "label": "Google AI Studio (бесплатно, без карты · Gemini Flash)",
        "env": "AI_GEMINI_KEY",
        "default_model": "gemini-3.1-flash-lite",
        "fallback_models": [
            "gemini-3.1-flash-lite-preview",
            "gemini-flash-lite-latest",
            "gemini-3.5-flash-lite",
            "gemini-flash-latest",
        ],
        "signup": "https://aistudio.google.com/apikey",
    },
    "openrouter": {
        "label": "OpenRouter (бесплатные :free модели)",
        "env": "AI_OPENROUTER_KEY",
        "url": "https://openrouter.ai/api/v1/chat/completions",
        "default_model": "meta-llama/llama-3.3-70b-instruct:free",
        "signup": "https://openrouter.ai/keys",
    },
    "openai": {
        "label": "OpenAI (gpt-4o-mini)",
        "env": "AI_OPENAI_KEY",
        "url": "https://api.openai.com/v1/chat/completions",
        "default_model": "gpt-4o-mini",
        "signup": "https://platform.openai.com/api-keys",
    },
    "local": {"label": "Встроенный движок (без ключа, офлайн)", "env": None},
}

POS_NAMES = {1: "Керри (pos 1)", 2: "Мид (pos 2)", 3: "Оффлейн (pos 3)", 4: "Роумер (pos 4)", 5: "Саппорт (pos 5)"}

_CACHE_TTL = 45.0
_COACH_CACHE: dict[tuple, tuple[float, dict[str, Any]]] = {}


def _key_for(provider: str) -> str:
    env = (PROVIDERS.get(provider) or {}).get("env")
    return os.getenv(env, "").strip() if env else ""


def status() -> dict:
    pref = os.getenv("AI_PROVIDER", "auto").strip().lower()
    if pref not in PROVIDERS:
        pref = "auto"
    configured = {p: bool(_key_for(p)) for p in ("groq", "gemini", "openrouter", "openai")}
    active = _resolve_provider(pref)
    return {
        "provider": pref,
        "active": active,
        "model": os.getenv("AI_MODEL", "").strip() or (PROVIDERS.get(active) or {}).get("default_model", "local-7.42a"),
        "configured": configured,
        "has_cloud_key": any(configured.values()),
    }


def save_settings(
    *,
    provider: str | None = None,
    model: str | None = None,
    groq_key: str | None = None,
    gemini_key: str | None = None,
    openrouter_key: str | None = None,
    openai_key: str | None = None,
) -> dict:
    updates: dict[str, str] = {}
    if provider is not None and provider in PROVIDERS:
        updates["AI_PROVIDER"] = provider
    if model is not None:
        updates["AI_MODEL"] = model.strip()
    if groq_key is not None:
        updates["AI_GROQ_KEY"] = groq_key.strip()
    if gemini_key is not None:
        updates["AI_GEMINI_KEY"] = gemini_key.strip()
    if openrouter_key is not None:
        updates["AI_OPENROUTER_KEY"] = openrouter_key.strip()
    if openai_key is not None:
        updates["AI_OPENAI_KEY"] = openai_key.strip()
    if updates:
        config.write_env(**updates)
        _COACH_CACHE.clear()
    return status()


def _resolve_provider(pref: str) -> str:
    if pref == "local":
        return "local"
    if pref in ("groq", "gemini", "openrouter", "openai"):
        return pref if _key_for(pref) else "local"
    # auto: prefer free ultra-fast Groq -> free Gemini -> OpenRouter -> OpenAI -> local
    for p in ("groq", "gemini", "openrouter", "openai"):
        if _key_for(p):
            return p
    return "local"


def _provider_chain(pref: str) -> list[str]:
    if pref == "local":
        return []
    if pref in ("groq", "gemini", "openrouter", "openai"):
        return [pref] if _key_for(pref) else []
    return [p for p in ("groq", "gemini", "openrouter", "openai") if _key_for(p)]


def _hero_names(ids: list[int]) -> list[str]:
    by_id = constants.hero_by_id()
    return [str(by_id[i]["name"]) for i in ids if i in by_id]


def _validate_items(raw_items: list[dict]) -> list[dict]:
    """Validate LLM-proposed items against live 7.42a items.json (never return retired/unknown keys)."""
    items_db = constants._load("items")
    by_dname = {
        str(v.get("dname") or "").strip().lower(): k
        for k, v in items_db.items()
        if k not in constants.RETIRED_ITEMS and v.get("cost")
    }
    out: list[dict] = []
    seen: set[str] = set()
    for it in raw_items or []:
        if not isinstance(it, dict):
            continue
        k = str(it.get("key") or "").strip().lower().removeprefix("item_")
        name = str(it.get("name") or "").strip()
        if (k not in items_db or k in constants.RETIRED_ITEMS) and name.lower() in by_dname:
            k = by_dname[name.lower()]
        if k not in items_db or k in constants.RETIRED_ITEMS or k in seen:
            continue
        info = items_db[k]
        if not info.get("cost"):
            continue
        seen.add(k)
        out.append({
            "key": k,
            "name": str(info.get("dname") or name or k),
            "timing": str(it.get("timing") or "").strip()[:24],
            "reason": str(it.get("reason") or "").strip()[:180],
        })
        if len(out) >= 4:
            break
    return out


def _tagged_enemies(enemies: list[int], tag: str) -> list[str]:
    by_id = constants.hero_by_id()
    try:
        table = hero_tags.load()
    except Exception:  # noqa: BLE001
        table = {}
    matched: list[str] = []
    for e in enemies:
        info = by_id.get(e) or {}
        key = str(info.get("key") or "")
        if (table.get(key) or {}).get(tag, 0.0) >= 0.5:
            matched.append(str(info.get("name") or f"#{e}"))
    return matched


def _local_coach(
    *,
    hero_id: int | None,
    pos: int,
    allies: list[int],
    enemies: list[int],
    owned: list[str],
    clock: float | None,
    mode: str,
    lane_opp: int | None = None,
) -> dict:
    """Zero-key offline tactical coach built on Dota Drafter's real counter engine & hero tags."""
    by_id = constants.hero_by_id()
    hero_name = str(by_id[hero_id]["name"]) if hero_id and hero_id in by_id else None
    enemy_names = _hero_names(enemies)
    items_db = constants._load("items")

    recs = counter_mod.against(enemies, pos) if enemies else []
    owned_set = set(owned)
    items: list[dict] = []
    for r in recs:
        k = r.get("item")
        if not k or k in constants.RETIRED_ITEMS or k in owned_set or k not in items_db:
            continue
        reasons = r.get("reasons") or []
        why = reasons[0].get("text", "") if reasons else "Контрит вражеский драфт"
        cost = int(items_db[k].get("cost") or 0)
        timing = "~14–18 мин" if cost < 2800 else "~20–26 мин" if cost < 4500 else "лейт (28+ мин)"
        items.append({"key": k, "name": r.get("name") or items_db[k].get("dname") or k, "timing": timing, "reason": why})
        if len(items) >= 4:
            break

    def_mat = defense.analyze(hero_id=hero_id, enemies=enemies, pos=pos, lane_opp=lane_opp) if enemies else None
    plan: list[str] = []
    if enemies:
        if def_mat and def_mat.get("mid_plan"):
            mp = def_mat["mid_plan"]
            plan.append(f"Мид 1х1 vs {mp['opp_name']}: {mp['skills']}. {mp['plan']}")
        if def_mat and def_mat.get("bkb_pierce"):
            bp = ", ".join(f"{x['hero_name']} ({x['ability_name']})" for x in def_mat["bkb_pierce"][:2])
            lv = def_mat["linken_verdict"]
            plan.append(f"Пробивают BKB: {bp} · {lv['label']} ({lv['detail']})")
        escapers = _tagged_enemies(enemies, "escape") or _tagged_enemies(enemies, "mobility")
        healers = _tagged_enemies(enemies, "heal") or _tagged_enemies(enemies, "regen")
        evasion = _tagged_enemies(enemies, "evasion")
        illusions = _tagged_enemies(enemies, "illusions") or _tagged_enemies(enemies, "summons")
        disablers = [str(by_id[e]["name"]) for e in enemies if e in by_id and "Disabler" in (by_id[e].get("roles") or [])]
        nukers = [str(by_id[e]["name"]) for e in enemies if e in by_id and "Nuker" in (by_id[e].get("roles") or [])]

        if not plan:
            if len(disablers) >= 2:
                plan.append(f"Контроль ({', '.join(disablers[:3])}): не заходи первым без BKB / Lotus и не принимай драку в темноте.")
            elif len(nukers) >= 2:
                plan.append(f"Магический бёрст ({', '.join(nukers[:3])}): ранний Mage Slayer / Pipe / BKB резко режет их урон в мидгейме.")
            else:
                plan.append(f"Темп против {', '.join(enemy_names[:3])}: играй от вижена и навязывай драки на своих таймингах.")

        if def_mat and def_mat.get("is_monkey_king") and def_mat.get("tree_breakers"):
            tb = ", ".join(x["hero_name"] for x in def_mat["tree_breakers"][:3])
            plan.append(f"Ломают деревья против MK ({tb}): не сиди на ветке в центре драки без инфы по их кд.")
        elif healers:
            plan.append(f"Реген/хил ({', '.join(healers[:2])}): держи антихил (Spirit Vessel / Shiva / Skadi), иначе драки затянутся.")
        elif illusions:
            plan.append(f"Иллюзии ({', '.join(illusions[:2])}): нужен AoE-клир или быстрый фокус оригинала до разгона.")
        elif evasion:
            plan.append(f"Уклонение ({', '.join(evasion[:2])}): закладывай MKB / Bloodthorn, чтобы не терять урон в лейтгейме.")
        elif escapers:
            plan.append(f"Мобильность ({', '.join(escapers[:2])}): без сайленса или мгновенного контроля (Orchid / Atos / Hex) цели будут уходить.")

        if items:
            phase_hint = ""
            if isinstance(clock, (int, float)) and clock >= 1800:
                phase_hint = " Сейчас лейт — один сейв/байбек решает игру."
            elif isinstance(clock, (int, float)) and clock >= 900:
                phase_hint = " Выходи на ключевой слот до следующей драки за Рошана."
            plan.append(f"Приоритет по сборке: сначала {items[0]['name']} — {items[0]['reason']}.{phase_hint}")
    else:
        plan.append("Добавь вражеских героев в драфт (или нажми «Считать врагов с экрана» в матче) — разберу угрозы и сборку.")

    minute_note = f" ({int(clock // 60)} мин)" if isinstance(clock, (int, float)) and clock >= 0 else ""
    summary = (
        f"Разбор для {hero_name} · {POS_NAMES.get(pos, f'pos {pos}')}{minute_note} против {len(enemies)} врагов."
        if hero_name
        else f"Разбор драфта ({len(allies)} союзников vs {len(enemies)} врагов)."
    )
    if mode == "draft" and not hero_name:
        summary = "Выбери своего героя или добавь врагов — соберу план на игру и порядок ситуативных предметов."

    return {
        "provider": "local",
        "model": "Встроенный движок 7.42a",
        "summary": summary,
        "plan": plan[:3],
        "items": items,
        "cloud_hint": "Подключи бесплатный ключ Groq или Google AI Studio в Настройках → ИИ-коуч для живых советов нейросети.",
    }


def _extract_json(text: str) -> dict | None:
    text = text.strip()
    m = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, re.S)
    if m:
        text = m.group(1)
    else:
        a, b = text.find("{"), text.rfind("}")
        if a >= 0 and b > a:
            text = text[a : b + 1]
    try:
        obj = json.loads(text)
        return obj if isinstance(obj, dict) else None
    except ValueError:
        return None


def _build_prompt(
    *,
    hero_name: str | None,
    pos: int,
    allies: list[str],
    enemies: list[str],
    owned: list[str],
    clock: float | None,
    gold: int | None,
    mode: str,
    counter_hints: list[dict] | None = None,
    defense_info: dict | None = None,
) -> tuple[str, str]:
    sys_msg = (
        "Ты сильный Immortal-тренер по Dota 2 (актуальный патч 7.42a, есть герой Bex & Bogg; "
        "УДАЛЕНЫ Eternal Shroud, Javelin, Khanda, Helm of the Overlord, Wraith Pact — НИКОГДА не советуй удалённые предметы). "
        "Пиши конкретно, живо и без воды — называй конкретных врагов и конкретные угрозы из этого матча. "
        "Отвечай СТРОГО валидным JSON без markdown и лишнего текста на русском языке:\n"
        '{"summary": "1-2 ёмких предложения: кто фаворит и главное условие победы", '
        '"plan": ["Линия/темп: ...", "Драки и таргеты: ...", "Ключевое окно силы: ..."], '
        '"items": [{"key": "black_king_bar", "name": "Black King Bar", "timing": "~20 мин", "reason": "коротко против кого именно"}]}\n'
        "В items дай 3-4 главных ситуативных предмета СТРОГО в порядке покупки с точными ключами Dota 2 "
        "(например: bottle, magic_wand, black_king_bar, manta, orchid, bloodthorn, sheepstick, shivas_guard, "
        "lotus_orb, force_staff, glimmer_cape, spirit_vessel, skadi, monkey_king_bar, nullifier, mage_slayer, "
        "pipe, crimson_guard, blade_mail, eul, wind_waker, sphere, blink, aghanims_shard, ultimate_scepter, silver_edge, assault, halberd). "
        "Не предлагай предметы, которые уже собраны."
    )
    parts = [
        f"Режим: {'драфт' if mode == 'draft' else 'матч в реальном времени'}",
        f"Мой герой: {hero_name or 'ещё не выбран'} ({POS_NAMES.get(pos, f'pos {pos}')})",
        f"Союзники: {', '.join(allies) if allies else 'пока пусто'}",
        f"Враги: {', '.join(enemies) if enemies else 'пока пусто'}",
    ]
    if owned:
        parts.append(f"Уже собрано у меня: {', '.join(owned)}")
    if isinstance(clock, (int, float)) and clock >= 0:
        parts.append(f"Время матча: {int(clock // 60)}:{int(clock % 60):02d}")
    if isinstance(gold, int):
        parts.append(f"Золото сейчас: {gold}")
    if counter_hints:
        hints_txt = "; ".join(f"{h['key']} ({h['name']}): {h['reason']}" for h in counter_hints[:4])
        parts.append(f"Подсказки контр-движка по врагам: {hints_txt}")
    if defense_info:
        bp = defense_info.get("bkb_pierce") or []
        if bp:
            parts.append("Пробивают BKB: " + ", ".join(f"{x['hero_name']} ({x['ability_name']})" for x in bp[:4]))
        lv = defense_info.get("linken_verdict") or {}
        if lv.get("label"):
            parts.append(f"Оценка Linken's Sphere: {lv['label']} — {lv.get('detail', '')}")
        tb = defense_info.get("tree_breakers") or []
        if defense_info.get("is_monkey_king") and tb:
            parts.append("Ломают деревья против Monkey King: " + ", ".join(x["hero_name"] for x in tb[:4]))
        mp = defense_info.get("mid_plan")
        if mp:
            parts.append(f"Оппонент 1х1 на линии: {mp['opp_name']} ({mp['matchup_label']}). Дай чёткую раскачку 1–6 и план 0–10 мин против него.")
    return sys_msg, "\n".join(parts)


def _call_openai_compat(url: str, key: str, model: str, sys_msg: str, user_msg: str, extra_headers: dict | None = None) -> str:
    headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json", **(extra_headers or {})}
    payload = {
        "model": model,
        "temperature": 0.35,
        "max_tokens": 700,
        "messages": [
            {"role": "system", "content": sys_msg},
            {"role": "user", "content": user_msg},
        ],
    }
    with httpx.Client(timeout=httpx.Timeout(18.0, connect=6.0)) as http:
        r = http.post(url, headers=headers, json=payload)
        if r.status_code >= 400:
            raise RuntimeError(_friendly_api_error(r.status_code, r.text))
        data = r.json()
        return str(data["choices"][0]["message"]["content"])


_DISCOVERED_GEMINI_MODEL: str | None = None


def _friendly_api_error(status_code: int, body: str) -> str:
    low = body.lower()
    if "user location is not supported" in low or "location is not supported" in low:
        return "Google Gemini недоступен в твоём регионе без VPN — переключись на бесплатный Groq или включи VPN"
    if status_code == 429 or "resource_exhausted" in low or "quota" in low:
        return "Исчерпан временный лимит бесплатного тарифа (429) — попробуй через 30 сек"
    if status_code in (401, 403) or "api_key_invalid" in low or "api key not valid" in low:
        return "Ключ не принят сервером (проверь ключ в Настройках → ИИ-коуч)"
    if status_code == 408 or "timed out" in low or "timeout" in low:
        return "Сервер ИИ слишком долго отвечал (таймаут) — попробуй ещё раз"
    try:
        j = json.loads(body)
        msg = (j.get("error") or {}).get("message") if isinstance(j, dict) else None
        if msg:
            return f"HTTP {status_code}: {str(msg)[:150]}"
    except ValueError:
        pass
    return f"HTTP {status_code}: {body[:140]}"


def _discover_gemini_model(http: httpx.Client, key: str) -> str | None:
    """Query Google AI Studio's /v1beta/models once to find a live free Flash model if defaults fail."""
    global _DISCOVERED_GEMINI_MODEL
    if _DISCOVERED_GEMINI_MODEL:
        return _DISCOVERED_GEMINI_MODEL
    try:
        r = http.get(f"https://generativelanguage.googleapis.com/v1beta/models?key={key}")
        if r.status_code >= 400:
            return None
        models = r.json().get("models") or []
    except Exception:  # noqa: BLE001
        return None
    candidates: list[str] = []
    for m in models:
        if not isinstance(m, dict):
            continue
        methods = m.get("supportedGenerationMethods") or []
        if "generateContent" not in methods:
            continue
        name = str(m.get("name") or "").removeprefix("models/")
        low = name.lower()
        # Skip retired 2.0/2.5 generations and non-text media models
        if (
            "flash" in low
            and "2.0" not in low
            and "2.5" not in low
            and "omni" not in low
            and "image" not in low
            and "audio" not in low
            and "tts" not in low
            and "live" not in low
            and "embedding" not in low
        ):
            candidates.append(name)
    if not candidates:
        return None

    # Prefer fast stable flash-lite first, then stable flash, then previews
    def _rank(n: str) -> tuple[int, int, str]:
        is_preview = 1 if ("preview" in n or "exp" in n) else 0
        is_non_lite = 0 if "lite" in n else 1
        return (is_preview, is_non_lite, n)

    candidates.sort(key=lambda n: (_rank(n)[0], _rank(n)[1]))
    best_tier = (_rank(candidates[0])[0], _rank(candidates[0])[1])
    same_tier = [c for c in candidates if (_rank(c)[0], _rank(c)[1]) == best_tier]
    _DISCOVERED_GEMINI_MODEL = sorted(same_tier)[-1]
    return _DISCOVERED_GEMINI_MODEL


def _call_gemini_once(http: httpx.Client, key: str, model: str, sys_msg: str, user_msg: str) -> tuple[int, str, str]:
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}"
    gen_cfg: dict[str, Any] = {
        "temperature": 0.35,
        "maxOutputTokens": 900,
        "responseMimeType": "application/json",
    }
    # Disable thinking budget so Flash responds in ~1-3s instead of burning 20s thinking
    if any(tag in model for tag in ("2.5", "3.0", "3.1", "flash")):
        gen_cfg["thinkingConfig"] = {"thinkingBudget": 0}
    payload = {
        "systemInstruction": {"parts": [{"text": sys_msg}]},
        "contents": [{"role": "user", "parts": [{"text": user_msg}]}],
        "generationConfig": gen_cfg,
    }
    try:
        r = http.post(url, json=payload)
    except httpx.TimeoutException:
        return 408, "", "Request timed out"
    # Retry cleanly without thinkingConfig on any HTTP 400 (Google returns generic INVALID_ARGUMENT without naming the field)
    if r.status_code == 400 and "thinkingConfig" in gen_cfg and "location is not supported" not in r.text.lower():
        gen_cfg.pop("thinkingConfig", None)
        try:
            r = http.post(url, json=payload)
        except httpx.TimeoutException:
            return 408, "", "Request timed out"
    if r.status_code >= 400:
        return r.status_code, "", r.text
    data = r.json()
    parts = (((data.get("candidates") or [{}])[0].get("content") or {}).get("parts") or [])
    text = "".join(str(p.get("text") or "") for p in parts if isinstance(p, dict) and not p.get("thought"))
    return r.status_code, text, ""


def _call_gemini(key: str, model: str, sys_msg: str, user_msg: str) -> tuple[str, str]:
    """Call Google Gemini with automatic fallback across live Flash models & dynamic discovery."""
    fallbacks = list(PROVIDERS["gemini"].get("fallback_models") or [])
    order: list[str] = []
    for m in [model, _DISCOVERED_GEMINI_MODEL, *fallbacks]:
        if m and m not in order:
            order.append(m)

    first_err: tuple[int, str] | None = None
    had_retryable = False
    with httpx.Client(timeout=httpx.Timeout(16.0, connect=6.0)) as http:
        for m in order:
            code, text, err_body = _call_gemini_once(http, key, m, sys_msg, user_msg)
            if code < 400 and text.strip():
                return text, m
            if first_err is None:
                first_err = (code, err_body)
            low = err_body.lower()
            # Fatal auth/region errors won't be fixed by switching models
            if code in (401, 403) or "location is not supported" in low or "api_key_invalid" in low:
                raise RuntimeError(_friendly_api_error(code, err_body))
            if code in (400, 404, 408, 429, 500, 503):
                had_retryable = True
                continue
        if had_retryable:
            disc = _discover_gemini_model(http, key)
            if disc and disc not in order:
                code, text, err_body = _call_gemini_once(http, key, disc, sys_msg, user_msg)
                if code < 400 and text.strip():
                    return text, disc
                first_err = (code, err_body)
    code, body = first_err or (500, "пустой ответ модели")
    raise RuntimeError(_friendly_api_error(code, body))


def coach(
    *,
    hero_id: int | None,
    pos: int = 1,
    allies: list[int] | None = None,
    enemies: list[int] | None = None,
    owned: list[str] | None = None,
    clock: float | None = None,
    gold: int | None = None,
    mode: str = "game",
    force: bool = False,
    lane_opp: int | None = None,
) -> dict[str, Any]:
    allies = list(allies or [])
    enemies = list(enemies or [])
    owned = list(owned or [])

    pref = os.getenv("AI_PROVIDER", "auto").strip().lower()
    chain = _provider_chain(pref)
    local_res = _local_coach(
        hero_id=hero_id, pos=pos, allies=allies, enemies=enemies, owned=owned, clock=clock, mode=mode, lane_opp=lane_opp
    )
    if not chain or os.environ.get("DRAFTER_NO_NET") == "1":
        return local_res

    cache_key = (
        tuple(chain),
        os.getenv("AI_MODEL", "").strip(),
        mode,
        hero_id,
        pos,
        lane_opp,
        tuple(sorted(allies)),
        tuple(sorted(enemies)),
        tuple(sorted(owned)),
    )
    if not force:
        cached = _COACH_CACHE.get(cache_key)
        if cached and time.monotonic() - cached[0] < _CACHE_TTL:
            return cached[1]

    by_id = constants.hero_by_id()
    hero_name = str(by_id[hero_id]["name"]) if hero_id and hero_id in by_id else None
    def_info = defense.analyze(hero_id=hero_id, enemies=enemies, pos=pos, lane_opp=lane_opp) if enemies else None
    sys_msg, user_msg = _build_prompt(
        hero_name=hero_name,
        pos=pos,
        allies=_hero_names(allies),
        enemies=_hero_names(enemies),
        owned=owned,
        clock=clock,
        gold=gold,
        mode=mode,
        counter_hints=local_res.get("items") or [],
        defense_info=def_info,
    )
    custom_model = os.getenv("AI_MODEL", "").strip()
    errors: list[str] = []

    for active in chain:
        key = _key_for(active)
        meta = PROVIDERS[active]
        model = custom_model or str(meta["default_model"])
        try:
            if active == "gemini":
                raw, model = _call_gemini(key, model, sys_msg, user_msg)
            else:
                extra = (
                    {"HTTP-Referer": "https://github.com/kuzak018-arch/ddddq", "X-Title": "Dota Drafter"}
                    if active == "openrouter"
                    else None
                )
                raw = _call_openai_compat(str(meta["url"]), key, model, sys_msg, user_msg, extra)
            parsed = _extract_json(raw)
            if not parsed:
                raise ValueError("LLM вернула не JSON")
            items = _validate_items(parsed.get("items") or []) or local_res["items"]
            plan_raw = parsed.get("plan") or []
            plan = [str(x).strip() for x in plan_raw if str(x).strip()][:4] or local_res["plan"]
            summary = str(parsed.get("summary") or "").strip() or local_res["summary"]
            result = {
                "provider": active,
                "model": model,
                "summary": summary,
                "plan": plan,
                "items": items,
                "cloud_hint": None,
            }
            _COACH_CACHE[cache_key] = (time.monotonic(), result)
            return result
        except Exception as e:  # noqa: BLE001
            errors.append(f"{active}: {str(e)[:140]}")

    return {
        **local_res,
        "fallback_error": " · ".join(errors) if errors else None,
    }


def test_connection() -> dict:
    """Quick connectivity check for the configured cloud AI provider."""
    st = status()
    active = st["active"]
    if active == "local":
        return {"ok": True, "provider": "local", "message": "Работает встроенный движок (ключ не указан)."}
    key = _key_for(active)
    meta = PROVIDERS[active]
    model = os.getenv("AI_MODEL", "").strip() or str(meta["default_model"])
    try:
        if active == "gemini":
            _, model = _call_gemini(key, model, 'Reply with JSON: {"ok": true}', "ping")
        else:
            _call_openai_compat(str(meta["url"]), key, model, "Reply with OK.", "ping")
        return {"ok": True, "provider": active, "model": model, "message": f"Ключ работает ({active} · {model})!"}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "provider": active, "model": model, "message": f"Ошибка ключа: {str(e)[:200]}"}


# ---------- Post-match Replay AI Breakdown («Ты сделал → Надо было») -----------------------------

_MATCH_COACH_CACHE: dict[tuple, tuple[float, dict[str, Any]]] = {}


def _local_match_coach(d: dict[str, Any]) -> dict[str, Any]:
    """Deterministic post-match replay critique from parsed OpenDota facts (works offline)."""
    mistakes: list[dict[str, str]] = []
    pos = d.get("pos") or 1
    is_core = pos <= 3
    hname = d.get("hero_name") or "герой"

    # 1. Late boots
    bmin = d.get("boots_min")
    if is_core and bmin is not None and bmin >= 7.5:
        mistakes.append({
            "time": d.get("boots_mmss") or f"{int(bmin)}:00",
            "what_happened": f"Первый сапог куплен только на {d.get('boots_mmss')} — ты слишком долго бегал медленнее оппонента.",
            "how_to_play": "На коре/мидере вези Boots of Speed к 3:30–4:30 до жадных слотов, иначе легко отдавать киллы на линии и рунах.",
        })

    # 2. Early deaths / lane gap
    early_d = [x for x in (d.get("deaths_log") or []) if x["t"] < 600]
    opp = d.get("lane_opp")
    if len(early_d) >= 2:
        who = ", ".join(f"{x['mmss']} ({x['killer']})" for x in early_d[:3])
        opp_txt = f" К 10-й минуте {d.get('progression', {}).get('10m', {}).get('lh', '?')} LH против {opp['lh10']} у {opp['name']}." if opp and opp.get("lh10") is not None else ""
        mistakes.append({
            "time": early_d[0]["mmss"],
            "what_happened": f"{len(early_d)} смерти до 10-й минуты: {who}.{opp_txt}",
            "how_to_play": "После 1-й смерти не торгуйся 1х1 на линии: подтягивай пачку крип-агро, толкай её спеллами и забирай ближний кемп в лесу.",
        })

    # 3. Unused BKB deaths or Linken's opportunity
    bkb_unused = d.get("bkb_unused_deaths") or []
    def_info = d.get("defense") or {}
    if bkb_unused:
        mistakes.append({
            "time": bkb_unused[0],
            "what_happened": f"Умер с готовым BKB, не нажав его (в драках на {', '.join(bkb_unused[:3])}; всего нажатий BKB: {d.get('bkb_uses', 0)}).",
            "how_to_play": "Против прыжков из тумана не светись первым — заходи в драку вторым темпом или собирай Linken's Sphere против BKB-пирс инициации.",
        })
    elif def_info.get("bkb_pierce") and def_info.get("linken_verdict") == "Линка имба":
        major_keys = {m["key"] for m in d.get("major_items") or []}
        if "sphere" not in major_keys and (d.get("deaths") or 0) >= 5:
            mistakes.append({
                "time": "20:00",
                "what_happened": f"Против {', '.join(def_info['bkb_pierce'][:2])} (пробивают BKB) ты не собрал Linken's Sphere, хотя сбивов у врагов почти не было ({def_info.get('linken_count', 0)}).",
                "how_to_play": "Сначала проверяй, кто пробивает BKB и сколько скиллов сбивают Линку — в такой драфт Linken's выключает вражеского инициатора.",
            })

    # 4. Farm stalls or long item gap
    if d.get("lh_stalls"):
        mistakes.append({
            "time": d["lh_stalls"][0].split("–")[0] + ":00",
            "what_happened": f"Простой по фарму: {', '.join(d['lh_stalls'][:2])}.",
            "how_to_play": "Не стой в ожидании драки без крипов: каждый раз между стычками забирай пачку на безопасной линии или кемп по пути.",
        })
    elif is_core and (d.get("item_gap_min") or 0) >= 9.0:
        mistakes.append({
            "time": "22:00",
            "what_happened": f"Дыра по темпу: {d['item_gap_min']:.0f} мин без нового крупного слота (на смертях потеряно ~{d.get('gold_lost_deaths', 0)} золота).",
            "how_to_play": "Не сливай золото на лишние смерти и ранние байбеки — довези ключевой защитный слот и только потом принимай драку.",
        })

    # 5. Free wards / excessive deaths
    if (d.get("deaths") or 0) >= 7:
        top_k = ", ".join(f"{k} ×{n}" for k, n in (d.get("top_killers") or [])[:2])
        ward_note = " и 0 поставленных обсов" if d.get("obs_placed") == 0 else ""
        mistakes.append({
            "time": (d.get("deaths_log") or [{}])[-1].get("mmss") or "25:00",
            "what_happened": f"{d['deaths']} смертей за игру{ward_note}" + (f" (чаще всего убивали: {top_k})." if top_k else "."),
            "how_to_play": "Поставь цель ≤5 смертей: если главных инициаторов врага нет на миникарте — уходи с открытой линии и ставь себе бесплатный обс на вход в лес.",
        })

    if not mistakes:
        mistakes.append({
            "time": "10:00",
            "what_happened": f"Грубых системных провалов по цифрам не видно ({d.get('kda')}, {d.get('gpm')} GPM).",
            "how_to_play": "Держи темп по строениям и Рошану после выигранных драк, чтобы закрывать игру на пике силы.",
        })

    outcome = "Победа" if d.get("win") else "Поражение" if d.get("win") is False else "Матч"
    summary = (
        f"{outcome} на {hname} ({d.get('kda')} · {d.get('gpm')} GPM · {d.get('duration_min')} мин). "
        + (f"На смертях потеряно {d['gold_lost_deaths']} золота." if d.get("gold_lost_deaths") else "Ключевые моменты разобраны по логу реплея.")
    )
    next_rule = (
        "Правило на следующую игру: сапог до 4:30, ≤5 смертей и проверка Tab перед каждым защитным слотом."
        if is_core
        else "Правило на следующую игру: первый сейв-слот (Force/Glimmer) до 20-й минуты и ≤6 смертей."
    )

    facts = []
    if d.get("boots_mmss"):
        facts.append(f"Сапог: {d['boots_mmss']}")
    if d.get("gold_lost_deaths"):
        facts.append(f"Потеряно смертями: -{d['gold_lost_deaths']}g")
    if d.get("bkb_min") is not None:
        facts.append(f"BKB: {int(d['bkb_min'])}м · нажато {d.get('bkb_uses', 0)}×")
    if d.get("obs_placed") is not None:
        facts.append(f"Варды: {d['obs_placed']} обс / {d.get('sen_placed', 0)} сент")
    if d.get("top_killers"):
        facts.append("Убивал: " + ", ".join(f"{k} ×{n}" for k, n in d["top_killers"][:2]))

    return {
        "provider": "local",
        "model": "Локальный разбор реплея",
        "parsed": bool(d.get("parsed")),
        "summary": summary,
        "mistakes": mistakes[:4],
        "next_game_rule": next_rule,
        "facts": facts,
        "cloud_hint": "Подключи бесплатный ключ Groq или Google AI Studio в Настройках → ИИ-коуч для глубокого AI-разбора реплея.",
    }


def coach_match(match_id: int, hero_id: int, force: bool = False) -> dict[str, Any]:
    """Post-match AI replay breakdown for one player («Ты сделал → Надо было»)."""
    from . import ruin, ruin_detail

    raw = ruin.fetch(match_id, refresh=False)
    analysis = ruin.analyze(raw)
    od = raw.get("opendota") or {}
    digest = ruin_detail.player_replay_digest(od, analysis.get("players") or [], hero_id)
    if not digest:
        raise ValueError("Игрок с таким героем не найден в этом матче")

    local_res = _local_match_coach(digest)
    pref = os.getenv("AI_PROVIDER", "auto").strip().lower()
    chain = _provider_chain(pref)
    if not chain or os.environ.get("DRAFTER_NO_NET") == "1":
        return local_res

    cache_key = (match_id, hero_id, tuple(chain), os.getenv("AI_MODEL", "").strip(), bool(digest.get("parsed")))
    if not force:
        cached = _MATCH_COACH_CACHE.get(cache_key)
        if cached and time.monotonic() - cached[0] < 600.0:
            return cached[1]

    sys_msg = (
        "Ты жёсткий, конкретный Immortal-тренер по Dota 2 (патч 7.42a). "
        "Тебе дан точный JSON-лог разобранного реплея одного игрока (тайминги сапога, раскачка, смерти с убийцами, "
        "нажатия BKB, реальные слоты врагов — НИКОГДА не выдумывай предметы, которых нет в enemy_builds!). "
        "Пиши коротко, без воды, на русском языке, в формате «Ты сделал → Надо было». "
        "Верни СТРОГО валидный JSON без markdown:\n"
        '{"summary": "1-2 предложения с главным диагнозом этой игры", '
        '"mistakes": [{"time": "4:35", "what_happened": "что конкретно игрок сделал не так", "how_to_play": "что надо было сделать вместо этого"}], '
        '"next_game_rule": "1 конкретное правило на следующую игру"}'
    )
    user_msg = json.dumps(digest, ensure_ascii=False)
    custom_model = os.getenv("AI_MODEL", "").strip()
    errors: list[str] = []

    for active in chain:
        key = _key_for(active)
        meta = PROVIDERS[active]
        model = custom_model or str(meta["default_model"])
        try:
            if active == "gemini":
                raw_txt, model = _call_gemini(key, model, sys_msg, user_msg)
            else:
                extra = (
                    {"HTTP-Referer": "https://github.com/kuzak018-arch/ddddq", "X-Title": "Dota Drafter"}
                    if active == "openrouter"
                    else None
                )
                raw_txt = _call_openai_compat(str(meta["url"]), key, model, sys_msg, user_msg, extra)
            parsed = _extract_json(raw_txt)
            if not parsed:
                raise ValueError("LLM вернула не JSON")
            raw_m = parsed.get("mistakes") or []
            clean_m = [
                {
                    "time": str(x.get("time") or "—")[:12],
                    "what_happened": str(x.get("what_happened") or "").strip()[:260],
                    "how_to_play": str(x.get("how_to_play") or "").strip()[:260],
                }
                for x in raw_m
                if isinstance(x, dict) and (x.get("what_happened") or x.get("how_to_play"))
            ][:4]
            result = {
                "provider": active,
                "model": model,
                "parsed": bool(digest.get("parsed")),
                "summary": str(parsed.get("summary") or "").strip() or local_res["summary"],
                "mistakes": clean_m or local_res["mistakes"],
                "next_game_rule": str(parsed.get("next_game_rule") or "").strip() or local_res["next_game_rule"],
                "facts": local_res["facts"],
                "cloud_hint": None,
            }
            _MATCH_COACH_CACHE[cache_key] = (time.monotonic(), result)
            return result
        except Exception as e:  # noqa: BLE001
            errors.append(f"{active}: {str(e)[:140]}")

    return {
        **local_res,
        "fallback_error": " · ".join(errors) if errors else None,
    }
