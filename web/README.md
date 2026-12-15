# المستكشف — واجهة ويب لورقة (Waraqa)

موقع عربي لاستخراج النص من الصور وملفات PDF (OCR) بمحركين: [ورقة (Waraqa)](https://github.com/ieasybooks/waraqa) — OCR عربي محلي على المعالج يحافظ على التشكيل، وGoogle Drive لاستخراج النص من المتصفح مباشرة مع حذف الملف من Drive فور انتهاء المهمة.

## المزايا

- واجهة عربية كاملة (RTL): رفع الملف، تصفّح النص صفحةً صفحة، تكبير أي كلمة، وبحث داخل النص.
- محرك «ورقة»: استخراج محلي خالص على الخادم، دون إنترنت ودون مفاتيح API.
- محرك «Google Drive»: الرفع إلى Drive بحساب المستخدم، الاستخراج، ثم حذف الملف من Drive تلقائيًا — يعمل حتى لو كانت الواجهة مستضافة دون خادم.
- مقارنة الصفحة بالنص جنباً إلى جنب (معاينة صفحة PDF عبر pdf.js في المتصفح).
- PDF حتى 50 ميغابايت و1000 صفحة، وصور JPG/PNG.
- تنزيل النتيجة بصيغ TXT وDOCX وEPUB وMarkdown وJSON، وPDF قابل للبحث (محرك ورقة).
- خصوصية كاملة: يُحذف الملف المرفوع فور انتهاء المهمة، وتُحذف النتائج تلقائيًا بعد 30 دقيقة، وملفات Drive تُحذف بعد الاستخراج مباشرة.
- مثال توضيحي جاهز لتجربة واجهة النتائج دون رفع ملف.

## التشغيل

```bash
# من مجلد web/
pip install -r requirements.txt
python server.py
# ثم افتح http://localhost:8000
```

متغيرات البيئة:

| المتغير | الافتراضي | الوظيفة |
| --- | --- | --- |
| `PORT` | `8000` | منفذ الخادم |
| `WARAQA_WORKERS` | `4` | عدد أنوية المعالج لتسريع تحويل الكتب |
| `MUSTAKSHAF_MAX_PAGES` | `1000` | الحد الأقصى لصفحات PDF المقبولة |
| `MUSTAKSHAF_WARMUP` | `1` | تحميل نماذج المحرك عند بدء التشغيل (~224 MB أول مرة) |

ملاحظة: أول تشغيل يُنزّل نماذج ورقة تلقائيًا من Hugging Face، وما بعده يعمل دون اتصال.

## إعداد محرك Google Drive

يعمل هذا المحرك من متصفح المستخدم مباشرة دون أي خادم:

1. من [Google Cloud Console](https://console.cloud.google.com/apis/credentials) أنشئ «معرّف عميل OAuth» من نوع **Web application**.
2. أضف عنوان الموقع (مثل `http://localhost:8000` أو `https://your-domain.com`) ضمن **Authorized JavaScript origins**.
3. الصق المعرّف في حوار «معرّف عميل Google» داخل الموقع — يُحفظ في متصفح المستخدم فقط.

النطاق المطلوب من المستخدم هو `drive.file` فقط: صلاحية على الملفات التي ينشئها الموقع نفسه، لا يمكنه رؤية باقي ملفات Drive.

## النشر على الإنترنت

الخادم يحتاج استضافة تدعم Python (VPS، أو Render/Railway/Fly.io، أو أي خادم):

```bash
# بـ Docker من مجلد web/
docker build -t mustakshaf .
docker run -p 8000:8000 mustakshaf
```

ضع الخادم خلف وكيل عكسي مع HTTPS (nginx أو Caddy) ثم أضف عنوان النطاق إلى Authorized JavaScript origins في إعدادات معرّف Google.

ملاحظة: محرك Google Drive لا يحتاج خادمًا؛ يمكن استضافة الواجهة على أي استضافة ساكنة (مثل GitHub Pages) وسيبقى يعمل.

## بنية المجلد

```
server.py            خادم FastAPI يغلّف waraqa.book.convert
static/index.html    هيكل الصفحة
static/styles.css    التنسيق
static/app.js        منطق الرفع والعرض والتنزيل ومحرك Drive
requirements.txt     الاعتماديات
Dockerfile           صورة جاهزة للنشر
```

## واجهة البرمجة

- `POST /api/extract` — ملف PDF أو صورة (multipart)، يعيد رقم مهمة فورًا.
- `GET /api/jobs/{id}` — حالة المهمة والتقدم، ثم نص كل صفحة وروابط الملفات الناتجة.
- `GET /api/files/{id}/{name}` — تنزيل نتيجة (`book.docx`، `book.epub`، `book.md`، `book.txt`، `book.html`، `book.jsonl`، `searchable.pdf`).
