from __future__ import annotations

import csv
from dataclasses import dataclass, field
import difflib
from pathlib import Path
import re
from typing import Any

try:
    from rapidfuzz import fuzz, process  # type: ignore[import-untyped]
except ImportError:  # pragma: no cover
    fuzz = None
    process = None

_FORM_PREFIX_RE = re.compile(
    r"^\s*(?:tab(?:let)?s?|cap(?:sule)?s?|syp|syrup|inj(?:ection)?|susp(?:ension)?|drops?|gel|oint(?:ment)?|cream|inhaler)\.?\s+",
    re.IGNORECASE,
)

_FORM_FIND_RE = re.compile(
    r"\b(tab(?:let)?s?|cap(?:sule)?s?|syp|syrup|inj(?:ection)?|susp(?:ension)?|drops?|gel|oint(?:ment)?)\b\.?",
    re.IGNORECASE,
)

_STRENGTH_RE = re.compile(
    r"\b(\d+(?:\.\d+)?(?:\s*/\s*\d+(?:\.\d+)?)?\s*(?:mg|ml|mcg|ug|g|gm|iu|%))\b",
    re.IGNORECASE,
)

_DURATION_RE = re.compile(
    r"\b(?:for\s+|x\s*)?(\d+\s*(?:days?|d|weeks?|wks?|w|months?|mos?))\b",
    re.IGNORECASE,
)

_FOOD_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\b(before\s+breakfast|empty\s+stomach)\b", re.IGNORECASE), "Before breakfast"),
    (re.compile(r"\b(before\s+food|before\s+meals?|a\.?c\.?)\b", re.IGNORECASE), "Before food"),
    (re.compile(r"\b(after\s+breakfast)\b", re.IGNORECASE), "After breakfast"),
    (re.compile(r"\b(after\s+lunch)\b", re.IGNORECASE), "After lunch"),
    (re.compile(r"\b(after\s+dinner)\b", re.IGNORECASE), "After dinner"),
    (re.compile(r"\b(after\s+food|after\s+meals?|p\.?c\.?)\b", re.IGNORECASE), "After food"),
    (re.compile(r"\b(with\s+food|with\s+meals?)\b", re.IGNORECASE), "With food"),
]

_FOUR_SLOT_RE = re.compile(
    r"\b(\d+(?:\.\d+)?|1/2|½)\s*-\s*(\d+(?:\.\d+)?|1/2|½)\s*-\s*(\d+(?:\.\d+)?|1/2|½)\s*-\s*(\d+(?:\.\d+)?|1/2|½)\b"
)
_THREE_SLOT_RE = re.compile(
    r"\b(\d+(?:\.\d+)?|1/2|½)\s*-\s*(\d+(?:\.\d+)?|1/2|½)\s*-\s*(\d+(?:\.\d+)?|1/2|½)\b"
)


@dataclass
class ParsedFrequencyResult:
    raw: str
    doses_per_day: int | None
    suggested_times: list[str]
    label: str
    as_needed: bool = False


def _slot_val(token: str) -> float:
    t = token.strip()
    if t in ("1/2", "½"):
        return 0.5
    try:
        return float(t)
    except ValueError:
        return 0.0


def parse_frequency(text: str) -> ParsedFrequencyResult | None:
    """Parse prescription frequency notations (OD, BD, TDS, QID, HS, SOS, 1-0-1, etc.)
    into suggested exact HH:MM times that the user must confirm or edit.
    """
    raw = (text or "").strip()
    if not raw:
        return None

    if re.search(r"\b(sos|s\.o\.s|prn|p\.r\.n|as\s+needed|when\s+needed)\b", raw, re.IGNORECASE):
        return ParsedFrequencyResult(
            raw="SOS",
            doses_per_day=None,
            suggested_times=[],
            label="As needed (SOS)",
            as_needed=True,
        )

    m4 = _FOUR_SLOT_RE.search(raw)
    if m4:
        vals = [_slot_val(m4.group(i)) for i in range(1, 5)]
        slots = ["08:00", "13:00", "18:00", "22:00"]
        times = [s for s, v in zip(slots, vals) if v > 0]
        if times:
            return ParsedFrequencyResult(
                raw=m4.group(0),
                doses_per_day=len(times),
                suggested_times=times,
                label=f"{len(times)} times daily ({m4.group(0)})",
            )

    m3 = _THREE_SLOT_RE.search(raw)
    if m3:
        vals = [_slot_val(m3.group(i)) for i in range(1, 4)]
        slots = ["08:00", "14:00", "20:00"]
        times = [s for s, v in zip(slots, vals) if v > 0]
        if times:
            return ParsedFrequencyResult(
                raw=m3.group(0),
                doses_per_day=len(times),
                suggested_times=times,
                label=f"{len(times)} time{'s' if len(times) != 1 else ''} daily ({m3.group(0)})",
            )

    if re.search(r"\b(qid|q\.i\.d|4\s*times|four\s+times|q6h)\b", raw, re.IGNORECASE):
        return ParsedFrequencyResult(
            raw="QID",
            doses_per_day=4,
            suggested_times=["08:00", "13:00", "18:00", "22:00"],
            label="4 times daily (QID)",
        )
    if re.search(r"\b(tds|tid|t\.d\.s|t\.i\.d|thrice|3\s*times|three\s+times|q8h)\b", raw, re.IGNORECASE):
        return ParsedFrequencyResult(
            raw="TDS",
            doses_per_day=3,
            suggested_times=["08:00", "14:00", "20:00"],
            label="3 times daily (TDS)",
        )
    if re.search(r"\b(bd|bid|b\.d|b\.i\.d|twice|2\s*times|two\s+times|q12h)\b", raw, re.IGNORECASE):
        return ParsedFrequencyResult(
            raw="BD",
            doses_per_day=2,
            suggested_times=["08:00", "20:00"],
            label="Twice daily (BD)",
        )
    if re.search(r"\b(hs|h\.s|bedtime|at\s+night|once\s+at\s+night)\b", raw, re.IGNORECASE):
        return ParsedFrequencyResult(
            raw="HS",
            doses_per_day=1,
            suggested_times=["22:00"],
            label="Once at bedtime (HS)",
        )
    if re.search(r"\b(od|o\.d|once\s+daily|once\s+a\s+day|daily|1\s*time)\b", raw, re.IGNORECASE):
        return ParsedFrequencyResult(
            raw="OD",
            doses_per_day=1,
            suggested_times=["08:00"],
            label="Once daily (OD)",
        )

    return None


