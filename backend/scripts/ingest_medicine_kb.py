#!/usr/bin/env python3
"""
Re-runnable ingestion script for the Paracetamol Medicine Knowledge Base.

Downloads and processes ONLY real, openly licensed datasets into a local SQLite
database (`backend/data/medicine_kb.sqlite`) so runtime safety checks run locally
with zero live third-party API calls.

Data Sources & Licenses:
1. Indian-Medicine-Dataset (junioralive/Indian-Medicine-Dataset)
   - URL: https://raw.githubusercontent.com/junioralive/Indian-Medicine-Dataset/main/DATA/indian_medicine_data.csv
   - License: MIT License (permissive; allows commercial & non-commercial use with attribution)
   - Used for: Indian brand / product names -> active ingredient(s), including
     multi-ingredient combination products (e.g. K-Glim-M 2 -> glimepiride + metformin).

2. openFDA Drug Label API (U.S. Food & Drug Administration)
   - URL: https://api.fda.gov/drug/label.json
   - License: CC0 1.0 Universal (Public Domain)
   - Used for: Official FDA structured drug label interaction pairs (Section 7
     `drug_interactions`) and per-ingredient safety notes (`warnings`, `boxed_warning`,
     `pregnancy`, `nursing_mothers`, `pediatric_use`, `geriatric_use`).

Note: DDInter (CC BY-NC-SA 4.0) is intentionally NOT ingested due to its
Non-Commercial (-NC) license restriction.

Usage (from backend/):
    .venv/Scripts/python.exe scripts/ingest_medicine_kb.py
"""

from __future__ import annotations

import csv
from datetime import datetime, timezone
import io
import json
from pathlib import Path
import re
import sqlite3
import sys
import time
from typing import Any

import httpx

REPO_BACKEND = Path(__file__).resolve().parent.parent
DATA_DIR = REPO_BACKEND / "data"
DB_PATH = DATA_DIR / "medicine_kb.sqlite"
METADATA_PATH = DATA_DIR / "medicine_kb_meta.json"

INDIAN_DATASET_URL = (
    "https://raw.githubusercontent.com/junioralive/Indian-Medicine-Dataset/"
    "main/DATA/indian_medicine_data.csv"
)
INDIAN_DATASET_SOURCE = "Indian-Medicine-Dataset (MIT License)"
OPENFDA_API_URL = "https://api.fda.gov/drug/label.json"
OPENFDA_SOURCE = "openFDA Drug Label API (CC0 1.0 Public Domain)"

# Canonical INN <-> USAN synonym normalization (e.g. India uses paracetamol, FDA uses acetaminophen)
INGREDIENT_SYNONYMS: dict[str, str] = {
    "acetaminophen": "paracetamol",
    "albuterol": "salbutamol",
    "albuterol sulfate": "salbutamol",
    "salbutamol sulphate": "salbutamol",
    "frusemide": "furosemide",
    "lignocaine": "lidocaine",
    "adrenaline": "epinephrine",
    "noradrenaline": "norepinephrine",
    "pethidine": "meperidine",
    "glibenclamide": "glyburide",
    "salicylic acid": "aspirin",
    "acetylsalicylic acid": "aspirin",
    "amoxycillin": "amoxicillin",
    "amoxicillin trihydrate": "amoxicillin",
    "clavulanate potassium": "clavulanic acid",
    "potassium clavulanate": "clavulanic acid",
    "metformin hydrochloride": "metformin",
    "amlodipine besylate": "amlodipine",
    "amlodipine besilate": "amlodipine",
    "atorvastatin calcium": "atorvastatin",
    "rosuvastatin calcium": "rosuvastatin",
    "losartan potassium": "losartan",
    "metoprolol succinate": "metoprolol",
    "metoprolol tartrate": "metoprolol",
    "pantoprazole sodium": "pantoprazole",
    "omeprazole magnesium": "omeprazole",
    "rabeprazole sodium": "rabeprazole",
    "esomeprazole magnesium": "esomeprazole",
    "cetirizine dihydrochloride": "cetirizine",
    "cetirizine hydrochloride": "cetirizine",
    "levocetirizine dihydrochloride": "levocetirizine",
    "montelukast sodium": "montelukast",
    "warfarin sodium": "warfarin",
    "clopidogrel bisulfate": "clopidogrel",
    "diclofenac sodium": "diclofenac",
    "diclofenac potassium": "diclofenac",
    "naproxen sodium": "naproxen",
    "levothyroxine sodium": "levothyroxine",
    "ciprofloxacin hydrochloride": "ciprofloxacin",
    "doxycycline hyclate": "doxycycline",
    "doxycycline monohydrate": "doxycycline",
    "sertraline hydrochloride": "sertraline",
    "fluoxetine hydrochloride": "fluoxetine",
    "escitalopram oxalate": "escitalopram",
    "tramadol hydrochloride": "tramadol",
    "sitagliptin phosphate": "sitagliptin",
    "ranitidine hydrochloride": "ranitidine",
    "domperidone maleate": "domperidone",
    "ondansetron hydrochloride": "ondansetron",
    "sildenafil citrate": "sildenafil",
    "tamsulosin hydrochloride": "tamsulosin",
    "valproate sodium": "valproic acid",
    "sodium valproate": "valproic acid",
    "divalproex sodium": "valproic acid",
    "calcium carbonate": "calcium",
    "cholecalciferol": "vitamin d3",
    "colecalciferol": "vitamin d3",
}

