from __future__ import annotations

import csv
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from app.medicine_kb import (
    MedicineKnowledgeBase,
    MedicineSuggestion,
    normalize_ingredient_key,
    suggest_ingredients_with_ai,
)

Status = Literal["red", "yellow", "green", "grey"]
ReasonSeverity = Literal["red", "yellow", "grey"]
CheckStatus = Literal["checked", "partly_checked", "not_checked"]
ReasonType = Literal[
    "interaction",
    "duplicate",
    "allergy",
    "contraindication",
    "food_alcohol",
    "unknown",
    "unconfirmed",
    "empty",
]
ContraindicationType = Literal[
    "kidney",
    "liver",
    "pregnancy",
    "breastfeeding",
    "age_group",
]
FoodAlcoholTriggerType = Literal["food", "alcohol"]

CONFIDENCE_THRESHOLD = 0.85

# Severity rank for overall status precedence: red > yellow > grey > green
SEVERITY_RANK: dict[Status, int] = {
    "green": 0,
    "grey": 1,
    "yellow": 2,
    "red": 3,
}

_NEGATION_PREFIX_RE = re.compile(
    r"^\s*(no\b|none\b|nil\b|normal\b|negative\b|not\b|healthy\b|n/a\b|no known\b)",
    re.IGNORECASE,
)

# Leading dosage-form prefixes commonly printed on Indian prescriptions
# (only stripped when followed by whitespace and a medicine name).
_FORM_PREFIX_RE = re.compile(
    r"^\s*(?:tab(?:let)?s?|cap(?:sule)?s?|syp|syrup|inj(?:ection)?)\.?\s+(?=\S)",
    re.IGNORECASE,
)

# Extract leading numeric strength (e.g. "650 mg" -> "650", "500mg" -> "500")
_STRENGTH_NUMBER_RE = re.compile(
    r"^\s*(\d+(?:\.\d+)?)\s*(?:mg|mcg|g|gm|ml|iu|%)?\b",
    re.IGNORECASE,
)


def strip_form_prefix(raw: str) -> str:
    """Strip leading dosage-form prefixes (Tab., Cap., Syp., Inj., Tablet, Capsule)."""
    cleaned = re.sub(r"\s+", " ", (raw or "").strip())
    while True:
        updated = _FORM_PREFIX_RE.sub("", cleaned, count=1).strip()
        if not updated or updated == cleaned:
            break
        cleaned = updated
    return cleaned


def normalize_name(raw: str) -> str:
    """Normalize a medicine or allergy string for deterministic lookup."""
    cleaned = raw.strip().lower()
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned


def parse_bool(value: str) -> bool:
    return value.strip().lower() == "true"


def _parse_optional_int(value: str | None) -> int | None:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    try:
        return int(cleaned)
    except ValueError:
        return None


def _note_matches_patterns(text: str, patterns: list[str]) -> bool:
    """Return True if text mentions any pattern and is not a negation like 'No known kidney condition'."""
    cleaned = text.strip().lower()
    if not cleaned:
        return False
    if _NEGATION_PREFIX_RE.search(cleaned):
        return False
    for pattern in patterns:
        p = pattern.strip().lower()
        if not p:
            continue
        # Guard against inline negations immediately before the keyword
        if re.search(rf"\b(no|not|without|no known)\s+(?:\w+\s+){{0,2}}{re.escape(p)}", cleaned):
            continue
        if p in cleaned:
            return True
    return False


@dataclass(frozen=True)
class BrandRule:
    brand: str
    ingredient: str
    source_link: str
    verified: bool


@dataclass(frozen=True)
class InteractionRule:
    ingredient_a: str
    ingredient_b: str
    severity: ReasonSeverity
    message: str
    source_link: str
    verified: bool
    severity_level: str = ""  # 'major' | 'moderate' | 'minor'
    data_source: str = ""
    last_updated: str = ""


@dataclass(frozen=True)
class AllergyGroupRule:
    ingredient: str
    allergy_group: str
    source_link: str
    verified: bool


@dataclass(frozen=True)
class ContraindicationRule:
    ingredient: str
    condition_type: ContraindicationType
    condition_match: str
    min_age: int | None
    max_age: int | None
    severity: ReasonSeverity
    message: str
    what_to_do: str
    is_example: bool
    source_link: str
    verified: bool


@dataclass(frozen=True)
class FoodAlcoholCautionRule:
    ingredient: str
    trigger_type: FoodAlcoholTriggerType
    trigger_label: str
    severity: ReasonSeverity
    message: str
    what_to_do: str
    is_example: bool
    source_link: str
    verified: bool


