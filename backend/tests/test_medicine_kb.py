from __future__ import annotations

from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_kb_stats_reports_expanded_real_coverage():
    res = client.get("/kb-stats")
    assert res.status_code == 200
    body = res.json()
    counts = body["counts"]
    assert counts["brands"] > 200_000
    assert counts["total_ingredients"] > 1_000
    assert counts["interaction_pairs"] > 300
    assert body["last_updated"]


def test_single_ingredient_brands_and_generics_resolve_as_checked():
    res = client.post(
        "/check",
        json={
            "medicines": ["Paracetamol", "Crocin", "Ibuprofen", "Amoxicillin"],
            "allergies": [],
        },
    )
    assert res.status_code == 200
    body = res.json()
    by_name = {m["input_name"]: m for m in body["resolved_medicines"]}
    assert by_name["Paracetamol"]["ingredients"] == ["paracetamol"]
    assert by_name["Paracetamol"]["check_status"] == "checked"
    assert by_name["Crocin"]["ingredients"] == ["paracetamol"]
    assert by_name["Crocin"]["check_status"] == "checked"
    assert by_name["Ibuprofen"]["ingredients"] == ["ibuprofen"]
    assert by_name["Ibuprofen"]["check_status"] == "checked"
    assert by_name["Amoxicillin"]["ingredients"] == ["amoxicillin"]
    assert by_name["Amoxicillin"]["check_status"] == "checked"
    assert body["checked_count"] == 4
    assert body["not_checked_count"] == 0


def test_combination_indian_brand_k_glim_m_resolves_both_ingredients():
    res = client.post("/resolve-medicine", json={"name": "K-Glim-M 2 mg"})
    assert res.status_code == 200
    body = res.json()
    assert body["known"] is True
    assert set(body["ingredients"]) == {"glimepiride", "metformin"}
    assert body["check_status"] == "checked"
    assert "Indian-Medicine-Dataset" in body["data_source"]


def test_combination_brand_detects_interaction_and_duplicate_ingredients():
    # K-Glim-M 2 mg (glimepiride + metformin) + Fluconazole -> FDA interaction on glimepiride
    res = client.post(
        "/check",
        json={"medicines": ["K-Glim-M 2 mg", "Fluconazole"], "allergies": []},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["status"] in ("red", "yellow")
    interactions = [r for r in body["reasons"] if r["type"] == "interaction"]
    assert len(interactions) >= 1
    assert any("openFDA" in r.get("data_source", "") for r in interactions)

    # K-Glim-M 2 mg + Metformin -> yellow duplicate metformin warning
    dup_res = client.post(
        "/check",
        json={"medicines": ["K-Glim-M 2 mg", "Metformin"], "allergies": []},
    )
    assert dup_res.status_code == 200
    dup_body = dup_res.json()
    assert any(
        r["type"] == "duplicate" and "metformin" in r["what"].lower()
        for r in dup_body["reasons"]
    )


def test_misspelled_medicine_returns_fuzzy_suggestions_without_silently_guessing():
    res = client.post("/resolve-medicine", json={"name": "Paracetmol"})
    assert res.status_code == 200
    body = res.json()
    assert body["known"] is False
    assert body["check_status"] == "not_checked"
    assert len(body["suggestions"]) >= 1
    assert any("paracetamol" in s["ingredients"] for s in body["suggestions"])


def test_unknown_nonsense_medicine_is_not_checked_and_never_green():
    res = client.post(
        "/check",
        json={"medicines": ["Paracetamol", "Amoxicillin", "Zorblax999"], "allergies": []},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "grey"
    assert body["status"] != "green"
    assert body["checked_count"] == 2
    assert body["not_checked_count"] == 1
    assert body["coverage_summary"] == "2 of 3 medicines checked"
    unknown_med = next(m for m in body["resolved_medicines"] if m["input_name"] == "Zorblax999")
    assert unknown_med["check_status"] == "not_checked"
    assert "couldn't check this medicine" in unknown_med["status_message"].lower()


def test_documented_fda_interaction_pair_and_no_interaction_pair():
    # Documented FDA interaction: Warfarin + Aspirin
    clash_res = client.post(
        "/check",
        json={"medicines": ["Warfarin", "Aspirin"], "allergies": []},
    )
    assert clash_res.status_code == 200
    clash_body = clash_res.json()
    assert clash_body["status"] in ("red", "yellow")
    assert any(r["type"] == "interaction" for r in clash_body["reasons"])

    # No known interaction: Paracetamol + Amoxicillin
    safe_res = client.post(
        "/check",
        json={"medicines": ["Paracetamol", "Amoxicillin"], "allergies": []},
    )
    assert safe_res.status_code == 200
    safe_body = safe_res.json()
    assert safe_body["status"] == "green"
    assert safe_body["reasons"] == []
    assert safe_body["checked_count"] == 2
