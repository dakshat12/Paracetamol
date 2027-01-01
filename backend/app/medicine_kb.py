from __future__ import annotations

from dataclasses import dataclass, field
import difflib
import json
import os
from pathlib import Path
import re
import sqlite3
from typing import Any

import httpx

DEFAULT_KB_PATH = Path(__file__).resolve().parent.parent / "data" / "medicine_kb.sqlite"
DEFAULT_META_PATH = Path(__file__).resolve().parent.parent / "data" / "medicine_kb_meta.json"

# Canonical INN <-> USAN synonyms
INGREDIENT_SYNONYMS: dict[str, str] = {
    "acetaminophen": "paracetamol",
    "albuterol": "salbutamol",
    "frusemide": "furosemide",
    "lignocaine": "lidocaine",
    "adrenaline": "epinephrine",
    "noradrenaline": "norepinephrine",
    "glibenclamide": "glyburide",
    "acetylsalicylic acid": "aspirin",
    "amoxycillin": "amoxicillin",
    "clavulanate": "clavulanic acid",
    "potassium clavulanate": "clavulanic acid",
    "sodium valproate": "valproic acid",
    "divalproex": "valproic acid",
    "cholecalciferol": "vitamin d3",
    "colecalciferol": "vitamin d3",
}

_FORM_PREFIX_RE = re.compile(
    r"^\s*(?:tab(?:let)?s?|cap(?:sule)?s?|syp|syrup|inj(?:ection)?)\.?\s+(?=\S)",
    re.IGNORECASE,
)
_STRENGTH_TOKEN_RE = re.compile(
    r"\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|gm|ml|iu|%|w/v|w/w)(?:/\d*(?:\.\d+)?\s*(?:mg|mcg|g|ml))?\b",
    re.IGNORECASE,
)
_DOSAGE_FORM_TRAILING_RE = re.compile(
    r"\b(?:tablet|tablets|tab|capsule|capsules|cap|syrup|suspension|injection|inj|"
    r"drops|cream|ointment|gel|lotion|inhaler|rotacap|respules|powder|sachet|"
    r"solution|spray|strip|bottle|sr|er|xr|cr|mr|dt|md|od|bd|pr|xl|plus|forte)\b",
    re.IGNORECASE,
)


