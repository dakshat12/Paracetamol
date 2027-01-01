FROM python:3.11-slim

WORKDIR /app

# System libs required by OpenCV, PaddleOCR, and pillow-heif
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 \
    libglib2.0-0 \
    libgomp1 \
    libheif1 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY data ./data

# Hugging Face Spaces expects port 7860 by default; Render/Cloud Run set $PORT.
ENV PORT=7860
ENV OCR_ROUTING_MODE=auto
ENV OCR_BATCH_SIZE=8
ENV OCR_MAX_CROPS=64

EXPOSE 7860

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-7860}"]