# Reverse map from canonical INN to FDA search term when FDA uses USAN
CANONICAL_TO_FDA_QUERY: dict[str, str] = {
    "paracetamol": "acetaminophen",
    "salbutamol": "albuterol",
}

# Core widely prescribed active ingredients in India to fetch official FDA labels for
OPENFDA_TARGET_INGREDIENTS: list[str] = [
    "paracetamol",
    "ibuprofen",
    "diclofenac",
    "naproxen",
    "aspirin",
    "aceclofenac",
    "tramadol",
    "warfarin",
    "clopidogrel",
    "apixaban",
    "rivaroxaban",
    "metformin",
    "glimepiride",
    "gliclazide",
    "sitagliptin",
    "empagliflozin",
    "dapagliflozin",
    "pioglitazone",
    "amlodipine",
    "telmisartan",
    "losartan",
    "olmesartan",
    "ramipril",
    "enalapril",
    "lisinopril",
    "atenolol",
    "metoprolol",
    "bisoprolol",
    "propranolol",
    "hydrochlorothiazide",
    "furosemide",
    "spironolactone",
    "atorvastatin",
    "rosuvastatin",
    "simvastatin",
    "fenofibrate",
    "omeprazole",
    "pantoprazole",
    "rabeprazole",
    "esomeprazole",
    "famotidine",
    "ondansetron",
    "amoxicillin",
    "clavulanic acid",
    "azithromycin",
    "ciprofloxacin",
    "levofloxacin",
    "ofloxacin",
    "cefixime",
    "cefuroxime",
    "doxycycline",
    "metronidazole",
    "fluconazole",
    "clarithromycin",
    "erythromycin",
    "cetirizine",
    "levocetirizine",
    "fexofenadine",
    "montelukast",
    "salbutamol",
    "budesonide",
    "levothyroxine",
    "prednisolone",
    "dexamethasone",
    "sertraline",
    "fluoxetine",
    "escitalopram",
    "amitriptyline",
    "alprazolam",
    "clonazepam",
    "lithium",
    "digoxin",
    "amiodarone",
    "sildenafil",
    "nitroglycerin",
    "phenytoin",
    "carbamazepine",
    "valproic acid",
    "levetiracetam",
    "gabapentin",
    "pregabalin",
    "methotrexate",
    "allopurinol",
    "colchicine",
    "hydroxychloroquine",
    "tamsulosin",
    "rifampin",
    "isoniazid",
    "ketoconazole",
]

# Common salt suffixes to strip from Indian composition strings
_SALT_SUFFIX_RE = re.compile(
    r"\b(?:hydrochloride|hcl|sodium|potassium|calcium|magnesium|maleate|besylate|besilate|"
    r"tartrate|succinate|fumarate|mesylate|citrate|phosphate|sulfate|sulphate|acetate|"
    r"trihydrate|dihydrate|monohydrate|anhydrous|disodium|dipropionate|valerate|"
    r"benzoate|bromide|chloride|nitrate|oxalate|gluconate|lactate|stearate|ip|bp|usp)\b",
    re.IGNORECASE,
)

