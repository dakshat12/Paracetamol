# Paracetamol HIRES-SORT OCR Service

Standalone FastAPI container implementing the layout-preserving **HIRES-SORT** prescription OCR pipeline:
1. **Quality gate**: blank-page filter + Laplacian blur score.
2. **Geometry**: page contour perspective rectification + 90° rotation + fine deskew.
3. **Text detection**: PaddleOCR DBNet detection-only model (with OpenCV line fallback), noise filtering, box merging, and line grouping.
4. **Crops**: `cv2.getPerspectiveTransform` quad crops with padding, tall-crop rotation, and height normalization.
5. **Routed recognition**: `microsoft/trocr-base-printed` for printed lines, `microsoft/trocr-base-handwritten` for handwritten lines, batched inference, fp16 on GPU, lazy-loaded once at startup.
6. **HIRES-SORT reading order**: projects box centers onto deskewed axes, clusters lines (`0.5 × median height`), handles two-column headers, sorts left-to-right then top-to-bottom.
7. **Prescription parser + fuzzy matching**: extracts `Tab./Cap./Syp./Inj.`, strengths, frequencies (`OD/BD/TDS/QID/HS/1-0-1`), food timing, duration, and matches against `brands.csv` with `rapidfuzz`. Unmatched items are always labeled `"Not checked"`.

## Recommended Hosting: Hugging Face Spaces (Docker)
- Free tier includes **16 GB RAM** (enough for DBNet + dual TrOCR models, unlike Render's 512 MB free tier) and one-click upgrade to T4 GPU with fp16.
- Exposes `GET /health` and `POST /scan`.

### Deploy Steps (Hugging Face Spaces)
1. Create a new Space on https://huggingface.co/new-space → choose **Docker** (Blank template), CPU Basic (free 16 GB RAM) or T4 small GPU.
2. Copy `ocr_service/` contents (plus `backend/data/brands.csv` into `ocr_service/data/brands.csv`) into the Space repo.
3. In Space **Settings → Variables & Secrets**, set:
   - `ALLOWED_ORIGINS=https://paracetamol-teal.vercel.app`
   - `OCR_ROUTING_MODE=auto` (or `both` on GPU for maximum accuracy)
4. Wait for the Docker build to finish and verify `https://<your-space>.hf.space/health`.
5. In **Vercel → Project Settings → Environment Variables**, set:
   - `VITE_OCR_SERVICE_URL=https://<your-space>.hf.space`
   and redeploy the frontend.
