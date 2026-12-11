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
from typing import Any

import httpx

from . import config
from .builds import counter as counter_mod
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
        "default_model": "gemini-2.5-flash",
        "fallback_models": ["gemini-2.5-flash-lite", "gemini-flash-latest"],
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


def _local_coach(
    *,
    hero_id: int | None,
    pos: int,
    allies: list[int],
    enemies: list[int],
    owned: list[str],
    clock: float | None,
    mode: str,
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

    plan: list[str] = []
    if enemies:
        # Summarize concrete enemy threats
        magic_cnt = sum(1 for e in enemies if "Nuker" in (by_id.get(e, {}).get("roles") or []))
        disabler_cnt = sum(1 for e in enemies if "Disabler" in (by_id.get(e, {}).get("roles") or []))
        escape_cnt = sum(1 for e in enemies if "Escape" in (by_id.get(e, {}).get("roles") or []))
        if disabler_cnt >= 3:
            plan.append("Контроль врага: много дизейблов — не выходи первым без BKB / Lotus или вижена.")
        elif magic_cnt >= 3:
            plan.append("Урон врага: много магии — ранний Mage Slayer / Pipe / BKB резко сломают их прокаст.")
        else:
            plan.append(f"Фокус линии и мидгейма: играй от вижена против {', '.join(enemy_names[:3])}.")
        if escape_cnt >= 2:
            plan.append("Мобильность: у врагов есть эскейпы — без сайленса/хекса (Orchid, Atos, Hex) килы будут уходить.")
        if items:
            plan.append(f"Ключевой слот: сначала закрой {items[0]['name']} — это сильнее всего ломает вражеский пик.")
    else:
        plan.append("Добавь вражеских героев в драфт — разберу угрозы и подберу ситуативную сборку.")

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
) -> tuple[str, str]:
    sys_msg = (
        "Ты сильный Immortal-тренер по Dota 2 (актуальный патч 7.42a, есть герой Bex & Bogg, "
        "удалены Eternal Shroud, Javelin, Khanda, Helm of the Overlord, Wraith Pact — НИКОГДА не советуй удалённые предметы). "
        "Отвечай СТРОГО валидным JSON без лишнего текста на русском языке:\n"
        '{"summary": "1-2 коротких предложения о сути матчапа", '
        '"plan": ["Линия: ...", "Драки: ...", "Пик силы: ..."], '
        '"items": [{"key": "black_king_bar", "name": "Black King Bar", "timing": "~20 мин", "reason": "коротко почему против этих врагов"}]}\n'
        "В items дай 3-4 главных ситуативных предмета СТРОГО в порядке покупки с точными ключами Dota 2 "
        "(например: bottle, magic_wand, black_king_bar, manta, orchid, bloodthorn, sheepstick, shivas_guard, "
        "lotus_orb, force_staff, glimmer_cape, spirit_vessel, skadi, monkey_king_bar, nullifier, mage_slayer, "
        "pipe, crimson_guard, blade_mail, eul, wind_waker, sphere, blink, aghanims_shard, ultimate_scepter, silver_edge, assault, halberd)."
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
    return sys_msg, "\n".join(parts)


def _call_openai_compat(url: str, key: str, model: str, sys_msg: str, user_msg: str, extra_headers: dict | None = None) -> str:
    headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json", **(extra_headers or {})}
    payload = {
        "model": model,
        "temperature": 0.35,
        "max_tokens": 650,
        "messages": [
            {"role": "system", "content": sys_msg},
            {"role": "user", "content": user_msg},
        ],
    }
    with httpx.Client(timeout=20.0) as http:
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
    try:
        j = json.loads(body)
        msg = (j.get("error") or {}).get("message") if isinstance(j, dict) else None
        if msg:
            return f"HTTP {status_code}: {str(msg)[:150]}"
    except ValueError:
        pass
    return f"HTTP {status_code}: {body[:140]}"


def _discover_gemini_model(http: httpx.Client, key: str) -> str | None:
    """Query Google AI Studio's /v1beta/models once to find a live free Flash model if defaults 404."""
    global _DISCOVERED_GEMINI_MODEL
    if _DISCOVERED_GEMINI_MODEL:
        return _DISCOVERED_GEMINI_MODEL
    try:
        r = http.get(f"https://generativelanguage.googleapis.com/v1beta/models?key={key}")
        if r.status_code >= 400:
            return None
        models = r.json().get("models") or []
    except Exception:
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
        if "flash" in low and "image" not in low and "audio" not in low and "tts" not in low and "live" not in low and "embedding" not in low:
            candidates.append(name)
    if not candidates:
        return None
    # Prefer newest non-lite stable flash (e.g. gemini-2.5-flash, gemini-3-flash, etc.)
    def _rank(n: str) -> tuple[int, int, str]:
        is_preview = 1 if ("preview" in n or "exp" in n) else 0
        is_lite = 1 if "lite" in n else 0
        return (is_preview, is_lite, n)

    candidates.sort(key=lambda n: (_rank(n)[0], _rank(n)[1]))
    # Among same stability/tier, pick lexicographically highest version (2.5 > 2.0, 3.0 > 2.5)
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
    if "2.5" in model:
        gen_cfg["thinkingConfig"] = {"thinkingBudget": 0}
    payload = {
        "systemInstruction": {"parts": [{"text": sys_msg}]},
        "contents": [{"role": "user", "parts": [{"text": user_msg}]}],
        "generationConfig": gen_cfg,
    }
    r = http.post(url, json=payload)
    # Retry cleanly without thinkingConfig if a model rejects the field with HTTP 400
    if r.status_code == 400 and "thinkingConfig" in gen_cfg and "thinking" in r.text.lower():
        gen_cfg.pop("thinkingConfig", None)
        r = http.post(url, json=payload)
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
    had_404 = False
    with httpx.Client(timeout=20.0) as http:
        for m in order:
            code, text, err_body = _call_gemini_once(http, key, m, sys_msg, user_msg)
            if code < 400 and text.strip():
                return text, m
            if first_err is None:
                first_err = (code, err_body)
            if code == 404:
                had_404 = True
                continue
            # Fatal auth/region errors won't be fixed by switching models
            low = err_body.lower()
            if code in (401, 403) or "location is not supported" in low or "api_key_invalid" in low:
                raise RuntimeError(_friendly_api_error(code, err_body))
        if had_404:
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
) -> dict[str, Any]:
    allies = list(allies or [])
    enemies = list(enemies or [])
    owned = list(owned or [])

    pref = os.getenv("AI_PROVIDER", "auto").strip().lower()
    active = _resolve_provider(pref)
    local_res = _local_coach(hero_id=hero_id, pos=pos, allies=allies, enemies=enemies, owned=owned, clock=clock, mode=mode)
    if active == "local" or os.environ.get("DRAFTER_NO_NET") == "1":
        return local_res

    by_id = constants.hero_by_id()
    hero_name = str(by_id[hero_id]["name"]) if hero_id and hero_id in by_id else None
    sys_msg, user_msg = _build_prompt(
        hero_name=hero_name,
        pos=pos,
        allies=_hero_names(allies),
        enemies=_hero_names(enemies),
        owned=owned,
        clock=clock,
        gold=gold,
        mode=mode,
    )
    key = _key_for(active)
    custom_model = os.getenv("AI_MODEL", "").strip()
    meta = PROVIDERS[active]
    model = custom_model or str(meta["default_model"])

    try:
        if active == "gemini":
            raw, model = _call_gemini(key, model, sys_msg, user_msg)
        else:
            extra = {"HTTP-Referer": "https://github.com/kuzak018-arch/ddddq", "X-Title": "Dota Drafter"} if active == "openrouter" else None
            raw = _call_openai_compat(str(meta["url"]), key, model, sys_msg, user_msg, extra)
        parsed = _extract_json(raw)
        if not parsed:
            raise ValueError("LLM вернула не JSON")
        items = _validate_items(parsed.get("items") or []) or local_res["items"]
        plan_raw = parsed.get("plan") or []
        plan = [str(x).strip() for x in plan_raw if str(x).strip()][:4] or local_res["plan"]
        summary = str(parsed.get("summary") or "").strip() or local_res["summary"]
        return {
            "provider": active,
            "model": model,
            "summary": summary,
            "plan": plan,
            "items": items,
            "cloud_hint": None,
        }
    except Exception as e:
        return {
            **local_res,
            "fallback_error": f"{active}: {str(e)[:140]}",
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
            _, model = _call_gemini(key, model, "Reply with JSON: {\"ok\": true}", "ping")
        else:
            _call_openai_compat(str(meta["url"]), key, model, "Reply with OK.", "ping")
        return {"ok": True, "provider": active, "model": model, "message": f"Ключ работает ({active} · {model})!"}
    except Exception as e:
        return {"ok": False, "provider": active, "model": model, "message": f"Ошибка ключа: {str(e)[:200]}"}