_PARENS_STRENGTH_RE = re.compile(r"\([^)]*\)")
_DOSAGE_FORM_TRAILING_RE = re.compile(
    r"\b(?:tablet|tablets|tab|capsule|capsules|cap|syrup|suspension|injection|inj|"
    r"drops|cream|ointment|gel|lotion|inhaler|rotacap|respules|powder|sachet|"
    r"solution|spray|strip|bottle|sr|er|xr|cr|mr|dt|md|od|bd|pr|xl|plus|forte)\b",
    re.IGNORECASE,
)
_STRENGTH_TOKEN_RE = re.compile(
    r"\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|gm|ml|iu|%|w/v|w/w)(?:/\d*(?:\.\d+)?\s*(?:mg|mcg|g|ml))?\b",
    re.IGNORECASE,
)


def normalize_ingredient(raw: str) -> str:
    """Normalize an ingredient string to a canonical lowercase INN name."""
    text = _PARENS_STRENGTH_RE.sub(" ", raw or "")
    text = _STRENGTH_TOKEN_RE.sub(" ", text)
    text = re.sub(r"[^a-zA-Z0-9\s-]", " ", text)
    text = re.sub(r"\s+", " ", text).strip().lower()
    if not text:
        return ""
    if text in INGREDIENT_SYNONYMS:
        return INGREDIENT_SYNONYMS[text]
    stripped = _SALT_SUFFIX_RE.sub(" ", text)
    stripped = re.sub(r"\s+", " ", stripped).strip()
    if stripped in INGREDIENT_SYNONYMS:
        return INGREDIENT_SYNONYMS[stripped]
    return stripped or text


