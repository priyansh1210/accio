"""Diet and allergen rules. Every path that can lead to an order must use these."""

import re

# Which veg_type values each diet may eat. Jain also needs the dish's jain_friendly flag.
DIETS = {
    "veg": {"veg"},
    "eggetarian": {"veg", "egg"},
    "jain": {"veg"},
    "nonveg": {"veg", "egg", "nonveg"},
}

# The only allergens the dataset records.
ALLERGENS = frozenset({"dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"})

# Words people type, mapped to what the dataset calls them.
# "nut" is ambiguous, so it blocks both kinds.
ALIASES = {
    "groundnut": {"peanut"},
    "nut": {"peanut", "tree_nut"},
    "almond": {"tree_nut"},
    "cashew": {"tree_nut"},
    "hazelnut": {"tree_nut"},
    "pistachio": {"tree_nut"},
    "walnut": {"tree_nut"},
    "butter": {"dairy"},
    "buttermilk": {"dairy"},
    "casein": {"dairy"},
    "cheese": {"dairy"},
    "cream": {"dairy"},
    "curd": {"dairy"},
    "dahi": {"dairy"},
    "ghee": {"dairy"},
    "lactose": {"dairy"},
    "milk": {"dairy"},
    "paneer": {"dairy"},
    "whey": {"dairy"},
    "yoghurt": {"dairy"},
    "yogurt": {"dairy"},
    "maida": {"gluten"},
    "wheat": {"gluten"},
    "soya": {"soy"},
    "tofu": {"soy"},
    "crab": {"shellfish"},
    "lobster": {"shellfish"},
    "prawn": {"shellfish"},
    "seafood": {"shellfish"},
    "shrimp": {"shellfish"},
}

# What people write when they have no allergies.
NOTHING = {"none", "no", "nil", "na", "n a", "nothing", "no allergy", "no allergies"}


def _lookup(name: str) -> set[str]:
    """Dataset allergens for one name, ignoring a plural s. Empty if we do not know it."""
    name = name.removesuffix("s")
    return {name} if name in ALLERGENS else ALIASES.get(name, set())


def normalise_allergens(entries: list[str]) -> tuple[set[str], set[str]]:
    """Return (tracked, untracked).

    tracked: dataset allergen names. untracked: entries we could not fully understand,
    so the caller can warn that no dish is verified for them. "coconut milk" is in both:
    we block dairy, and still warn about the coconut. "seafood" blocks shellfish and warns about
    fish, which the dataset does not record.
    """
    tracked: set[str] = set()
    untracked: set[str] = set()
    for entry in entries:
        words = re.findall(r"[^\W_]+", re.sub(r"sea[\s-]+food", "seafood", entry.lower()))
        if " ".join(words) in NOTHING:
            continue
        if "seafood" in words:
            untracked.add("fish")
        if whole := _lookup("_".join(words)):
            tracked |= whole
            continue
        matches = [_lookup(word) for word in words]
        tracked.update(*matches)
        if not all(matches):
            untracked.add(" ".join(words))
    return tracked, untracked


def violations(dish: dict, diet: str, allergens: set[str]) -> list[str]:
    """Return every reason this dish is unsafe for the user. An empty list means allowed.

    An unknown diet, or an allergen that is not a dataset name, raises ValueError:
    returning [] would mean "safe" when nothing was checked.
    """
    if diet not in DIETS:
        raise ValueError(f"unknown diet: {diet!r}")
    if unknown := allergens - ALLERGENS:
        raise ValueError(f"not dataset allergens: {sorted(unknown)}")

    name = dish["name"]
    reasons = []
    if dish["veg_type"] not in DIETS[diet]:
        reasons.append(f"{name} is {dish['veg_type']}, which does not fit a {diet} diet")
    elif diet == "jain" and not dish["jain_friendly"]:
        reasons.append(f"{name} is not Jain-friendly")
    for allergen in sorted(allergens.intersection(dish["allergens"])):
        reasons.append(f"{name} contains {allergen}, which you are allergic to")
    return reasons
