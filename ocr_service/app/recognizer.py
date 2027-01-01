from __future__ import annotations

from dataclasses import dataclass
import math
import os
from typing import Any

try:
    import cv2  # type: ignore[import-untyped]
    import numpy as np  # type: ignore[import-untyped]
except ImportError:  # pragma: no cover
    cv2 = None
    np = None

try:
    from PIL import Image  # type: ignore[import-untyped]
except ImportError:  # pragma: no cover
    Image = None

PRINTED_MODEL_ID = os.environ.get("TROCR_PRINTED_MODEL", "microsoft/trocr-base-printed")
HANDWRITTEN_MODEL_ID = os.environ.get("TROCR_HANDWRITTEN_MODEL", "microsoft/trocr-base-handwritten")
OCR_ROUTING_MODE = os.environ.get("OCR_ROUTING_MODE", "auto").strip().lower()  # auto | both | printed
OCR_BATCH_SIZE = max(1, int(os.environ.get("OCR_BATCH_SIZE", "8")))


@dataclass
class RecognitionOutput:
    text: str
    confidence: float
    script_type: str  # 'printed' | 'handwritten' | 'fallback'


def classify_crop_printed_vs_handwritten(crop_bgr: Any) -> str:
    """Lightweight heuristic classifier separating printed vs handwritten line crops.

    Printed text has high vertical-projection uniformity and consistent stroke widths;
    handwriting has higher stroke-height variance and irregular baseline density.
    """
    if cv2 is None or np is None:
        return "printed"
    gray = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2GRAY) if len(crop_bgr.shape) == 3 else crop_bgr
    _, bw = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    num_labels, _, stats, _ = cv2.connectedComponentsWithStats(bw, connectivity=8)
    if num_labels <= 3:
        return "printed"
    heights = [
        float(stats[i, cv2.CC_STAT_HEIGHT])
        for i in range(1, num_labels)
        if stats[i, cv2.CC_STAT_AREA] >= 8
    ]
    if len(heights) < 3:
        return "printed"
    mean_h = sum(heights) / len(heights)
    if mean_h <= 1.0:
        return "printed"
    std_h = math.sqrt(sum((h - mean_h) ** 2 for h in heights) / len(heights))
    cv_h = std_h / mean_h
    # Handwritten lines typically show larger character-height coefficient of variation
    return "handwritten" if cv_h > 0.42 else "printed"


