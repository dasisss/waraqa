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
JOBS: dict[str, dict] = {}
JOBS_LOCK = threading.Lock()


def purge_expired_jobs() -> None:
    now = time.time()
    with JOBS_LOCK:
        expired = [job_id for job_id, job in JOBS.items() if now - job["created"] > JOB_TTL_SECONDS]
        for job_id in expired:
            JOBS.pop(job_id, None)
    for job_id in expired:
        shutil.rmtree(JOBS_DIR / job_id, ignore_errors=True)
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


def run_job(job_id: str, input_path: Path, out_dir: Path, suffix: str) -> None:
    job = JOBS[job_id]
    job["status"] = "running"

    def progress(done: int, _page) -> None:
        job["done"] = done

    try:
        from waraqa.book import convert

        workers = max(1, int(os.environ.get("WARAQA_WORKERS", "4")))
        result = convert(
            input_path,
            out_dir,
            title=input_path.stem,
            workers=workers,
            page_breaks=True,
            progress=progress,
        )
        pages = [
            {"page": page.page_number or index + 1, "text": page.text}
            for index, page in enumerate(result.pages)
        ]
        outputs = {}
        for key, name in OUTPUT_FILES.items():
            path = out_dir / name
            if path.exists() and path.stat().st_size > 0:
                outputs[key] = f"/api/files/{job_id}/{name}"
        job["pages"] = pages
        job["outputs"] = outputs
        job["status"] = "done"
    except Exception:
        traceback.print_exc()
        job["status"] = "error"
        job["error"] = "حدث خطأ غير متوقع أثناء استخراج النص. تأكد أن الملف سليم ثم أعد المحاولة."
    finally:
        try:
            input_path.unlink()
        except OSError:
            pass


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
                    shutil.rmtree(job_dir, ignore_errors=True)
                    raise HTTPException(400, f"الملف أكبر من الحد المسموح ({MAX_MB} ميغابايت).")
                out.write(chunk)
        if size == 0:
            shutil.rmtree(job_dir, ignore_errors=True)
            raise HTTPException(400, "الملف فارغ.")
    finally:
        await file.close()

    total = 1
    if suffix == ".pdf":
        try:
            import pypdfium2 as pdfium

            count = len(pdfium.PdfDocument(str(target)))
            if count > MAX_PDF_PAGES:
                shutil.rmtree(job_dir, ignore_errors=True)
                raise HTTPException(400, f"الملف يحتوي {count} صفحة، والحد {MAX_PDF_PAGES} صفحة.")
            total = count
        except HTTPException:
            raise
        except Exception:
            pass

    with JOBS_LOCK:
        JOBS[job_id] = {
            "status": "queued",
            "total": total,
            "done": 0,
            "pages": None,
            "outputs": None,
            "error": None,
            "created": time.time(),
        }

    threading.Thread(target=run_job, args=(job_id, target, job_dir / "out", suffix), daemon=True).start()
    return JSONResponse({"id": job_id, "status": "queued"})


@app.get("/api/jobs/{job_id}")
def job_status(job_id: str) -> JSONResponse:
    if not re.fullmatch(r"[0-9a-f]{32}", job_id) or job_id not in JOBS:
        raise HTTPException(404, "المهمة غير موجودة.")
    job = JOBS[job_id]
    payload = {
        "id": job_id,
        "status": job["status"],
        "done": job["done"],
        "total": job["total"],
    }
    if job["status"] == "error":
        payload["error"] = job["error"]
    if job["status"] == "done":
        payload["pages"] = job["pages"]
        payload["outputs"] = job["outputs"]
    return JSONResponse(payload)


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