def normalize_brand_key(raw: str) -> str:
    """Normalize a brand/product name for indexed lookup."""
    text = (raw or "").strip().lower()
    text = re.sub(r"[^a-z0-9\s]+", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def strip_brand_form_and_strength(raw: str) -> str:
    """Produce a base brand key without dosage form or numeric strength (e.g. 'K-Glim-M 2 Tablet SR' -> 'k glim m')."""
    text = _STRENGTH_TOKEN_RE.sub(" ", raw or "")
    text = _DOSAGE_FORM_TRAILING_RE.sub(" ", text)
    # Remove trailing standalone small numbers like "2" or "1" from "K-Glim-M 2"
    text = re.sub(r"\b\d+(?:\.\d+)?\b", " ", text)
    return normalize_brand_key(text)


def extract_ingredients_from_compositions(comp1: str, comp2: str) -> list[str]:
    """Parse short_composition1 and short_composition2 into deduplicated canonical ingredients."""
    found: list[str] = []
    for raw in (comp1, comp2):
        if not raw or not raw.strip():
            continue
        for part in re.split(r"\s*\+\s*", raw.strip()):
            ing = normalize_ingredient(part)
            if ing and len(ing) >= 3 and ing not in found:
                found.append(ing)
    return found


def init_db(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    if db_path.exists():
        db_path.unlink()
    conn = sqlite3.connect(str(db_path))
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA synchronous = NORMAL;")
    conn.executescript(
        """
        CREATE TABLE ingredients (
            canonical_name TEXT PRIMARY KEY,
            aliases_json TEXT NOT NULL DEFAULT '[]',
            has_interaction_data INTEGER NOT NULL DEFAULT 0,
            warnings_summary TEXT NOT NULL DEFAULT '',
            food_alcohol_notes TEXT NOT NULL DEFAULT '',
            pregnancy_notes TEXT NOT NULL DEFAULT '',
            age_notes TEXT NOT NULL DEFAULT '',
            data_source TEXT NOT NULL,
            source_link TEXT NOT NULL DEFAULT '',
            last_updated TEXT NOT NULL
        );

        CREATE TABLE brands (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            brand_key TEXT NOT NULL,
            base_brand_key TEXT NOT NULL,
            display_name TEXT NOT NULL,
            ingredients_json TEXT NOT NULL,
            raw_composition TEXT NOT NULL DEFAULT '',
            data_source TEXT NOT NULL,
            source_link TEXT NOT NULL DEFAULT '',
            last_updated TEXT NOT NULL
        );

        CREATE INDEX idx_brands_key ON brands(brand_key);
        CREATE INDEX idx_brands_base_key ON brands(base_brand_key);

        CREATE TABLE interactions (
            ingredient_a TEXT NOT NULL,
            ingredient_b TEXT NOT NULL,
            severity TEXT NOT NULL,         -- 'major' | 'moderate' | 'minor'
            ui_severity TEXT NOT NULL,      -- 'red' | 'yellow'
            explanation TEXT NOT NULL,
            data_source TEXT NOT NULL,
            source_link TEXT NOT NULL DEFAULT '',
            last_updated TEXT NOT NULL,
            verified INTEGER NOT NULL DEFAULT 1,
            PRIMARY KEY (ingredient_a, ingredient_b)
        );
        """
    )
    return conn


def ingest_indian_brands(conn: sqlite3.Connection, now_date: str) -> tuple[int, set[str]]:
    """Download and ingest Indian-Medicine-Dataset (MIT License)."""
    print(f"[1/2] Downloading Indian-Medicine-Dataset from GitHub...")
    with httpx.Client(timeout=120.0, follow_redirects=True) as client:
        resp = client.get(INDIAN_DATASET_URL)
        resp.raise_for_status()
        text = resp.text

    reader = csv.DictReader(io.StringIO(text))
    seen_brand_keys: dict[str, tuple[str, str, list[str], str]] = {}
    all_ingredients: set[str] = set()
    row_count = 0

    for row in reader:
        row_count += 1
        if (row.get("Is_discontinued") or "").strip().upper() == "TRUE":
            continue
        name = (row.get("name") or "").strip()
        if not name:
            continue
        comp1 = (row.get("short_composition1") or "").strip()
        comp2 = (row.get("short_composition2") or "").strip()
        ingredients = extract_ingredients_from_compositions(comp1, comp2)
        if not ingredients:
            continue

        brand_key = normalize_brand_key(name)
        base_key = strip_brand_form_and_strength(name)
        if not brand_key:
            continue

        raw_comp = " + ".join(p for p in (comp1, comp2) if p)
        if brand_key not in seen_brand_keys:
            seen_brand_keys[brand_key] = (base_key or brand_key, name, ingredients, raw_comp)
            all_ingredients.update(ingredients)

    batch = [
        (
            b_key,
            base_key,
            display_name,
            json.dumps(ings),
            raw_comp,
            INDIAN_DATASET_SOURCE,
            "https://github.com/junioralive/Indian-Medicine-Dataset",
            now_date,
        )
        for b_key, (base_key, display_name, ings, raw_comp) in seen_brand_keys.items()
    ]
    conn.executemany(
        """
        INSERT INTO brands (
            brand_key, base_brand_key, display_name, ingredients_json,
            raw_composition, data_source, source_link, last_updated
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        batch,
    )
    conn.commit()
    print(
        f"    Processed {row_count:,} rows -> {len(batch):,} unique Indian brands, "
        f"{len(all_ingredients):,} unique active ingredients."
    )
    return len(batch), all_ingredients


def _clean_fda_snippet(raw_list: Any, max_len: int = 280) -> str:
    if not isinstance(raw_list, list) or not raw_list:
        return ""
    joined = " ".join(str(x) for x in raw_list if x)
    cleaned = re.sub(r"\s+", " ", joined).strip()
    if len(cleaned) <= max_len:
        return cleaned
    cut = cleaned[:max_len].rsplit(" ", 1)[0]
    return cut.rstrip(" ,;:") + "..."


def _classify_interaction_severity(sentence: str) -> tuple[str, str]:
    lower = sentence.lower()
    major_cues = (
        "contraindicated",
        "do not use",
        "do not administer",
        "avoid concomitant",
        "avoid coadministration",
        "serious bleeding",
        "major bleeding",
        "fatal",
        "life-threatening",
        "lactic acidosis",
        "serotonin syndrome",
        "qt prolongation",
        "torsades",
        "rhabdomyolysis",
        "severe hypoglycemia",
        "hyperkalemia",
        "nephrotoxicity",
        "hepatotoxicity",
        "respiratory depression",
        "anaphylaxis",
    )
    if any(cue in lower for cue in major_cues):
        return "major", "red"
    minor_cues = ("minor", "unlikely to be clinically significant", "minimal effect")
    if any(cue in lower for cue in minor_cues):
        return "minor", "yellow"
    return "moderate", "yellow"


def _extract_sentence_for_term(text: str, term: str) -> str:
    sentences = re.split(r"(?<=[.!?])\s+", text)
    pattern = re.compile(rf"\b{re.escape(term)}\b", re.IGNORECASE)
    for sent in sentences:
        if pattern.search(sent):
            cleaned = re.sub(r"\s+", " ", sent).strip()
            if len(cleaned) > 260:
                cleaned = cleaned[:260].rsplit(" ", 1)[0].rstrip(" ,;:") + "..."
            return cleaned
    return ""


def ingest_openfda_labels(
    conn: sqlite3.Connection,
    indian_ingredients: set[str],
    now_date: str,
) -> tuple[int, int]:
    """Fetch official FDA drug labels (CC0 1.0) for target ingredients and extract
    real interaction pairs + per-ingredient safety notes."""
    print(f"[2/2] Fetching official FDA drug labels (CC0 1.0) for {len(OPENFDA_TARGET_INGREDIENTS)} ingredients...")

    # Pre-seed all ingredients discovered from Indian brands as has_interaction_data=0
    for ing in sorted(indian_ingredients):
        conn.execute(
            """
            INSERT OR IGNORE INTO ingredients (
                canonical_name, aliases_json, has_interaction_data,
                data_source, source_link, last_updated
            ) VALUES (?, '[]', 0, ?, ?, ?)
            """,
            (
                ing,
                INDIAN_DATASET_SOURCE,
                "https://github.com/junioralive/Indian-Medicine-Dataset",
                now_date,
            ),
        )

    # Build lookup terms for cross-referencing FDA drug_interactions text
    search_terms_by_canonical: dict[str, list[str]] = {}
    for ing in OPENFDA_TARGET_INGREDIENTS:
        terms = [ing]
        if ing in CANONICAL_TO_FDA_QUERY:
            terms.append(CANONICAL_TO_FDA_QUERY[ing])
        search_terms_by_canonical[ing] = terms

    # Also include drug class keywords that appear in FDA labels? No — stick to explicit
    # ingredient-to-ingredient mentions in FDA drug_interactions text so we never invent pairs!
    fetched_labels: dict[str, dict[str, Any]] = {}
    source_urls: dict[str, str] = {}

    with httpx.Client(timeout=25.0) as client:
        for idx, canonical in enumerate(OPENFDA_TARGET_INGREDIENTS, start=1):
            fda_term = CANONICAL_TO_FDA_QUERY.get(canonical, canonical)
            query = f'openfda.generic_name:"{fda_term}"'
            url = f"{OPENFDA_API_URL}?search={query}&limit=3"
            try:
                resp = client.get(url)
                if resp.status_code == 200:
                    results = resp.json().get("results") or []
                    # Pick the label with the richest drug_interactions text
                    best = None
                    best_len = -1
                    for rec in results:
                        di_text = " ".join(rec.get("drug_interactions") or [])
                        if len(di_text) > best_len:
                            best = rec
                            best_len = len(di_text)
                    if best is not None:
                        fetched_labels[canonical] = best
                        source_urls[canonical] = url
            except Exception as exc:
                print(f"    Warning: openFDA fetch failed for {canonical}: {exc}")

            if idx % 20 == 0 or idx == len(OPENFDA_TARGET_INGREDIENTS):
                print(f"    Fetched {len(fetched_labels)}/{idx} FDA labels...")
            # Respect openFDA unauthenticated rate limit (240 req/min)
            time.sleep(0.28)

    interactions_found: dict[tuple[str, str], tuple[str, str, str, str]] = {}
    ingredients_with_fda = 0

    for canonical, label in fetched_labels.items():
        ingredients_with_fda += 1
        di_text = " ".join(label.get("drug_interactions") or [])
        warnings_summary = _clean_fda_snippet(
            label.get("boxed_warning") or label.get("warnings_and_cautions") or label.get("warnings")
        )
        pregnancy_notes = _clean_fda_snippet(
            label.get("pregnancy") or label.get("pregnancy_or_breast_feeding")
        )
        age_notes = _clean_fda_snippet(
            label.get("geriatric_use") or label.get("pediatric_use")
        )

        # Extract food/alcohol mention if present in FDA label text
        food_alc_parts: list[str] = []
        combined_for_food = " ".join(
            [
                di_text,
                " ".join(label.get("dosage_and_administration") or []),
                " ".join(label.get("warnings") or []),
            ]
        )
        alc_sent = _extract_sentence_for_term(combined_for_food, "alcohol")
        if alc_sent:
            food_alc_parts.append(f"Alcohol: {alc_sent}")
        grapefruit_sent = _extract_sentence_for_term(combined_for_food, "grapefruit")
        if grapefruit_sent:
            food_alc_parts.append(f"Grapefruit: {grapefruit_sent}")
        food_alcohol_notes = " ".join(food_alc_parts)[:360]

        aliases = [
            alias for alias, target in INGREDIENT_SYNONYMS.items() if target == canonical
        ]

        has_di = 1 if len(di_text.strip()) >= 30 else 0
        conn.execute(
            """
            INSERT INTO ingredients (
                canonical_name, aliases_json, has_interaction_data,
                warnings_summary, food_alcohol_notes, pregnancy_notes, age_notes,
                data_source, source_link, last_updated
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(canonical_name) DO UPDATE SET
                aliases_json = excluded.aliases_json,
                has_interaction_data = excluded.has_interaction_data,
                warnings_summary = excluded.warnings_summary,
                food_alcohol_notes = excluded.food_alcohol_notes,
                pregnancy_notes = excluded.pregnancy_notes,
                age_notes = excluded.age_notes,
                data_source = excluded.data_source,
                source_link = excluded.source_link,
                last_updated = excluded.last_updated
            """,
            (
                canonical,
                json.dumps(sorted(set(aliases))),
                has_di,
                warnings_summary,
                food_alcohol_notes,
                pregnancy_notes,
                age_notes,
                OPENFDA_SOURCE,
                source_urls.get(canonical, OPENFDA_API_URL),
                now_date,
            ),
        )

        if not di_text.strip():
            continue

        # Extract pairwise interactions explicitly named in this FDA drug_interactions section
        for other_canonical, other_terms in search_terms_by_canonical.items():
            if other_canonical == canonical:
                continue
            matched_sentence = ""
            for term in other_terms:
                sent = _extract_sentence_for_term(di_text, term)
                if sent:
                    matched_sentence = sent
                    break
            if not matched_sentence:
                continue

            # Skip sentences that explicitly state NO interaction exists
            lower_sent = matched_sentence.lower()
            if any(
                neg in lower_sent
                for neg in (
                    "no clinically significant interaction",
                    "no significant interaction",
                    "did not affect the pharmacokinetics",
                    "no interaction was observed",
                    "no drug interaction",
                )
            ):
                continue

            pair = (min(canonical, other_canonical), max(canonical, other_canonical))
            sev, ui_sev = _classify_interaction_severity(matched_sentence)
            existing = interactions_found.get(pair)
            # Keep the higher severity (major > moderate > minor) if both labels mention each other
            rank = {"minor": 1, "moderate": 2, "major": 3}
            if existing is None or rank[sev] > rank[existing[0]]:
                interactions_found[pair] = (
                    sev,
                    ui_sev,
                    matched_sentence,
                    source_urls.get(canonical, OPENFDA_API_URL),
                )

    for (ing_a, ing_b), (sev, ui_sev, explanation, src_link) in interactions_found.items():
        conn.execute(
            """
            INSERT OR REPLACE INTO interactions (
                ingredient_a, ingredient_b, severity, ui_severity,
                explanation, data_source, source_link, last_updated, verified
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
            """,
            (
                ing_a,
                ing_b,
                sev,
                ui_sev,
                explanation,
                OPENFDA_SOURCE,
                src_link,
                now_date,
            ),
        )

    conn.commit()
    print(
        f"    Ingested {ingredients_with_fda} FDA drug labels -> "
        f"{len(interactions_found):,} real FDA-documented interaction pairs."
    )
    return ingredients_with_fda, len(interactions_found)


def main() -> int:
    now_date = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    conn = init_db(DB_PATH)
    try:
        brand_count, indian_ingredients = ingest_indian_brands(conn, now_date)
        fda_label_count, interaction_count = ingest_openfda_labels(conn, indian_ingredients, now_date)
        total_ingredients = conn.execute("SELECT COUNT(*) FROM ingredients").fetchone()[0]
        checked_ingredients = conn.execute(
            "SELECT COUNT(*) FROM ingredients WHERE has_interaction_data = 1"
        ).fetchone()[0]
    finally:
        conn.close()

    meta = {
        "last_updated": now_date,
        "sources": [
            {
                "name": INDIAN_DATASET_SOURCE,
                "url": "https://github.com/junioralive/Indian-Medicine-Dataset",
                "license": "MIT",
            },
            {
                "name": OPENFDA_SOURCE,
                "url": "https://open.fda.gov/apis/drug/label/",
                "license": "CC0 1.0 Universal (Public Domain)",
            },
        ],
        "counts": {
            "brands": brand_count,
            "total_ingredients": total_ingredients,
            "ingredients_with_fda_interaction_data": checked_ingredients,
            "fda_labels_fetched": fda_label_count,
            "interaction_pairs": interaction_count,
        },
    }
    METADATA_PATH.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print("\nIngestion complete!")
    print(json.dumps(meta, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