class RoutedRecognizer:
    """Step 5: Lazy-loaded TrOCR printed + handwritten recognizer with batched fp16 GPU inference."""

    def __init__(self) -> None:
        self._initialized = False
        self._device = "cpu"
        self._use_fp16 = False
        self._printed_proc: Any = None
        self._printed_model: Any = None
        self._hand_proc: Any = None
        self._hand_model: Any = None
        self._paddle_rec: Any = None
        self.backend_name = "uninitialized"

    def _lazy_init(self) -> None:
        if self._initialized:
            return
        self._initialized = True

        # Try PyTorch + TrOCR (printed + handwritten)
        if os.environ.get("OCR_ENABLE_TROCR", "true").lower() in ("1", "true", "yes"):
            try:
                import torch  # type: ignore[import-untyped]
                from transformers import (  # type: ignore[import-untyped]
                    TrOCRProcessor,
                    VisionEncoderDecoderModel,
                )

                self._device = "cuda" if torch.cuda.is_available() else "cpu"
                self._use_fp16 = self._device == "cuda"

                self._printed_proc = TrOCRProcessor.from_pretrained(PRINTED_MODEL_ID)
                self._printed_model = VisionEncoderDecoderModel.from_pretrained(PRINTED_MODEL_ID)
                if self._use_fp16:
                    self._printed_model = self._printed_model.half()
                self._printed_model.to(self._device).eval()

                self._hand_proc = TrOCRProcessor.from_pretrained(HANDWRITTEN_MODEL_ID)
                self._hand_model = VisionEncoderDecoderModel.from_pretrained(HANDWRITTEN_MODEL_ID)
                if self._use_fp16:
                    self._hand_model = self._hand_model.half()
                self._hand_model.to(self._device).eval()

                self.backend_name = f"trocr_dual_{self._device}"
                return
            except Exception:
                self._printed_model = None
                self._hand_model = None

        # Fallback: PaddleOCR recognition if installed
        try:
            from paddleocr import PaddleOCR  # type: ignore[import-untyped]

            self._paddle_rec = PaddleOCR(det=False, rec=True, cls=False, lang="en", show_log=False)
            self.backend_name = "paddleocr_rec"
            return
        except Exception:
            self._paddle_rec = None

        self.backend_name = "unavailable"

    def _run_trocr_batch(
        self,
        crops_rgb: list[Any],
        processor: Any,
        model: Any,
        script_label: str,
    ) -> list[RecognitionOutput]:
        import torch  # type: ignore[import-untyped]

        outputs: list[RecognitionOutput] = []
        for start in range(0, len(crops_rgb), OCR_BATCH_SIZE):
            batch = crops_rgb[start : start + OCR_BATCH_SIZE]
            pixel_values = processor(images=batch, return_tensors="pt").pixel_values
            if self._use_fp16:
                pixel_values = pixel_values.half()
            pixel_values = pixel_values.to(self._device)

            with torch.no_grad():
                gen = model.generate(
                    pixel_values,
                    max_new_tokens=64,
                    output_scores=True,
                    return_dict_in_generate=True,
                )

            texts = processor.batch_decode(gen.sequences, skip_special_tokens=True)
            # Compute mean token probability from generate() transition scores
            scores = gen.scores or []
            for idx, txt in enumerate(texts):
                probs: list[float] = []
                for step_logits in scores:
                    step_prob = torch.softmax(step_logits[idx].float(), dim=-1)
                    probs.append(float(step_prob.max().item()))
                conf = round(sum(probs) / len(probs), 3) if probs else 0.5
                outputs.append(
                    RecognitionOutput(
                        text=txt.strip(),
                        confidence=max(0.0, min(1.0, conf)),
                        script_type=script_label,
                    )
                )
        return outputs

    def recognize_crops(self, crops_bgr: list[Any]) -> list[RecognitionOutput]:
        self._lazy_init()
        if not crops_bgr:
            return []

        if self._printed_model is not None and self._hand_model is not None and Image is not None:
            crops_rgb = [
                Image.fromarray(cv2.cvtColor(c, cv2.COLOR_BGR2RGB)) if cv2 is not None else c
                for c in crops_bgr
            ]

            if OCR_ROUTING_MODE == "both":
                printed_res = self._run_trocr_batch(
                    crops_rgb, self._printed_proc, self._printed_model, "printed"
                )
                hand_res = self._run_trocr_batch(
                    crops_rgb, self._hand_proc, self._hand_model, "handwritten"
                )
                return [
                    p if p.confidence >= h.confidence else h
                    for p, h in zip(printed_res, hand_res)
                ]

            # Route per crop with lightweight printed-vs-handwritten classifier
            printed_indices: list[int] = []
            hand_indices: list[int] = []
            for i, crop in enumerate(crops_bgr):
                kind = classify_crop_printed_vs_handwritten(crop)
                if kind == "handwritten":
                    hand_indices.append(i)
                else:
                    printed_indices.append(i)

            results: list[RecognitionOutput | None] = [None] * len(crops_bgr)
            if printed_indices:
                p_batch = [crops_rgb[i] for i in printed_indices]
                for i, out in zip(
                    printed_indices,
                    self._run_trocr_batch(p_batch, self._printed_proc, self._printed_model, "printed"),
                ):
                    results[i] = out
            if hand_indices:
                h_batch = [crops_rgb[i] for i in hand_indices]
                for i, out in zip(
                    hand_indices,
                    self._run_trocr_batch(h_batch, self._hand_proc, self._hand_model, "handwritten"),
                ):
                    results[i] = out

            return [
                r if r is not None else RecognitionOutput(text="", confidence=0.0, script_type="fallback")
                for r in results
            ]

        if self._paddle_rec is not None:
            outputs: list[RecognitionOutput] = []
            for crop in crops_bgr:
                try:
                    rec = self._paddle_rec.ocr(crop, det=False, cls=False)
                    if rec and rec[0] and rec[0][0]:
                        txt, conf = rec[0][0]
                        outputs.append(
                            RecognitionOutput(
                                text=str(txt).strip(),
                                confidence=round(float(conf), 3),
                                script_type="printed",
                            )
                        )
                        continue
                except Exception:
                    pass
                outputs.append(RecognitionOutput(text="", confidence=0.0, script_type="fallback"))
            return outputs

        return [
            RecognitionOutput(text="", confidence=0.0, script_type="unavailable")
            for _ in crops_bgr
        ]