@dataclass(frozen=True)
class GenericAlternativeRule:
    brand_or_ingredient: str
    generic_name: str
    note: str
    is_example: bool
    source_link: str
    verified: bool


@dataclass(frozen=True)
class PatientContext:
    age: int | None = None
    kidney_notes: str = ""
    liver_notes: str = ""
    conditions: list[str] = field(default_factory=list)
    pregnant: bool | None = None
    breastfeeding: bool | None = None
    alcohol_use: bool | None = None


@dataclass(frozen=True)
class MedicineInputItem:
    name: str
    confirmed: bool = True
    confidence: float | None = None
    strength: str = ""


@dataclass(frozen=True)
class ResolvedMedicine:
    input_name: str
    ingredient: str | None
    known: bool
    confirmed: bool
    ingredients: list[str] = field(default_factory=list)
    check_status: CheckStatus = "not_checked"
    status_message: str = ""
    data_source: str = ""
    last_updated: str = ""


@dataclass(frozen=True)
class SafetyReason:
    type: ReasonType
    severity: ReasonSeverity
    title: str
    what: str
    why: str
    what_to_do: str
    medicines: list[str]
    source_link: str
    verified: bool
    is_example: bool = False
    severity_level: str = ""
    data_source: str = ""
    last_updated: str = ""


@dataclass(frozen=True)
class FoodAlcoholCautionItem:
    medicine: str
    ingredient: str
    trigger_type: FoodAlcoholTriggerType
    trigger_label: str
    severity: ReasonSeverity
    message: str
    what_to_do: str
    is_example: bool
    source_link: str
    verified: bool


@dataclass(frozen=True)
class GenericAlternativeItem:
    medicine: str
    generic_name: str
    note: str
    is_example: bool
    source_link: str
    verified: bool


@dataclass(frozen=True)
class SafetyCheckResult:
    status: Status
    message: str
    reasons: list[SafetyReason]
    resolved_medicines: list[ResolvedMedicine]
    food_alcohol_cautions: list[FoodAlcoholCautionItem] = field(default_factory=list)
    generic_alternatives: list[GenericAlternativeItem] = field(default_factory=list)
    checked_count: int = 0
    partly_checked_count: int = 0
    not_checked_count: int = 0
    coverage_summary: str = ""


_CONTRAINDICATION_TITLES: dict[ContraindicationType, str] = {
    "kidney": "Kidney caution",
    "liver": "Liver caution",
    "pregnancy": "Pregnancy caution",
    "breastfeeding": "Breastfeeding caution",
    "age_group": "Age group caution",
}