def parse_food_instruction(text: str) -> str:
    for pattern, label in _FOOD_PATTERNS:
        if pattern.search(text or ""):
            return label
    return ""


def parse_duration(text: str) -> str:
    m = _DURATION_RE.search(text or "")
    if not m:
        return ""
    raw = re.sub(r"\s+", " ", m.group(1).strip())
    # Expand shorthand like "5d" -> "5 days"
    raw = re.sub(r"^(\d+)\s*d$", r"\1 days", raw, flags=re.IGNORECASE)
    raw = re.sub(r"^(\d+)\s*w$", r"\1 weeks", raw, flags=re.IGNORECASE)
    return raw


def strip_form_prefix(name: str) -> str:
    cleaned = re.sub(r"\s+", " ", (name or "").strip())
    while True:
        updated = _FORM_PREFIX_RE.sub("", cleaned, count=1).strip()
        if not updated or updated == cleaned:
            break
        cleaned = updated
    return cleaned


@dataclass
class MedicineCatalogEntry:
    brand: str
    ingredient: str


class MedicineFuzzyMatcher:
    """Fuzzy matcher against our brand-to-ingredient catalog (rapidfuzz with difflib fallback)."""

    def __init__(self, brands_csv_path: Path | None = None) -> None:
        self._entries: list[MedicineCatalogEntry] = []
        self._by_lower: dict[str, MedicineCatalogEntry] = {}
        self._load_catalog(brands_csv_path)

    def _load_catalog(self, brands_csv_path: Path | None) -> None:
        candidates = []
        if brands_csv_path:
            candidates.append(brands_csv_path)
        here = Path(__file__).resolve()
        candidates.extend(
            [
                here.parent.parent / "data" / "brands.csv",
                here.parent.parent.parent / "backend" / "data" / "brands.csv",
            ]
        )
        target = next((p for p in candidates if p.is_file()), None)
        if target is None:
            return
        try:
            with target.open("r", encoding="utf-8", newline="") as fh:
                reader = csv.DictReader(fh)
                for row in reader:
                    brand = (row.get("brand") or "").strip()
                    ingredient = (row.get("ingredient") or "").strip()
                    if brand and ingredient:
                        entry = MedicineCatalogEntry(brand=brand, ingredient=ingredient)
                        self._entries.append(entry)
                        self._by_lower[brand.lower()] = entry
        except OSError:
            return

    def match(self, raw_name: str, top_k: int = 3) -> dict[str, Any]:
        cleaned = strip_form_prefix(raw_name).strip()
        if not cleaned or not self._entries:
            return {
                "matched": False,
                "matched_brand": None,
                "matched_ingredient": None,
                "check_status": "not_checked",
                "score": 0.0,
                "suggestions": [],
            }

        lowered = cleaned.lower()
        if lowered in self._by_lower:
            exact = self._by_lower[lowered]
            return {
                "matched": True,
                "matched_brand": exact.brand,
                "matched_ingredient": exact.ingredient,
                "check_status": "checked",
                "score": 1.0,
                "suggestions": [
                    {
                        "brand": exact.brand,
                        "ingredient": exact.ingredient,
                        "score": 1.0,
                    }
                ],
            }

        names = [e.brand for e in self._entries]
        suggestions: list[dict[str, Any]] = []

        if process is not None and fuzz is not None:
            hits = process.extract(
                cleaned,
                names,
                scorer=fuzz.WRatio,
                limit=top_k,
            )
            for brand_name, score_100, idx in hits:
                score = round(float(score_100) / 100.0, 3)
                if score >= 0.60:
                    entry = self._entries[idx]
                    suggestions.append(
                        {
                            "brand": entry.brand,
                            "ingredient": entry.ingredient,
                            "score": score,
                        }
                    )
        else:
            scored: list[tuple[float, MedicineCatalogEntry]] = []
            for entry in self._entries:
                ratio = difflib.SequenceMatcher(None, lowered, entry.brand.lower()).ratio()
                if ratio >= 0.60:
                    scored.append((ratio, entry))
            scored.sort(key=lambda item: item[0], reverse=True)
            for ratio, entry in scored[:top_k]:
                suggestions.append(
                    {
                        "brand": entry.brand,
                        "ingredient": entry.ingredient,
                        "score": round(ratio, 3),
                    }
                )

        if suggestions and suggestions[0]["score"] >= 0.85:
            top = suggestions[0]
            return {
                "matched": True,
                "matched_brand": top["brand"],
                "matched_ingredient": top["ingredient"],
                "check_status": "checked",
                "score": top["score"],
                "suggestions": suggestions,
            }

        return {
            "matched": False,
            "matched_brand": None,
            "matched_ingredient": None,
            "check_status": "not_checked",
            "score": suggestions[0]["score"] if suggestions else 0.0,
            "suggestions": suggestions,
        }


