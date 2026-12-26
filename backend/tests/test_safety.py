import json
from pathlib import Path

import pytest

from app.safety import ALIASES, ALLERGENS, normalise_allergens, violations

DISHES = json.loads((Path(__file__).parents[1] / "data" / "dishes.json").read_text(encoding="utf-8"))


def dish(veg_type="veg", jain=False, allergens=()):
    return {"name": "Test Dish", "veg_type": veg_type, "jain_friendly": jain, "allergens": list(allergens)}


@pytest.mark.parametrize(
    "diet, veg, egg, nonveg",
    [
        ("veg", True, False, False),
        ("eggetarian", True, True, False),
        ("jain", False, False, False),
        ("nonveg", True, True, True),
    ],
)
def test_diet_table(diet, veg, egg, nonveg):
    allowed = [violations(dish(t), diet, set()) == [] for t in ("veg", "egg", "nonveg")]
    assert allowed == [veg, egg, nonveg]


def test_jain_needs_both_veg_and_jain_friendly():
    assert violations(dish("veg", jain=True), "jain", set()) == []
    assert violations(dish("veg", jain=False), "jain", set())
    # A wrong flag in the data must not let meat through.
    assert violations(dish("nonveg", jain=True), "jain", set())


# Expected counts come from profiling the dataset separately, not from this code.
@pytest.mark.parametrize("diet, count", [("veg", 2032), ("eggetarian", 2225), ("jain", 768), ("nonveg", 3000)])
def test_diet_counts_on_real_menu(diet, count):
    assert sum(violations(d, diet, set()) == [] for d in DISHES) == count


def test_unknown_diet_is_an_error_not_a_pass():
    with pytest.raises(ValueError):
        violations(dish(), "vegan", set())


def test_unnormalised_allergen_is_an_error_not_a_pass():
    with pytest.raises(ValueError):
        violations(dish(allergens=["peanut"]), "veg", {"Peanuts"})


def test_allergen_is_blocked_and_named():
    reasons = violations(dish(allergens=["gluten", "dairy"]), "nonveg", {"gluten"})
    assert len(reasons) == 1
    assert "gluten" in reasons[0]


def test_every_problem_is_reported():
    reasons = violations(dish("nonveg", allergens=["peanut", "soy"]), "veg", {"peanut", "soy"})
    assert len(reasons) == 3


def test_other_peoples_allergens_do_not_block():
    assert violations(dish(allergens=["dairy"]), "veg", {"peanut"}) == []


@pytest.mark.parametrize(
    "typed, expected",
    [
        ("peanut", {"peanut"}),
        ("Peanuts", {"peanut"}),
        ("  PEANUTS ", {"peanut"}),
        ("tree nuts", {"tree_nut"}),
        ("tree-nut", {"tree_nut"}),
        ("eggs", {"egg"}),
        ("prawns", {"shellfish"}),
        ("walnuts", {"tree_nut"}),
        ("paneer", {"dairy"}),
        ("nuts", {"peanut", "tree_nut"}),
        ("yogurt", {"dairy"}),
        ("dahi", {"dairy"}),
        ("Cream", {"dairy"}),
        ("whey", {"dairy"}),
    ],
)
def test_typed_allergens_match_the_dataset(typed, expected):
    assert normalise_allergens([typed]) == (expected, set())


def test_aliases_only_point_at_dataset_allergens():
    in_data = {a for d in DISHES for a in d["allergens"]}
    assert ALLERGENS == in_data
    assert set().union(*ALIASES.values()) <= ALLERGENS


def test_untracked_allergen_is_returned_never_dropped():
    assert normalise_allergens(["Sesame", "peanuts"]) == ({"peanut"}, {"sesame"})


@pytest.mark.parametrize(
    "typed, tracked, untracked",
    [
        ("peanuts, dairy", {"peanut", "dairy"}, set()),
        ("soy/eggs", {"soy", "egg"}, set()),
        ("cashew nuts", {"tree_nut", "peanut"}, set()),
        ("peanut allergy", {"peanut"}, {"peanut allergy"}),
        ("coconut milk", {"dairy"}, {"coconut milk"}),
        ("sesame and mustard", set(), {"sesame and mustard"}),
        # The dataset records shellfish but not fish, so seafood is only half checked.
        ("seafood", {"shellfish"}, {"fish"}),
        ("Sea Food", {"shellfish"}, {"fish"}),
        ("sea-food, prawns", {"shellfish"}, {"fish"}),
        ("no peanuts", {"peanut"}, {"no peanuts"}),
    ],
)
def test_phrases_block_every_word_we_know(typed, tracked, untracked):
    assert normalise_allergens([typed]) == (tracked, untracked)


def test_blank_entries_are_ignored():
    assert normalise_allergens(["", "   ", " , "]) == (set(), set())


@pytest.mark.parametrize("typed", ["none", "None.", "no", "nil", "N/A", "NA", "nothing", "no allergies"])
def test_saying_there_is_none_is_not_an_allergy(typed):
    assert normalise_allergens([typed]) == (set(), set())
    assert normalise_allergens([typed, "egg"]) == ({"egg"}, set())