class SafetyRulesEngine:
    """Deterministic CSV-backed medication safety rules engine.

    Fixed rules decide every safety outcome. Unknown, empty, or unconfirmed
    medicines always return grey (or higher if a red/yellow risk is also found)
    and never return green.
    """

    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = data_dir or (Path(__file__).resolve().parent.parent / "data")
        self.brands: dict[str, BrandRule] = {}
        self.interactions: dict[tuple[str, str], InteractionRule] = {}
        self.allergy_groups: dict[str, list[AllergyGroupRule]] = {}
        self.contraindications: dict[str, list[ContraindicationRule]] = {}
        self.food_alcohol_cautions: dict[str, list[FoodAlcoholCautionRule]] = {}
        self.generic_alternatives: dict[str, GenericAlternativeRule] = {}
        self.known_ingredients: set[str] = set()
        self.ingredients_with_interaction_data: set[str] = set()
        self.kb = MedicineKnowledgeBase(self.data_dir / "medicine_kb.sqlite")
        self._load_kb_data()
        self._load_csv_data()

    def _load_kb_data(self) -> None:
        if not self.kb.available:
            return
        for canonical, info in self.kb.ingredients.items():
            self.known_ingredients.add(canonical)
            if info.has_interaction_data:
                self.ingredients_with_interaction_data.add(canonical)
        for pair, rec in self.kb.interactions.items():
            sev: ReasonSeverity = "red" if rec.ui_severity == "red" else "yellow"
            self.interactions[pair] = InteractionRule(
                ingredient_a=rec.ingredient_a,
                ingredient_b=rec.ingredient_b,
                severity=sev,
                message=rec.explanation,
                source_link=rec.source_link,
                verified=rec.verified,
                severity_level=rec.severity,
                data_source=rec.data_source,
                last_updated=rec.last_updated,
            )
            self.known_ingredients.add(rec.ingredient_a)
            self.known_ingredients.add(rec.ingredient_b)
            self.ingredients_with_interaction_data.add(rec.ingredient_a)
            self.ingredients_with_interaction_data.add(rec.ingredient_b)

    def _load_csv_data(self) -> None:
        brands_path = self.data_dir / "brands.csv"
        with brands_path.open("r", encoding="utf-8", newline="") as f:
            for row in csv.DictReader(f):
                brand_key = normalize_name(row["brand"])
                ingredient_key = normalize_name(row["ingredient"])
                if not brand_key or not ingredient_key:
                    continue
                self.brands[brand_key] = BrandRule(
                    brand=row["brand"].strip(),
                    ingredient=ingredient_key,
                    source_link=row.get("source_link", "").strip(),
                    verified=parse_bool(row.get("verified", "false")),
                )
                self.known_ingredients.add(ingredient_key)

        interactions_path = self.data_dir / "interactions.csv"
        with interactions_path.open("r", encoding="utf-8", newline="") as f:
            for row in csv.DictReader(f):
                a = normalize_name(row["ingredient_a"])
                b = normalize_name(row["ingredient_b"])
                if not a or not b:
                    continue
                pair = tuple(sorted((a, b)))
                sev_raw = normalize_name(row.get("severity", "red"))
                severity: ReasonSeverity = (
                    sev_raw if sev_raw in ("red", "yellow", "grey") else "red"
                )
                self.interactions[(pair[0], pair[1])] = InteractionRule(
                    ingredient_a=a,
                    ingredient_b=b,
                    severity=severity,
                    message=row.get("message", "").strip(),
                    source_link=row.get("source_link", "").strip(),
                    verified=parse_bool(row.get("verified", "false")),
                    severity_level="major" if severity == "red" else "moderate",
                    data_source="Paracetamol curated rules",
                    last_updated="",
                )
                self.known_ingredients.add(a)
                self.known_ingredients.add(b)
                self.ingredients_with_interaction_data.add(a)
                self.ingredients_with_interaction_data.add(b)

        allergy_path = self.data_dir / "allergy_groups.csv"
        with allergy_path.open("r", encoding="utf-8", newline="") as f:
            for row in csv.DictReader(f):
                ingredient = normalize_name(row["ingredient"])
                group = normalize_name(row["allergy_group"])
                if not ingredient or not group:
                    continue
                rule = AllergyGroupRule(
                    ingredient=ingredient,
                    allergy_group=group,
                    source_link=row.get("source_link", "").strip(),
                    verified=parse_bool(row.get("verified", "false")),
                )
                self.allergy_groups.setdefault(ingredient, []).append(rule)
                self.known_ingredients.add(ingredient)

        contraindications_path = self.data_dir / "contraindications.csv"
        if contraindications_path.exists():
            with contraindications_path.open("r", encoding="utf-8", newline="") as f:
                for row in csv.DictReader(f):
                    ingredient = normalize_name(row["ingredient"])
                    ctype_raw = normalize_name(row.get("condition_type", ""))
                    if not ingredient or ctype_raw not in (
                        "kidney",
                        "liver",
                        "pregnancy",
                        "breastfeeding",
                        "age_group",
                    ):
                        continue
                    sev_raw = normalize_name(row.get("severity", "yellow"))
                    severity = (
                        sev_raw if sev_raw in ("red", "yellow", "grey") else "yellow"
                    )
                    rule = ContraindicationRule(
                        ingredient=ingredient,
                        condition_type=ctype_raw,  # type: ignore[arg-type]
                        condition_match=row.get("condition_match", "").strip(),
                        min_age=_parse_optional_int(row.get("min_age")),
                        max_age=_parse_optional_int(row.get("max_age")),
                        severity=severity,  # type: ignore[arg-type]
                        message=row.get("message", "").strip(),
                        what_to_do=row.get("what_to_do", "").strip()
                        or "Speak with your doctor or pharmacist before taking this medicine.",
                        is_example=parse_bool(row.get("is_example", "true")),
                        source_link=row.get("source_link", "").strip(),
                        verified=parse_bool(row.get("verified", "false")),
                    )
                    self.contraindications.setdefault(ingredient, []).append(rule)
                    self.known_ingredients.add(ingredient)

        food_alcohol_path = self.data_dir / "food_alcohol_cautions.csv"
        if food_alcohol_path.exists():
            with food_alcohol_path.open("r", encoding="utf-8", newline="") as f:
                for row in csv.DictReader(f):
                    ingredient = normalize_name(row["ingredient"])
                    ttype_raw = normalize_name(row.get("trigger_type", "food"))
                    if not ingredient or ttype_raw not in ("food", "alcohol"):
                        continue
                    sev_raw = normalize_name(row.get("severity", "yellow"))
                    severity = (
                        sev_raw if sev_raw in ("red", "yellow", "grey") else "yellow"
                    )
                    rule = FoodAlcoholCautionRule(
                        ingredient=ingredient,
                        trigger_type=ttype_raw,  # type: ignore[arg-type]
                        trigger_label=row.get("trigger_label", "").strip() or ttype_raw.title(),
                        severity=severity,  # type: ignore[arg-type]
                        message=row.get("message", "").strip(),
                        what_to_do=row.get("what_to_do", "").strip()
                        or "Check with your doctor or pharmacist.",
                        is_example=parse_bool(row.get("is_example", "true")),
                        source_link=row.get("source_link", "").strip(),
                        verified=parse_bool(row.get("verified", "false")),
                    )
                    self.food_alcohol_cautions.setdefault(ingredient, []).append(rule)
                    self.known_ingredients.add(ingredient)

        generics_path = self.data_dir / "generic_alternatives.csv"
        if generics_path.exists():
            with generics_path.open("r", encoding="utf-8", newline="") as f:
                for row in csv.DictReader(f):
                    key = normalize_name(row["brand_or_ingredient"])
                    generic_name = normalize_name(row["generic_name"])
                    if not key or not generic_name:
                        continue
                    self.generic_alternatives[key] = GenericAlternativeRule(
                        brand_or_ingredient=key,
                        generic_name=generic_name,
                        note=row.get("note", "").strip(),
                        is_example=parse_bool(row.get("is_example", "true")),
                        source_link=row.get("source_link", "").strip(),
                        verified=parse_bool(row.get("verified", "false")),
                    )
                    self.known_ingredients.add(generic_name)

    def green_message(self) -> str:
        pair_count = len(self.interactions)
        return (
            f"No known problem found in our checked list of {pair_count} pairs. "
            "This is not a complete check."
        )

    def normalize_scanned_medicine_name(
        self,
        raw_name: str,
        strength: str = "",
    ) -> tuple[str, str | None, bool]:
        """Deterministically normalise a scanned medicine name against brands.csv and known ingredients.

        1. Strip leading form prefixes (Tab., Cap., Syp., Inj., Tablet, Capsule).
        2. Try exact match on the stripped name.
        3. If unmatched and strength is provided separately, try exact match on
           `<name> <strength>` and `<name> <numeric strength>` (e.g. "Dolo" + "650 mg" -> "Dolo 650").
        4. Never fuzzy-match or guess: if unmatched, return `(stripped_name, None, False)`
           so the safety engine treats it as grey.
        """
        base = strip_form_prefix(raw_name)
        base_norm = normalize_name(base)
        if not base_norm:
            return "", None, False

        if base_norm in self.brands:
            rule = self.brands[base_norm]
            return rule.brand, rule.ingredient, True

        if base_norm in self.known_ingredients:
            return base, base_norm, True

        strength_clean = re.sub(r"\s+", " ", (strength or "").strip())
        if strength_clean:
            candidates: list[str] = [f"{base} {strength_clean}"]
            num_match = _STRENGTH_NUMBER_RE.match(strength_clean)
            if num_match:
                num_str = num_match.group(1)
                if num_str.lower() != strength_clean.lower():
                    candidates.append(f"{base} {num_str}")

            for cand in candidates:
                cand_norm = normalize_name(cand)
                if cand_norm in self.brands:
                    rule = self.brands[cand_norm]
                    return rule.brand, rule.ingredient, True
                if cand_norm in self.known_ingredients:
                    return cand, cand_norm, True

        # Fall back to local SQLite knowledge base (Indian brands + multi-ingredient combos)
        kb_res = self.kb.resolve_brand_or_ingredient(base, strength)
        if kb_res and kb_res.ingredients:
            joined_ing = " + ".join(kb_res.ingredients)
            return kb_res.display_name, joined_ing, True

        return base, None, False

    def _compute_check_status(
        self,
        ingredients: list[str],
        known: bool,
        confirmed: bool,
    ) -> tuple[CheckStatus, str]:
        if not known or not confirmed or not ingredients:
            return (
                "not_checked",
                "We couldn't check this medicine. Please ask your doctor or pharmacist.",
            )
        if all(ing in self.ingredients_with_interaction_data for ing in ingredients):
            return ("checked", "Checked against our interaction database.")
        return (
            "partly_checked",
            "Ingredient identified, but interaction data is limited. Ask your doctor or pharmacist.",
        )

    def resolve_medicine_with_suggestions(
        self,
        raw_name: str,
        strength: str = "",
        allow_ai_fallback: bool = False,
    ) -> dict[str, object]:
        """Resolve a typed medicine name and return fuzzy/AI suggestions if uncertain."""
        resolved = self._resolve_medicine(
            MedicineInputItem(name=raw_name, confirmed=True, strength=strength)
        )
        suggestions: list[MedicineSuggestion] = []
        if not resolved.known:
            suggestions = self.kb.suggest_similar(raw_name, limit=5)
            if allow_ai_fallback and not suggestions:
                ai_ings = suggest_ingredients_with_ai(raw_name, self.known_ingredients)
                if ai_ings:
                    suggestions.append(
                        MedicineSuggestion(
                            display_name=" + ".join(i.title() for i in ai_ings),
                            ingredients=ai_ings,
                            match_score=0.0,
                            data_source="AI suggested (unverified — confirm before saving)",
                            ai_suggested=True,
                        )
                    )

        return {
            "input_name": resolved.input_name,
            "known": resolved.known,
            "ingredient": resolved.ingredient,
            "ingredients": resolved.ingredients,
            "check_status": resolved.check_status,
            "status_message": resolved.status_message,
            "data_source": resolved.data_source,
            "last_updated": resolved.last_updated,
            "suggestions": [
                {
                    "display_name": s.display_name,
                    "ingredients": s.ingredients,
                    "match_score": s.match_score,
                    "data_source": s.data_source,
                    "ai_suggested": s.ai_suggested,
                }
                for s in suggestions
            ],
        }

    def _resolve_medicine(self, item: MedicineInputItem) -> ResolvedMedicine:
        cleaned_input = item.name.strip()
        is_confirmed = item.confirmed and (
            item.confidence is None or item.confidence >= CONFIDENCE_THRESHOLD
        )

        if not cleaned_input:
            return ResolvedMedicine(
                input_name=item.name,
                ingredient=None,
                known=False,
                confirmed=False,
                ingredients=[],
                check_status="not_checked",
                status_message="We couldn't check this medicine. Please ask your doctor or pharmacist.",
            )

        # 1. Exact CSV brand or single known ingredient check first
        base = strip_form_prefix(cleaned_input)
        base_norm = normalize_name(base)
        synonym_norm = normalize_ingredient_key(base)

        if base_norm in self.brands:
            rule = self.brands[base_norm]
            ings = [rule.ingredient]
            c_status, c_msg = self._compute_check_status(ings, True, is_confirmed)
            return ResolvedMedicine(
                input_name=cleaned_input,
                ingredient=rule.ingredient,
                known=True,
                confirmed=is_confirmed,
                ingredients=ings,
                check_status=c_status,
                status_message=c_msg,
                data_source="Paracetamol brand list",
                last_updated="",
            )

        if synonym_norm and synonym_norm in self.known_ingredients:
            ings = [synonym_norm]
            kb_info = self.kb.ingredients.get(synonym_norm)
            c_status, c_msg = self._compute_check_status(ings, True, is_confirmed)
            return ResolvedMedicine(
                input_name=cleaned_input,
                ingredient=synonym_norm,
                known=True,
                confirmed=is_confirmed,
                ingredients=ings,
                check_status=c_status,
                status_message=c_msg,
                data_source=kb_info.data_source if kb_info else "Paracetamol ingredient list",
                last_updated=kb_info.last_updated if kb_info else "",
            )

        # 2. Separate strength + CSV brand check (e.g. "Dolo" + "650 mg" -> "Dolo 650")
        strength_clean = re.sub(r"\s+", " ", (item.strength or "").strip())
        if strength_clean:
            candidates = [f"{base} {strength_clean}"]
            num_match = _STRENGTH_NUMBER_RE.match(strength_clean)
            if num_match:
                num_str = num_match.group(1)
                if num_str.lower() != strength_clean.lower():
                    candidates.append(f"{base} {num_str}")
            for cand in candidates:
                cand_norm = normalize_name(cand)
                if cand_norm in self.brands:
                    rule = self.brands[cand_norm]
                    ings = [rule.ingredient]
                    c_status, c_msg = self._compute_check_status(ings, True, is_confirmed)
                    return ResolvedMedicine(
                        input_name=cleaned_input,
                        ingredient=rule.ingredient,
                        known=True,
                        confirmed=is_confirmed,
                        ingredients=ings,
                        check_status=c_status,
                        status_message=c_msg,
                        data_source="Paracetamol brand list",
                        last_updated="",
                    )

        # 3. Local SQLite knowledge base (241k+ Indian brands, multi-ingredient combos like K-Glim-M)
        kb_res = self.kb.resolve_brand_or_ingredient(cleaned_input, item.strength)
        if kb_res and kb_res.ingredients:
            ings = kb_res.ingredients
            c_status, c_msg = self._compute_check_status(ings, True, is_confirmed)
            return ResolvedMedicine(
                input_name=cleaned_input,
                ingredient=" + ".join(ings),
                known=True,
                confirmed=is_confirmed,
                ingredients=ings,
                check_status=c_status,
                status_message=c_msg,
                data_source=kb_res.data_source,
                last_updated=kb_res.last_updated,
            )

        return ResolvedMedicine(
            input_name=cleaned_input,
            ingredient=None,
            known=False,
            confirmed=is_confirmed,
            ingredients=[],
            check_status="not_checked",
            status_message="We couldn't check this medicine. Please ask your doctor or pharmacist.",
        )

    def _matches_contraindication(
        self,
        rule: ContraindicationRule,
        patient: PatientContext,
    ) -> tuple[bool, str]:
        patterns = [p for p in rule.condition_match.split("|") if p.strip()]

        if rule.condition_type == "kidney":
            if _note_matches_patterns(patient.kidney_notes, patterns):
                return True, f"kidney profile note ({patient.kidney_notes.strip()})"
            for cond in patient.conditions:
                if _note_matches_patterns(cond, patterns):
                    return True, f"listed condition ({cond.strip()})"
            return False, ""

        if rule.condition_type == "liver":
            if _note_matches_patterns(patient.liver_notes, patterns):
                return True, f"liver profile note ({patient.liver_notes.strip()})"
            for cond in patient.conditions:
                if _note_matches_patterns(cond, patterns):
                    return True, f"listed condition ({cond.strip()})"
            return False, ""

        if rule.condition_type == "pregnancy":
            if patient.pregnant is True:
                return True, "pregnancy"
            if patient.pregnant is None:
                for cond in patient.conditions:
                    if _note_matches_patterns(cond, patterns):
                        return True, f"listed condition ({cond.strip()})"
            return False, ""

        if rule.condition_type == "breastfeeding":
            if patient.breastfeeding is True:
                return True, "breastfeeding"
            if patient.breastfeeding is None:
                for cond in patient.conditions:
                    if _note_matches_patterns(cond, patterns):
                        return True, f"listed condition ({cond.strip()})"
            return False, ""

        if rule.condition_type == "age_group":
            if patient.age is None:
                return False, ""
            if rule.min_age is not None and patient.age < rule.min_age:
                return False, ""
            if rule.max_age is not None and patient.age > rule.max_age:
                return False, ""
            return True, f"age {patient.age}"

        return False, ""

    def check(
        self,
        medicines: list[MedicineInputItem],
        allergies: list[str] | None = None,
        patient: PatientContext | None = None,
    ) -> SafetyCheckResult:
        cleaned_items = [m for m in medicines if m.name and m.name.strip()]
        if not cleaned_items:
            return SafetyCheckResult(
                status="grey",
                message="No medicines were provided to check.",
                reasons=[
                    SafetyReason(
                        type="empty",
                        severity="grey",
                        title="No medicines provided",
                        what="There are no medicine names to check.",
                        why="A safety check cannot return green without at least one confirmed, known medicine.",
                        what_to_do="Add at least one medicine name and run the check again.",
                        medicines=[],
                        source_link="",
                        verified=False,
                    )
                ],
                resolved_medicines=[],
                food_alcohol_cautions=[],
                generic_alternatives=[],
            )

        normalized_allergies = {
            normalize_name(a) for a in (allergies or []) if a and a.strip()
        }
        ctx = patient or PatientContext()

        resolved = [self._resolve_medicine(item) for item in cleaned_items]
        reasons: list[SafetyReason] = []
        food_alcohol_items: list[FoodAlcoholCautionItem] = []
        generic_items: list[GenericAlternativeItem] = []

        # 1. Unconfirmed / smudged / low-confidence medicines -> grey
        for med in resolved:
            if not med.confirmed:
                reasons.append(
                    SafetyReason(
                        type="unconfirmed",
                        severity="grey",
                        title="Medicine name needs confirmation",
                        what=f'"{med.input_name}" is unclear or not yet confirmed.',
                        why="Unclear or smudged names can lead to checking the wrong medicine.",
                        what_to_do="Confirm the exact medicine name from the pack or prescription before relying on this check.",
                        medicines=[med.input_name],
                        source_link="",
                        verified=False,
                    )
                )

        # 2. Unknown medicines -> grey (never green)
        for med in resolved:
            if not med.known:
                reasons.append(
                    SafetyReason(
                        type="unknown",
                        severity="grey",
                        title="We could not check this medicine",
                        what=f'"{med.input_name}" is not in our checked medicine list.',
                        why="Missing or unknown medicines cannot be assumed safe.",
                        what_to_do="Ask your doctor or pharmacist to check this medicine for you.",
                        medicines=[med.input_name],
                        source_link="",
                        verified=False,
                    )
                )

        known_confirmed = [m for m in resolved if m.known and m.confirmed and m.ingredients]

        # 3. Allergy checks across ALL resolved ingredients -> red
        seen_allergies: set[tuple[str, str]] = set()
        for med in known_confirmed:
            for ing in med.ingredients:
                if ing in normalized_allergies and (med.input_name, ing) not in seen_allergies:
                    seen_allergies.add((med.input_name, ing))
                    reasons.append(
                        SafetyReason(
                            type="allergy",
                            severity="red",
                            title="Allergy alert",
                            what=f"{med.input_name} contains {ing}, which is listed in your allergies.",
                            why="Taking a medicine you are allergic to can cause a serious reaction.",
                            what_to_do="Do not take this medicine until you speak with your doctor or pharmacist.",
                            medicines=[med.input_name],
                            source_link="",
                            verified=False,
                        )
                    )

                for group_rule in self.allergy_groups.get(ing, []):
                    if (
                        group_rule.allergy_group in normalized_allergies
                        and (med.input_name, group_rule.allergy_group) not in seen_allergies
                    ):
                        seen_allergies.add((med.input_name, group_rule.allergy_group))
                        reasons.append(
                            SafetyReason(
                                type="allergy",
                                severity="red",
                                title="Allergy alert",
                                what=f"{med.input_name} ({ing}) belongs to the {group_rule.allergy_group} group, which is in your allergies.",
                                why=f"People with a {group_rule.allergy_group} allergy can react to medicines in the same group.",
                                what_to_do="Do not take this medicine until you speak with your doctor or pharmacist.",
                                medicines=[med.input_name],
                                source_link=group_rule.source_link,
                                verified=group_rule.verified,
                            )
                        )

        # 4. Drug-drug interaction checks across EVERY pair of ingredients (including combination drugs)
        seen_pairs: set[tuple[str, str]] = set()
        for i in range(len(known_confirmed)):
            for j in range(i + 1, len(known_confirmed)):
                med_a = known_confirmed[i]
                med_b = known_confirmed[j]
                for ing_a in med_a.ingredients:
                    for ing_b in med_b.ingredients:
                        if ing_a == ing_b:
                            continue
                        pair = (min(ing_a, ing_b), max(ing_a, ing_b))
                        if pair in seen_pairs:
                            continue
                        rule = self.interactions.get(pair)
                        if rule:
                            seen_pairs.add(pair)
                            reasons.append(
                                SafetyReason(
                                    type="interaction",
                                    severity=rule.severity,
                                    title="Medicines that clash",
                                    what=f"{med_a.input_name} ({ing_a}) and {med_b.input_name} ({ing_b}) interact.",
                                    why=rule.message or f"{ing_a} and {ing_b} have a recorded interaction.",
                                    what_to_do=(
                                        "Do not take these together until you speak with your doctor or pharmacist."
                                        if rule.severity == "red"
                                        else "Check with your doctor or pharmacist before taking these together."
                                    ),
                                    medicines=[med_a.input_name, med_b.input_name],
                                    source_link=rule.source_link,
                                    verified=rule.verified,
                                    severity_level=rule.severity_level,
                                    data_source=rule.data_source,
                                    last_updated=rule.last_updated,
                                )
                            )

        # 5. Duplicate ingredient checks across ALL ingredients -> yellow
        by_ingredient: dict[str, list[ResolvedMedicine]] = {}
        for med in known_confirmed:
            for ing in med.ingredients:
                by_ingredient.setdefault(ing, []).append(med)

        for ingredient, meds in by_ingredient.items():
            if len(meds) > 1:
                names = [m.input_name for m in meds]
                brand_rule = self.brands.get(normalize_name(names[0]))
                reasons.append(
                    SafetyReason(
                        type="duplicate",
                        severity="yellow",
                        title="Same ingredient twice",
                        what=f"{' and '.join(names)} both contain {ingredient}.",
                        why=f"Taking more than one medicine with {ingredient} can accidentally double your dose.",
                        what_to_do="Check with your pharmacist or doctor before taking both.",
                        medicines=names,
                        source_link=brand_rule.source_link if brand_rule else "",
                        verified=brand_rule.verified if brand_rule else False,
                    )
                )

        # 6. Contraindication checks across ALL ingredients
        seen_contra: set[tuple[str, str, str]] = set()
        for med in known_confirmed:
            for ing in med.ingredients:
                for contra in self.contraindications.get(ing, []):
                    matched, match_label = self._matches_contraindication(contra, ctx)
                    if not matched:
                        continue
                    dedupe_key = (ing, contra.condition_type, contra.condition_match)
                    if dedupe_key in seen_contra:
                        continue
                    seen_contra.add(dedupe_key)
                    reasons.append(
                        SafetyReason(
                            type="contraindication",
                            severity=contra.severity,
                            title=_CONTRAINDICATION_TITLES[contra.condition_type],
                            what=f"{med.input_name} ({ing}) has a caution for {match_label}.",
                            why=contra.message,
                            what_to_do=contra.what_to_do,
                            medicines=[med.input_name],
                            source_link=contra.source_link,
                            verified=contra.verified,
                            is_example=contra.is_example,
                        )
                    )

        # 7. Food and alcohol cautions across ALL ingredients
        seen_cautions: set[tuple[str, str, str]] = set()
        for med in known_confirmed:
            for ing in med.ingredients:
                for caution in self.food_alcohol_cautions.get(ing, []):
                    caution_key = (ing, caution.trigger_type, caution.trigger_label)
                    if caution_key in seen_cautions:
                        continue
                    seen_cautions.add(caution_key)
                    food_alcohol_items.append(
                        FoodAlcoholCautionItem(
                            medicine=med.input_name,
                            ingredient=ing,
                            trigger_type=caution.trigger_type,
                            trigger_label=caution.trigger_label,
                            severity=caution.severity,
                            message=caution.message,
                            what_to_do=caution.what_to_do,
                            is_example=caution.is_example,
                            source_link=caution.source_link,
                            verified=caution.verified,
                        )
                    )
                    if caution.trigger_type == "alcohol" and ctx.alcohol_use is True:
                        reasons.append(
                            SafetyReason(
                                type="food_alcohol",
                                severity=caution.severity,
                                title=f"Alcohol caution for {med.input_name}",
                                what=f"{med.input_name} ({ing}) has an alcohol caution.",
                                why=caution.message,
                                what_to_do=caution.what_to_do,
                                medicines=[med.input_name],
                                source_link=caution.source_link,
                                verified=caution.verified,
                                is_example=caution.is_example,
                            )
                        )

        # 8. Generic-alternative notes (always informational; "confirm with your pharmacist")
        seen_generics: set[str] = set()
        for med in known_confirmed:
            norm_input = normalize_name(med.input_name)
            gen_rule = self.generic_alternatives.get(norm_input) or (
                self.generic_alternatives.get(med.ingredients[0]) if len(med.ingredients) == 1 else None
            )
            if gen_rule and norm_input not in seen_generics:
                seen_generics.add(norm_input)
                generic_items.append(
                    GenericAlternativeItem(
                        medicine=med.input_name,
                        generic_name=gen_rule.generic_name,
                        note=gen_rule.note,
                        is_example=gen_rule.is_example,
                        source_link=gen_rule.source_link,
                        verified=gen_rule.verified,
                    )
                )

        # Sort reasons by severity: red > yellow > grey
        reasons.sort(key=lambda r: SEVERITY_RANK.get(r.severity, 0), reverse=True)

        checked_count = sum(1 for m in resolved if m.check_status == "checked")
        partly_checked_count = sum(1 for m in resolved if m.check_status == "partly_checked")
        not_checked_count = sum(1 for m in resolved if m.check_status == "not_checked")
        total_meds = len(resolved)
        coverage_summary = f"{checked_count} of {total_meds} {'medicine' if total_meds == 1 else 'medicines'} checked"

        if not reasons:
            return SafetyCheckResult(
                status="green",
                message=self.green_message(),
                reasons=[],
                resolved_medicines=resolved,
                food_alcohol_cautions=food_alcohol_items,
                generic_alternatives=generic_items,
                checked_count=checked_count,
                partly_checked_count=partly_checked_count,
                not_checked_count=not_checked_count,
                coverage_summary=coverage_summary,
            )

        # Overall status: highest severity among reasons (red > yellow > grey)
        overall: Status = "grey"
        for reason in reasons:
            if SEVERITY_RANK[reason.severity] > SEVERITY_RANK[overall]:
                overall = reason.severity

        summary_messages: dict[Status, str] = {
            "red": "Do not take these together until you speak with your doctor or pharmacist.",
            "yellow": "Check with your doctor or pharmacist before taking these.",
            "grey": "We could not check every medicine. Confirm with your doctor or pharmacist.",
            "green": self.green_message(),
        }

        return SafetyCheckResult(
            status=overall,
            message=summary_messages[overall],
            reasons=reasons,
            resolved_medicines=resolved,
            food_alcohol_cautions=food_alcohol_items,
            generic_alternatives=generic_items,
            checked_count=checked_count,
            partly_checked_count=partly_checked_count,
            not_checked_count=not_checked_count,
            coverage_summary=coverage_summary,
        )
