"""Draft coverage from Valve role levels, with OpenDota roles as an offline fallback."""

from ..data.abilities import ROLE_NAMES_ORDER


def tags(hero, valve, carry_share):
    valve = valve or {}
    valve_levels = {role: level for (role, _), level in zip(ROLE_NAMES_ORDER, valve.get("role_levels") or [])}
    levels = {role: 1 for role in hero.get("roles", [])} | valve_levels
    role_tags = {"Initiator": "initiation", "Durable": "frontline", "Pusher": "push", "Nuker": "burst"}
    result = {tag for role, tag in role_tags.items() if levels.get(role)}
    # Valve grades control 0–3. A minor slow alone should not cover a team's disable need.
    if levels.get("Disabler", 0) >= (2 if "Disabler" in valve_levels else 1):
        result.add("control")
    if "burst" in result or levels.get("Carry"):
        result.add("damage")
    if levels.get("Carry") and carry_share >= 0.65:
        result.add("farm")
    for ability in valve.get("abilities", []):
        if ability.get("ability_is_granted_by_shard") or ability.get("ability_is_granted_by_scepter"):
            continue
        values = {v.get("name") for v in ability.get("special_values", [])}
        unit_target = int(ability.get("behavior") or 0) & 8
        if ability.get("target_team") in (2, 3) and unit_target and "stun_duration" in values:
            result.add("control")
        if ability.get("target_team") not in (1, 3):
            continue
        if values & {"heal", "heal_amount", "health_restore", "damage_absorb", "heal_amplify"}:
            result.add("save")
    return result


def adjustment(candidate, allies, pos):
    if len(allies) < 2:
        return 0.0, ""
    covered = set().union(*allies)
    if "farm" in candidate and "farm" in covered:
        return -0.07, "ещё одному керри понадобится фарм"
    # Apply only the first matching priority. These small log-odds weights affect ordering alone.
    for tag, weight, reason in (
        ("control", 0.08 if pos >= 3 else 0.04, "даёт команде нужный контроль"),
        ("frontline", 0.06, "закрывает фронтлайн"),
        ("initiation", 0.05, "помогает начинать драки"),
        ("damage", 0.04, "добавляет недостающий урон"),
        ("push", 0.035, "помогает сносить башни"),
        ("save", 0.025, "помогает спасать союзников"),
    ):
        if tag in candidate and tag not in covered:
            return weight, reason
    return 0.0, ""
