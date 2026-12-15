"""المستكشف — خادم استخراج النص من الصور وملفات PDF عبر محرك ورقة (Waraqa).

python server.py               # يعمل على http://localhost:8000
WARAQA_WORKERS=4 python server.py
"""

from __future__ import annotations

import os
import re
import shutil
import tempfile
import threading
import time
import traceback
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

MAX_MB = 50
MAX_PDF_PAGES = int(os.environ.get("MUSTAKSHAF_MAX_PAGES", "1000"))
JOB_TTL_SECONDS = 30 * 60
ALLOWED_SUFFIXES = {".pdf", ".jpg", ".jpeg", ".png"}
OUTPUT_FILES = {
    "txt": "book.txt",
    "docx": "book.docx",
    "epub": "book.epub",
    "md": "book.md",
    "html": "book.html",
    "jsonl": "book.jsonl",
    "searchable_pdf": "searchable.pdf",
}

@asynccontextmanager
async def lifespan(_app):
    purge_expired_jobs()
    if os.environ.get("MUSTAKSHAF_WARMUP", "1") == "1":
        threading.Thread(target=warmup, daemon=True).start()
    yield


app = FastAPI(title="المستكشف", docs_url=None, redoc_url=None, lifespan=lifespan)
JOBS_DIR = Path(tempfile.gettempdir()) / "mustakshaf_jobs"
JOBS_DIR.mkdir(parents=True, exist_ok=True)


def purge_expired_jobs() -> None:
    now = time.time()
    for job in JOBS_DIR.iterdir():
        try:
            if now - job.stat().st_mtime > JOB_TTL_SECONDS:
                shutil.rmtree(job, ignore_errors=True)
        except OSError:
            continue


def warmup() -> None:
    from PIL import Image

    from waraqa.book import convert

    with tempfile.TemporaryDirectory() as tmp:
        image = Image.new("RGB", (600, 200), "white")
        path = Path(tmp) / "warmup.png"
        image.save(path)
        convert(path, Path(tmp) / "out", workers=1)


@app.exception_handler(Exception)
async def unhandled_error(request, exc: Exception) -> JSONResponse:
    traceback.print_exc()
    return JSONResponse(status_code=500, content={"detail": "حدث خطأ غير متوقع في الخادم أثناء معالجة الملف."})


@app.post("/api/extract")
async def extract(file: UploadFile = File(...)) -> JSONResponse:
    suffix = Path(file.filename or "").suffix.lower()
    if suffix not in ALLOWED_SUFFIXES:
        raise HTTPException(400, "صيغة غير مدعومة. اختر ملف PDF أو صورة JPG أو PNG.")

    job_id = uuid.uuid4().hex
    purge_expired_jobs()
    job_dir = JOBS_DIR / job_id
    job_dir.mkdir()

    try:
        limit = MAX_MB * 1024 * 1024
        size = 0
        target = job_dir / f"input{suffix}"
        with target.open("wb") as out:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > limit:
                    raise HTTPException(400, f"الملف أكبر من الحد المسموح ({MAX_MB} ميغابايت).")
                out.write(chunk)
        if size == 0:
            raise HTTPException(400, "الملف فارغ.")

        try:
            result = run_conversion(target, job_dir / "out")
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(500, "تعذّر معالجة الملف. تأكد أنه ملف PDF أو صورة سليمة ثم أعد المحاولة.")
        return build_response(job_id, file.filename or "ملف", result)
    finally:
        await file.close()


def run_conversion(input_path: Path, out_dir: Path):
    import pypdfium2 as pdfium

    from waraqa.book import convert

    workers = max(1, int(os.environ.get("WARAQA_WORKERS", "4")))
    kwargs: dict = {"title": input_path.stem, "workers": workers, "page_breaks": True}

    if input_path.suffix.lower() == ".pdf":
        try:
            count = len(pdfium.PdfDocument(str(input_path)))
            if count > MAX_PDF_PAGES:
                raise HTTPException(400, f"الملف يحتوي {count} صفحة، والحد {MAX_PDF_PAGES} صفحة.")
        except HTTPException:
            raise
        except Exception:
            pass

    return convert(input_path, out_dir, **kwargs)


def build_response(job_id: str, filename: str, result) -> JSONResponse:
    pages = []
    for index, page in enumerate(result.pages):
        pages.append({"page": page.page_number or index + 1, "text": page.text})

    outputs = {}
    for key, name in OUTPUT_FILES.items():
        path = JOBS_DIR / job_id / "out" / name
        if path.exists() and path.stat().st_size > 0:
            outputs[key] = f"/api/files/{job_id}/{name}"

    input_path = JOBS_DIR / job_id / ("input" + Path(filename).suffix.lower())
    try:
        input_path.unlink()
    except OSError:
        pass

    return JSONResponse(
        {
            "id": job_id,
            "file": filename,
            "pages": pages,
            "outputs": outputs,
        }
    )


@app.get("/api/files/{job_id}/{name}")
def download(job_id: str, name: str) -> FileResponse:
    if not re.fullmatch(r"[0-9a-f]{32}", job_id):
        raise HTTPException(404, "المهمة غير موجودة.")
    if name not in OUTPUT_FILES.values():
        raise HTTPException(404, "ملف غير موجود.")
    path = JOBS_DIR / job_id / "out" / name
    if not path.is_file():
        raise HTTPException(404, "انتهت صلاحية هذه النتيجة (30 دقيقة).")
    return FileResponse(path, filename=name, media_type="application/octet-stream")


app.mount("/", StaticFiles(directory=Path(__file__).parent / "static", html=True), name="static")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("PORT", "8000")))