@dataclass
class ParsedPrescriptionLine:
    raw_line: str
    medicine_name: str
    check_name: str
    strength: str
    timing: str
    suggested_times: list[str]
    food_instruction: str
    duration: str
    confidence: float
    low_confidence: bool
    matched_in_checked_list: bool
    matched_ingredient: str | None
    check_status: str  # 'checked' | 'not_checked'
    suggestions: list[dict[str, Any]] = field(default_factory=list)


def parse_prescription_lines(
    lines: list[dict[str, Any]],
    matcher: MedicineFuzzyMatcher | None = None,
    low_confidence_threshold: float = 0.75,
) -> list[dict[str, Any]]:
    """Extract medicine items from reading-order sorted OCR lines."""
    active_matcher = matcher or MedicineFuzzyMatcher()
    parsed: list[dict[str, Any]] = []

    for line in lines:
        text = str(line.get("text") or "").strip()
        if not text:
            continue
        conf = float(line.get("confidence", 0.0))

        has_form = bool(_FORM_FIND_RE.search(text))
        strength_match = _STRENGTH_RE.search(text)
        freq = parse_frequency(text)
        food = parse_food_instruction(text)
        duration = parse_duration(text)

        # Heuristic: treat line as a medicine line if it has a form prefix, strength, or frequency
        if not (has_form or strength_match or freq):
            continue

        # Isolate candidate medicine name by stripping timing, duration, food, and strength
        candidate = text
        if freq and freq.raw:
            candidate = re.sub(re.escape(freq.raw), " ", candidate, flags=re.IGNORECASE)
        if duration:
            candidate = _DURATION_RE.sub(" ", candidate)
        for pat, _ in _FOOD_PATTERNS:
            candidate = pat.sub(" ", candidate)
        strength_val = strength_match.group(1).strip() if strength_match else ""
        if strength_val:
            candidate = candidate.replace(strength_val, " ")
        candidate = re.sub(r"^\s*\d+[\).]\s*", "", candidate)
        candidate = re.sub(r"[,;:|\-–]+", " ", candidate)
        candidate = re.sub(r"\s+", " ", candidate).strip()
        if not candidate:
            continue

        check_name = strip_form_prefix(candidate)
        strength_num = re.match(r"^\s*(\d+(?:\.\d+)?)", strength_val)
        match_info = active_matcher.match(check_name)
        if not match_info["matched"] and strength_num:
            combined_query = f"{check_name} {strength_num.group(1)}"
            combined_match = active_matcher.match(combined_query)
            if combined_match["matched"] or combined_match["score"] > match_info["score"]:
                match_info = combined_match
        is_low = conf < low_confidence_threshold or not match_info["matched"]

        parsed.append(
            {
                "raw_line": text,
                "medicine_name": candidate,
                "check_name": match_info["matched_brand"] or check_name,
                "strength": strength_val,
                "timing": freq.raw if freq else "",
                "suggested_times": freq.suggested_times if freq else [],
                "food_instruction": food,
                "duration": duration,
                "confidence": round(conf, 3),
                "low_confidence": is_low,
                "matched_in_checked_list": bool(match_info["matched"]),
                "matched_ingredient": match_info["matched_ingredient"],
                "check_status": match_info["check_status"],
                "suggestions": match_info["suggestions"],
            }
        )

    return parsed