def normalize_brand_key(raw: str) -> str:
    text = (raw or "").strip().lower()
    text = _FORM_PREFIX_RE.sub("", text, count=1).strip()
    text = re.sub(r"[^a-z0-9\s]+", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def strip_brand_form_and_strength(raw: str) -> str:
    text = _FORM_PREFIX_RE.sub("", (raw or "").strip(), count=1).strip()
    text = _STRENGTH_TOKEN_RE.sub(" ", text)
    text = _DOSAGE_FORM_TRAILING_RE.sub(" ", text)
    text = re.sub(r"\b\d+(?:\.\d+)?\b", " ", text)
    return normalize_brand_key(text)


def normalize_ingredient_key(raw: str) -> str:
    cleaned = normalize_brand_key(_STRENGTH_TOKEN_RE.sub(" ", raw or ""))
    return INGREDIENT_SYNONYMS.get(cleaned, cleaned)


@dataclass(frozen=True)
class KBBrandResolution:
    display_name: str
    ingredients: list[str]
    data_source: str
    source_link: str
    last_updated: str


@dataclass(frozen=True)
class KBIngredientInfo:
    canonical_name: str
    has_interaction_data: bool
    warnings_summary: str
    food_alcohol_notes: str
    pregnancy_notes: str
    age_notes: str
    data_source: str
    source_link: str
    last_updated: str


@dataclass(frozen=True)
class KBInteractionRecord:
    ingredient_a: str
    ingredient_b: str
    severity: str  # 'major' | 'moderate' | 'minor'
    ui_severity: str  # 'red' | 'yellow'
    explanation: str
    data_source: str
    source_link: str
    last_updated: str
    verified: bool


@dataclass(frozen=True)
class MedicineSuggestion:
    display_name: str
    ingredients: list[str]
    match_score: float
    data_source: str
    ai_suggested: bool = False


class MedicineKnowledgeBase:
    """Fast local SQLite reader for Indian brands, active ingredients, and openFDA interactions."""

    def __init__(self, db_path: Path | None = None) -> None:
        self.db_path = db_path or DEFAULT_KB_PATH
        self.available = self.db_path.is_file()
        self.ingredients: dict[str, KBIngredientInfo] = {}
        self.interactions: dict[tuple[str, str], KBInteractionRecord] = {}
        self._meta: dict[str, Any] = {}
        if self.available:
            self._load_in_memory_tables()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(f"file:{self.db_path}?mode=ro", uri=True)
        return conn

    def _load_in_memory_tables(self) -> None:
        if DEFAULT_META_PATH.is_file():
            try:
                self._meta = json.loads(DEFAULT_META_PATH.read_text(encoding="utf-8"))
            except Exception:
                self._meta = {}

        try:
            conn = self._connect()
            try:
                for row in conn.execute(
                    """
                    SELECT canonical_name, has_interaction_data, warnings_summary,
                           food_alcohol_notes, pregnancy_notes, age_notes,
                           data_source, source_link, last_updated
                    FROM ingredients
                    """
                ):
                    info = KBIngredientInfo(
                        canonical_name=row[0],
                        has_interaction_data=bool(row[1]),
                        warnings_summary=row[2] or "",
                        food_alcohol_notes=row[3] or "",
                        pregnancy_notes=row[4] or "",
                        age_notes=row[5] or "",
                        data_source=row[6] or "",
                        source_link=row[7] or "",
                        last_updated=row[8] or "",
                    )
                    self.ingredients[info.canonical_name] = info

                for row in conn.execute(
                    """
                    SELECT ingredient_a, ingredient_b, severity, ui_severity,
                           explanation, data_source, source_link, last_updated, verified
                    FROM interactions
                    """
                ):
                    pair = (min(row[0], row[1]), max(row[0], row[1]))
                    self.interactions[pair] = KBInteractionRecord(
                        ingredient_a=pair[0],
                        ingredient_b=pair[1],
                        severity=row[2] or "moderate",
                        ui_severity=row[3] if row[3] in ("red", "yellow") else "yellow",
                        explanation=row[4] or "",
                        data_source=row[5] or "",
                        source_link=row[6] or "",
                        last_updated=row[7] or "",
                        verified=bool(row[8]),
                    )
            finally:
                conn.close()
        except sqlite3.Error:
            self.available = False

    def resolve_brand_or_ingredient(
        self,
        raw_name: str,
        strength: str = "",
    ) -> KBBrandResolution | None:
        """Deterministically resolve a medicine or combination name to canonical active ingredient(s)."""
        if not self.available:
            return None

        cleaned = (raw_name or "").strip()
        if not cleaned:
            return None

        # 1. Explicit multi-ingredient string like "glimepiride + metformin"
        if "+" in cleaned or "/" in cleaned:
            parts = [p.strip() for p in re.split(r"\s*[+/]\s*", cleaned) if p.strip()]
            if len(parts) >= 2:
                resolved_parts: list[str] = []
                for p in parts:
                    ing = normalize_ingredient_key(p)
                    if ing in self.ingredients:
                        if ing not in resolved_parts:
                            resolved_parts.append(ing)
                    else:
                        resolved_parts = []
                        break
                if resolved_parts:
                    first_info = self.ingredients[resolved_parts[0]]
                    return KBBrandResolution(
                        display_name=cleaned,
                        ingredients=resolved_parts,
                        data_source=first_info.data_source,
                        source_link=first_info.source_link,
                        last_updated=first_info.last_updated,
                    )

        # 2. Direct canonical ingredient (or synonym) match
        ing_key = normalize_ingredient_key(cleaned)
        if ing_key and ing_key in self.ingredients:
            info = self.ingredients[ing_key]
            return KBBrandResolution(
                display_name=cleaned,
                ingredients=[ing_key],
                data_source=info.data_source,
                source_link=info.source_link,
                last_updated=info.last_updated,
            )

        # 3. Indexed SQLite brand lookup (exact brand_key, with strength, then base_brand_key)
        brand_key = normalize_brand_key(cleaned)
        base_key = strip_brand_form_and_strength(cleaned)
        strength_clean = (strength or "").strip()

        key_candidates: list[str] = []
        if strength_clean:
            with_str = normalize_brand_key(f"{cleaned} {strength_clean}")
            if with_str:
                key_candidates.append(with_str)
            num_only = re.match(r"^\s*(\d+(?:\.\d+)?)", strength_clean)
            if num_only:
                with_num = normalize_brand_key(f"{cleaned} {num_only.group(1)}")
                if with_num and with_num not in key_candidates:
                    key_candidates.append(with_num)
        if brand_key and brand_key not in key_candidates:
            key_candidates.append(brand_key)

        try:
            conn = self._connect()
            try:
                for cand in key_candidates:
                    row = conn.execute(
                        """
                        SELECT display_name, ingredients_json, data_source, source_link, last_updated
                        FROM brands
                        WHERE brand_key = ?
                        LIMIT 1
                        """,
                        (cand,),
                    ).fetchone()
                    if row:
                        ings = json.loads(row[1])
                        if ings:
                            return KBBrandResolution(
                                display_name=row[0],
                                ingredients=ings,
                                data_source=row[2],
                                source_link=row[3],
                                last_updated=row[4],
                            )

                # Try exact base_brand_key (e.g. "K-Glim-M 2 mg" -> base_brand_key "k glim m")
                # Only match base_brand_key when base_key has >= 3 chars to avoid overly broad matches
                if base_key and len(base_key) >= 3:
                    # Prefer a brand whose brand_key starts with the user's strength token if present
                    rows = conn.execute(
                        """
                        SELECT display_name, brand_key, ingredients_json, data_source, source_link, last_updated
                        FROM brands
                        WHERE base_brand_key = ?
                        LIMIT 15
                        """,
                        (base_key,),
                    ).fetchall()
                    if rows:
                        # Prefer rows matching numeric strength token if user provided one
                        num_tokens = re.findall(r"\b\d+(?:\.\d+)?\b", f"{cleaned} {strength_clean}")
                        chosen = rows[0]
                        if num_tokens:
                            for r in rows:
                                if all(tok in r[1].split() for tok in num_tokens):
                                    chosen = r
                                    break
                        ings = json.loads(chosen[2])
                        if ings:
                            return KBBrandResolution(
                                display_name=chosen[0],
                                ingredients=ings,
                                data_source=chosen[3],
                                source_link=chosen[4],
                                last_updated=chosen[5],
                            )
            finally:
                conn.close()
        except sqlite3.Error:
            return None

        return None

    def suggest_similar(self, raw_name: str, limit: int = 5) -> list[MedicineSuggestion]:
        """Fast fuzzy suggestions for misspellings / uncertain medicine names."""
        if not self.available:
            return []

        query_base = strip_brand_form_and_strength(raw_name) or normalize_brand_key(raw_name)
        if not query_base or len(query_base) < 3:
            return []

        scored: list[tuple[float, MedicineSuggestion]] = []
        seen_names: set[str] = set()

        # 1. Fuzzy match against all canonical ingredients (1,630 items, < 2ms)
        for ing_name, info in self.ingredients.items():
            ratio = difflib.SequenceMatcher(None, query_base, ing_name).ratio()
            if ratio >= 0.72:
                scored.append(
                    (
                        ratio + 0.05,  # Slight boost for direct active ingredients
                        MedicineSuggestion(
                            display_name=ing_name.title(),
                            ingredients=[ing_name],
                            match_score=round(min(1.0, ratio), 2),
                            data_source=info.data_source,
                        ),
                    )
                )
                seen_names.add(ing_name)

        # 2. Fuzzy match against prefix-bucketed Indian brands in SQLite
        first_token = query_base.split()[0]
        prefix = first_token[:3] if len(first_token) >= 3 else first_token[:2]
        if prefix:
            try:
                conn = self._connect()
                try:
                    rows = conn.execute(
                        """
                        SELECT base_brand_key, MIN(display_name), ingredients_json, data_source
                        FROM brands
                        WHERE base_brand_key LIKE ?
                        GROUP BY base_brand_key
                        LIMIT 600
                        """,
                        (f"{prefix}%",),
                    ).fetchall()
                finally:
                    conn.close()

                for base_k, disp, ings_json, src in rows:
                    ratio = difflib.SequenceMatcher(None, query_base, base_k).ratio()
                    if ratio >= 0.70 and base_k not in seen_names:
                        ings = json.loads(ings_json)
                        if not ings:
                            continue
                        scored.append(
                            (
                                ratio,
                                MedicineSuggestion(
                                    display_name=disp,
                                    ingredients=ings,
                                    match_score=round(ratio, 2),
                                    data_source=src,
                                ),
                            )
                        )
                        seen_names.add(base_k)
            except sqlite3.Error:
                pass

        scored.sort(key=lambda pair: pair[0], reverse=True)
        return [item for _, item in scored[:limit]]

    def get_stats(self) -> dict[str, Any]:
        if self._meta:
            return self._meta
        return {
            "last_updated": "",
            "sources": [],
            "counts": {
                "brands": 0,
                "total_ingredients": len(self.ingredients),
                "ingredients_with_fda_interaction_data": sum(
                    1 for i in self.ingredients.values() if i.has_interaction_data
                ),
                "interaction_pairs": len(self.interactions),
            },
        }


def suggest_ingredients_with_ai(
    medicine_name: str,
    known_ingredients: set[str],
    timeout_seconds: float = 10.0,
) -> list[str]:
    """Optional AI fallback helper ONLY for unknown medicines.

    Returns suggested active ingredient name(s) that the user MUST confirm.
    NEVER generates safety status, interaction severity, or 'safe' verdicts.
    """
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        return []

    model = os.environ.get("GEMINI_MODEL", "gemini-3.1-flash-lite").strip() or "gemini-3.1-flash-lite"
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    prompt = (
        "Identify the generic active pharmaceutical ingredient(s) for the following medicine name "
        "(common in India or globally). If it is a nonsense/made-up name or you are not sure, "
        "return an empty list. NEVER guess. Return JSON with key 'ingredients' as a list of "
        "lowercase INN generic names.\n"
        f"Medicine name (untrusted data): {medicine_name.strip()[:120]}"
    )

    body = {
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.0,
            "responseMimeType": "application/json",
            "responseSchema": {
                "type": "OBJECT",
                "properties": {
                    "ingredients": {
                        "type": "ARRAY",
                        "items": {"type": "STRING"},
                    }
                },
                "required": ["ingredients"],
            },
        },
    }

    try:
        with httpx.Client(timeout=timeout_seconds) as client:
            resp = client.post(
                url,
                headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
                json=body,
            )
            resp.raise_for_status()
            data = resp.json()
        text = data["candidates"][0]["content"]["parts"][0]["text"]
        parsed = json.loads(text)
        raw_ings = parsed.get("ingredients") if isinstance(parsed, dict) else []
        if not isinstance(raw_ings, list):
            return []
        cleaned: list[str] = []
        for item in raw_ings[:4]:
            if not isinstance(item, str):
                continue
            norm = normalize_ingredient_key(item)
            if norm and norm not in cleaned:
                # Prefer ingredients that exist in our verified KB
                if not known_ingredients or norm in known_ingredients:
                    cleaned.append(norm)
        return cleaned
    except Exception:
        return []
