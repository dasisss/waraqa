(function () {
  "use strict";

  var MAX_MB = 50;

  var state = {
    file: null,
    kind: null,
    bytes: null,
    objectUrl: null,
    pdfDoc: null,
    pages: [],
    outputs: {},
    current: 0,
    aborted: false,
    demo: false,
    engine: "waraqa",
    drive: false
  };

  var GCID_KEY = "mustakshaf_gcid";
  var gcid = localStorage.getItem(GCID_KEY) || "";
  var gsiLoaded = false;

  var el = {};
  [
    "dropzone", "pickBtn", "demoBtn", "fileInput", "working", "workTitle", "workSub",
    "progressBar", "cancelBtn", "errorBox", "errorMsg", "retryBtn", "resultView",
    "resultTitle", "resultFile", "copyBtn", "txtBtn", "docxBtn", "epubBtn", "mdBtn",
    "jsonBtn", "newBtn", "prevBtn", "nextBtn", "pagerLabel", "compareToggle",
    "resultGrid", "pagePane", "pageHolder", "pageCanvas", "pageImg", "pageEmpty",
    "magnifier", "searchInput", "matchInfo", "textScroll", "toast",
    "engineWaraqa", "engineDrive", "driveWarn", "driveWarnBtn", "dzHint",
    "gcidDialog", "gcidInput", "gcidCancel", "gcidSave"
  ].forEach(function (id) { el[id] = document.getElementById(id); });

  function toast(message) {
    el.toast.textContent = message;
    el.toast.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.toast.hidden = true; }, 2200);
  }

  function stripMarkdown(md) {
    return md
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/__([^_]+)__/g, "$1")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/^\s*[-*]\s+/gm, "• ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function allText() {
    return state.pages.map(function (p) { return p.text; }).join("\n\n");
  }

  function baseName() {
    if (state.demo) return "المستكشف";
    if (!state.file) return "المستكشف";
    return state.file.name.replace(/\.[^.]+$/, "");
  }

  function download(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function downloadFromServer(key, ext) {
    var url = state.outputs[key];
    if (!url) { toast("هذه الصيغة غير متاحة لهذا الملف"); return; }
    var a = document.createElement("a");
    a.href = url;
    a.download = baseName() + "." + ext;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function showView(view) {
    el.resultView.hidden = view !== "result";
    document.getElementById("homeView").hidden = view === "result";
  }

  function setWorking(title, sub) {
    el.dropzone.hidden = true;
    el.working.hidden = false;
    el.errorBox.hidden = true;
    el.workTitle.textContent = title;
    el.workSub.textContent = sub || "";
  }

  function setProgress(ratio) {
    el.progressBar.style.width = Math.round(ratio * 100) + "%";
  }

  function showError(message) {
    el.dropzone.hidden = true;
    el.working.hidden = true;
    el.errorBox.hidden = false;
    el.errorMsg.textContent = message;
  }

  function resetHome() {
    el.dropzone.hidden = false;
    el.working.hidden = true;
    el.errorBox.hidden = true;
    setProgress(0);
    state.aborted = false;
  }

  function validateFile(file) {
    var okTypes = ["application/pdf", "image/jpeg", "image/png"];
    var okNames = /\.(pdf|jpe?g|png)$/i;
    if (!okTypes.includes(file.type) && !okNames.test(file.name)) {
      showError("صيغة غير مدعومة. اختر ملف PDF أو صورة JPG أو PNG.");
      return false;
    }
    if (file.size > MAX_MB * 1024 * 1024) {
      showError("الملف أكبر من الحد المسموح (" + MAX_MB + " ميغابايت).");
      return false;
    }
    return true;
  }

  function extract(file) {
    var form = new FormData();
    form.append("file", file);
    return fetch("/api/extract", { method: "POST", body: form }).then(function (res) {
      return res.text().then(function (raw) {
        var data = null;
        try { data = JSON.parse(raw); } catch (e) { data = null; }
        if (!res.ok) {
          var detail = data && data.detail;
          var message = typeof detail === "string" && detail
            ? detail
            : "حدث خطأ غير متوقع في الخادم أثناء معالجة الملف (رمز " + res.status + ").";
          throw new Error(message);
        }
        if (!data) throw new Error("رد غير صالح من الخادم.");
        return data;
      });
    });
  }

  function pollJob(jobId) {
    return new Promise(function (resolve, reject) {
      var failures = 0;
      function tick() {
        if (state.aborted) { reject(new Error("cancelled")); return; }
        fetch("/api/jobs/" + jobId).then(function (res) {
          if (!res.ok) throw new Error("انتهت صلاحية المهمة.");
          return res.json();
        }).then(function (job) {
          if (job.status === "done") { resolve(job); return; }
          if (job.status === "error") { reject(new Error(job.error || "خطأ غير معروف.")); return; }
          if (job.total) {
            setProgress(Math.min(job.done / job.total, 0.99));
            setWorking("جارٍ استخراج النص…", "الصفحة " + Math.min(job.done + 1, job.total) + " من " + job.total + " — أبقِ هذه الصفحة مفتوحة.");
          } else {
            setProgress(0.5);
            setWorking("جارٍ استخراج النص…", "أبقِ هذه الصفحة مفتوحة حتى ينتهي الاستخراج.");
          }
          failures = 0;
          setTimeout(tick, 1500);
        }).catch(function (err) {
          if (state.aborted) { reject(new Error("cancelled")); return; }
          failures++;
          if (failures > 10) { reject(new Error("فقدنا الاتصال بالخادم. تأكد أنه يعمل ثم أعد المحاولة.")); return; }
          setTimeout(tick, 2000);
        });
      }
      tick();
    });
  }

  function setEngine(engine) {
    state.engine = engine;
    el.engineWaraqa.classList.toggle("active", engine === "waraqa");
    el.engineDrive.classList.toggle("active", engine === "drive");
    el.driveWarn.hidden = engine !== "drive" || !!gcid;
    el.dzHint.textContent = engine === "drive"
      ? "PDF أو JPG أو PNG، حتى 50 ميغابايت و1000 صفحة. يُرفع الملف إلى Google Drive بإذنك ويُحذف منه فور الاستخراج."
      : "PDF أو JPG أو PNG، حتى 50 ميغابايت و1000 صفحة. مخصّص للعربية ويحافظ على التشكيل.";
  }

  function openGcidDialog() {
    el.gcidInput.value = gcid;
    el.gcidDialog.hidden = false;
    el.gcidInput.focus();
  }

  function closeGcidDialog() {
    el.gcidDialog.hidden = true;
  }

  function saveGcid() {
    gcid = el.gcidInput.value.trim();
    if (gcid) localStorage.setItem(GCID_KEY, gcid);
    else localStorage.removeItem(GCID_KEY);
    el.driveWarn.hidden = state.engine !== "drive" || !!gcid;
    closeGcidDialog();
  }

  function loadGsi(callback) {
    if (window.google && window.google.accounts && window.google.accounts.oauth2) { callback(); return; }
    if (gsiLoaded) { callback(); return; }
    gsiLoaded = true;
    var script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.onload = callback;
    script.onerror = function () {
      gsiLoaded = false;
      showError("تعذّر تحميل مكوّن تسجيل الدخول من Google. تحقق من اتصالك بالإنترنت.");
    };
    document.head.appendChild(script);
  }

  function getDriveToken() {
    return new Promise(function (resolve, reject) {
      loadGsi(function () {
        try {
          var client = window.google.accounts.oauth2.initTokenClient({
            client_id: gcid,
            scope: "https://www.googleapis.com/auth/drive.file",
            callback: function (resp) {
              if (resp.error) {
                reject(new Error(resp.error === "popup_closed_by_user"
                  ? "أُلغي طلب الإذن من Google."
                  : "تعذّر الحصول على إذن Google: " + resp.error));
              } else {
                resolve(resp.access_token);
              }
            },
            error_callback: function (err) {
              reject(new Error("تعذّر تسجيل الدخول إلى Google: " + (err.type || err.message || "خطأ غير معروف")));
            }
          });
          client.requestAccessToken();
        } catch (err) {
          reject(new Error("معرّف عميل Google غير صالح. تأكد منه ثم أعد المحاولة."));
        }
      });
    });
  }

  function driveApi(method, url, body, headers) {
    return fetch(url, {
      method: method,
      headers: Object.assign({ Authorization: "Bearer " + state.driveToken }, headers || {}),
      body: body || undefined
    }).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (raw) {
          var data = null;
          try { data = JSON.parse(raw); } catch (e) {}
          var message = data && data.error && data.error.message;
          throw new Error(message || "فشل طلب Google Drive (رمز " + res.status + ").");
        });
      }
      return res;
    });
  }

  function driveUpload(file, onProgress) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open("POST", "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id", true);
      xhr.setRequestHeader("Authorization", "Bearer " + state.driveToken);
      xhr.setRequestHeader("Content-Type", "application/json; charset=UTF-8");
      xhr.setRequestHeader("X-Upload-Content-Type", file.type || "application/octet-stream");
      xhr.onload = function () {
        if (xhr.status !== 200) {
          reject(new Error("فشل بدء الرفع إلى Google Drive (رمز " + xhr.status + ")."));
          return;
        }
        var sessionUrl = xhr.getResponseHeader("Location") || xhr.getResponseHeader("location");
        if (!sessionUrl) { reject(new Error("لم يصل رابط الرفع من Google.")); return; }
        var put = new XMLHttpRequest();
        put.open("PUT", sessionUrl, true);
        put.setRequestHeader("Content-Type", file.type || "application/octet-stream");
        put.upload.onprogress = function (e) {
          if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
        };
        put.onload = function () {
          if (put.status === 200 || put.status === 201) {
            try { resolve(JSON.parse(put.responseText).id); }
            catch (e) { reject(new Error("رد غير متوقع من Google بعد الرفع.")); }
          } else {
            reject(new Error("فشل رفع الملف إلى Google Drive (رمز " + put.status + ")."));
          }
        };
        put.onerror = function () { reject(new Error("انقطع الاتصال أثناء الرفع إلى Google.")); };
        put.send(file);
      };
      xhr.onerror = function () { reject(new Error("تعذّر الاتصال بـ Google.")); };
      xhr.send(JSON.stringify({ name: file.name, mimeType: file.type || "application/octet-stream" }));
    });
  }

  function driveOcrCopy(fileId, title) {
    return driveApi("POST",
      "https://www.googleapis.com/drive/v3/files/" + fileId + "/copy?fields=id",
      JSON.stringify({ name: title + " — مستكشف", mimeType: "application/vnd.google-apps.document" }),
      { "Content-Type": "application/json" }
    ).then(function (res) { return res.json(); }).then(function (data) {
      if (!data.id) throw new Error("لم يُنشأ مستند Google Doc من الملف.");
      return data.id;
    });
  }

  function driveExportText(docId, attempt) {
    attempt = attempt || 0;
    return driveApi("GET", "https://www.googleapis.com/drive/v3/files/" + docId + "/export?mimeType=text/plain")
      .then(function (res) { return res.text(); })
      .catch(function (err) {
        var retryable = /رمز 50[23]/.test(err.message);
        if (retryable && attempt < 8) {
          return new Promise(function (r) { setTimeout(r, 3000); }).then(function () {
            return driveExportText(docId, attempt + 1);
          });
        }
        throw err;
      });
  }

  function driveDelete(fileId) {
    driveApi("DELETE", "https://www.googleapis.com/drive/v3/files/" + fileId).catch(function () {});
  }

  function handleDriveFile(file) {
    state.file = file;
    state.kind = /\.pdf$/i.test(file.name) || file.type === "application/pdf" ? "pdf" : "image";
    state.demo = false;
    state.drive = true;
    state.aborted = false;
    state.pdfDoc = null;
    state.pages = [];
    state.outputs = {};
    state.current = 0;
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = URL.createObjectURL(file);

    setWorking("جارٍ طلب الإذن من Google…", "ستظهر نافذة Google للموافقة عند أول استخدام.");
    setProgress(0.02);

    file.arrayBuffer().then(function (buffer) {
      state.bytes = new Uint8Array(buffer);
      return getDriveToken();
    }).then(function (token) {
      state.driveToken = token;
      setWorking("جارٍ رفع الملف إلى Google Drive…", "سيُحذف الملف من Drive فور انتهاء الاستخراج.");
      setProgress(0.05);
      return driveUpload(file, function (ratio) { setProgress(0.05 + ratio * 0.45); });
    }).then(function (fileId) {
      setWorking("جارٍ استخراج النص على Google Drive…", "قد يستغرق الملف الكبير عدة دقائق.");
      setProgress(0.55);
      state.driveFileId = fileId;
      return driveOcrCopy(fileId, baseName());
    }).then(function (docId) {
      state.driveDocId = docId;
      return driveExportText(docId);
    }).then(function (text) {
      driveDelete(state.driveFileId);
      driveDelete(state.driveDocId);
      state.driveFileId = null;
      state.driveDocId = null;
      setProgress(1);
      var parts = text.split("\f").map(function (t) { return t.trim(); }).filter(function (t) { return t.length; });
      state.pages = parts.length > 1
        ? parts.map(function (t, i) { return { page: i + 1, text: t }; })
        : [{ page: 1, text: text.trim() }];
      state.outputs = {};
      if (!state.pages.some(function (p) { return p.text.length; })) {
        throw new Error("لم يُعثر على نص واضح في الملف عبر Google Drive؛ قد تكون صفحاته مصوَّرة بجودة منخفضة.");
      }
      enterResults();
    }).catch(function (err) {
      if (state.driveFileId) driveDelete(state.driveFileId);
      if (state.driveDocId) driveDelete(state.driveDocId);
      state.driveFileId = null;
      state.driveDocId = null;
      if (state.aborted) return;
      showError(err.message === "Failed to fetch"
        ? "تعذّر الاتصال بـ Google. تحقق من اتصالك بالإنترنت ثم أعد المحاولة."
        : (err.message || "تعذّر الاستخراج عبر Google Drive."));
    });
  }

  function handleFile(file) {
    if (!validateFile(file)) return;
    if (state.engine === "drive") { handleDriveFile(file); return; }
    state.drive = false;
    state.file = file;
    state.kind = /\.pdf$/i.test(file.name) || file.type === "application/pdf" ? "pdf" : "image";
    state.demo = false;
    state.aborted = false;
    state.pdfDoc = null;
    state.pages = [];
    state.outputs = {};
    state.current = 0;
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = URL.createObjectURL(file);

    setWorking("جارٍ رفع الملف…", "أبقِ هذه الصفحة مفتوحة حتى ينتهي الاستخراج.");
    setProgress(0.05);

    file.arrayBuffer().then(function (buffer) {
      state.bytes = new Uint8Array(buffer);
      return extract(file);
    }).then(function (data) {
      if (state.aborted) return;
      if (data.pages) {
        setProgress(1);
        state.pages = data.pages;
        state.outputs = data.outputs || {};
      } else if (data.id) {
        return pollJob(data.id).then(function (job) {
          setProgress(1);
          state.pages = job.pages || [];
          state.outputs = job.outputs || {};
        });
      } else {
        throw new Error("رد غير متوقع من الخادم.");
      }
      if (!state.pages.length) throw new Error("لم تُعالَج أي صفحة من الملف؛ تأكد أنه ملف PDF أو صورة سليم ثم أعد المحاولة.");
      var hasText = state.pages.some(function (p) { return (p.text || "").trim().length; });
      if (!hasText) throw new Error("لم يُعثر على نص واضح في الملف؛ قد تكون صفحاته مصوَّرة بجودة منخفضة أو مكتوبة بخط يد.");
      enterResults();
    }).catch(function (err) {
      if (state.aborted || err.message === "cancelled") return;
      showError(err.message === "Failed to fetch"
        ? "تعذّر الاتصال بالخادم. تأكد من أن الخادم يعمل ثم أعد المحاولة."
        : (err.message || "تعذّر استخراج النص."));
    });
  }

  function loadDemo() {
    state.file = null;
    state.kind = null;
    state.demo = true;
    state.pdfDoc = null;
    state.current = 0;
    state.outputs = {};
    state.pages = [
      { page: 1, text: "حلقة الفجر\n\nبعد صلاة الفجر، كنت أجلس بجوار أبي في حلقة القرآن.\n\nيفتح المصحف، ويضع إصبعه تحت كل كلمةٍ أقرؤها.\n\nومع مرور السنين، لم يعد أبي يرى الحروف بوضوح." },
      { page: 2, text: "واليوم، نجلس في المكان نفسه.\n\nيقرأ أبي، وأضع إصبعي تحت كل كلمة.\n\nوالضوء يدخل من النافذة، كما كان يدخل قبل ثلاثين عامًا." },
      { page: 3, text: "قال لي ذات يوم: «العين التي تقرأ كلمةٍ واحدةٍ بتمعّن، خيرٌ من العين التي تقرأ صفحةً بعجلة.»\n\nفهمتُ حينها أن القراءة رحلة، لا سباقًا." }
    ];
    enterResults();
    toast("هذا مثال توضيحي بنص جاهز");
  }

  function enterResults() {
    showView("result");
    el.resultTitle.textContent = state.demo ? "حلقة الفجر — نص مستخرج" : baseName() + " — نص مستخرج";
    el.resultFile.textContent = state.demo
      ? "مثال توضيحي · " + state.pages.length + " صفحات"
      : (state.file.name + " · " + state.pages.length + " صفحة" + (state.drive ? " · عبر Google Drive" : " · محرك ورقة"));
    el.compareToggle.checked = false;
    updateGridLayout();
    renderPage();
  }

  function updateGridLayout() {
    el.resultGrid.classList.toggle("no-compare", !el.compareToggle.checked);
    if (!el.compareToggle.checked) return;
    if (state.demo) {
      el.pageCanvas.hidden = true;
      el.pageImg.hidden = true;
      el.pageEmpty.hidden = false;
      el.pageEmpty.textContent = "المثال توضيحي بلا صورة صفحة";
      return;
    }
    if (state.kind === "image") {
      el.pageCanvas.hidden = true;
      el.pageEmpty.hidden = true;
      el.pageImg.hidden = false;
      el.pageImg.src = state.objectUrl;
      return;
    }
    el.pageImg.hidden = true;
    el.pageEmpty.hidden = true;
    renderPdfPage();
  }

  function renderPdfPage() {
    if (!state.pdfDoc) {
      loadPdfDoc(state.bytes).then(function (pdf) {
        state.pdfDoc = pdf;
        renderPdfPage();
      }).catch(function () {
        el.pageCanvas.hidden = true;
        el.pageEmpty.hidden = false;
        el.pageEmpty.textContent = "تعذّر عرض صورة الصفحة";
      });
      return;
    }
    var pageNumber = Math.min(state.current + 1, state.pdfDoc.numPages);
    state.pdfDoc.getPage(pageNumber).then(function (page) {
      var holderWidth = el.pageHolder.clientWidth - 28;
      var base = page.getViewport({ scale: 1 });
      var scale = Math.min(Math.max(holderWidth / base.width, 0.4), 2.2);
      var viewport = page.getViewport({ scale: scale });
      var canvas = el.pageCanvas;
      canvas.hidden = false;
      el.pageEmpty.hidden = true;
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      page.render({ canvasContext: canvas.getContext("2d"), viewport: viewport });
    }).catch(function () {
      el.pageCanvas.hidden = true;
      el.pageEmpty.hidden = false;
      el.pageEmpty.textContent = "تعذّر عرض صورة الصفحة";
    });
  }

  function loadPdfDoc(bytes) {
    if (!window.pdfjsLib) throw new Error("تعذّر تحميل عارض PDF");
    pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
    return pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
  }

  function renderPage() {
    var total = state.pages.length;
    if (!total) return;
    if (state.current >= total) state.current = total - 1;
    el.pagerLabel.textContent = (state.current + 1) + " / " + total;
    el.prevBtn.disabled = state.current === 0;
    el.nextBtn.disabled = state.current === total - 1;

    var page = state.pages[state.current];
    var scroll = el.textScroll;
    scroll.textContent = "";
    page.text.split("\n").forEach(function (line, lineIndex, lines) {
      line.split(/(\s+)/).forEach(function (token) {
        if (/^\s+$/.test(token) || !token) {
          scroll.appendChild(document.createTextNode(token));
          return;
        }
        var span = document.createElement("span");
        span.className = "word";
        span.textContent = token;
        span.addEventListener("click", function () { zoomWord(token); });
        scroll.appendChild(span);
      });
      if (lineIndex < lines.length - 1) scroll.appendChild(document.createTextNode("\n"));
    });

    el.magnifier.hidden = true;
    el.matchInfo.textContent = "";
    if (el.compareToggle.checked) updateGridLayout();
    applySearch();
  }

  function zoomWord(word) {
    var cleaned = word.replace(/[^\p{L}\p{N}]/gu, "");
    if (!cleaned) return;
    el.magnifier.textContent = cleaned;
    el.magnifier.hidden = false;
  }

  function applySearch() {
    var query = el.searchInput.value.trim();
    var scroll = el.textScroll;
    var marks = scroll.querySelectorAll("mark");
    marks.forEach(function (m) {
      var parent = m.parentNode;
      while (m.firstChild) parent.insertBefore(m.firstChild, m);
      parent.removeChild(m);
      parent.normalize();
    });
    if (!query) { el.matchInfo.textContent = ""; return; }

    var walker = document.createTreeWalker(scroll, NodeFilter.SHOW_TEXT);
    var textNodes = [];
    while (walker.nextNode()) textNodes.push(walker.currentNode);

    var lower = query.toLowerCase();
    var count = 0;
    textNodes.forEach(function (node) {
      var text = node.nodeValue;
      var lowerText = text.toLowerCase();
      var index = lowerText.indexOf(lower);
      if (index === -1) return;
      var frag = document.createDocumentFragment();
      var pos = 0;
      while (index !== -1) {
        frag.appendChild(document.createTextNode(text.slice(pos, index)));
        var mark = document.createElement("mark");
        mark.textContent = text.slice(index, index + query.length);
        frag.appendChild(mark);
        count++;
        pos = index + query.length;
        index = lowerText.indexOf(lower, pos);
      }
      frag.appendChild(document.createTextNode(text.slice(pos)));
      node.parentNode.replaceChild(frag, node);
    });

    el.matchInfo.textContent = count ? count + " نتيجة" : "لا نتائج";
    var first = scroll.querySelector("mark");
    if (first) first.scrollIntoView({ block: "center" });
  }

  function copyText() {
    var text = allText();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast("تم نسخ النص"); });
    } else {
      var area = document.createElement("textarea");
      area.value = text;
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
      toast("تم نسخ النص");
    }
  }

  function downloadTxt() {
    download(new Blob([allText()], { type: "text/plain;charset=utf-8" }), baseName() + ".txt");
  }

  function downloadJson() {
    var payload = {
      tool: "المستكشف",
      file: state.demo ? "مثال" : state.file.name,
      pages: state.pages
    };
    download(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }), baseName() + ".json");
  }

  function startNew() {
    state.aborted = true;
    state.pages = [];
    state.outputs = {};
    state.file = null;
    state.pdfDoc = null;
    state.drive = false;
    el.searchInput.value = "";
    showView("home");
    resetHome();
  }

  el.engineWaraqa.addEventListener("click", function () { setEngine("waraqa"); });
  el.engineDrive.addEventListener("click", function () {
    setEngine("drive");
    if (!gcid) openGcidDialog();
  });
  el.driveWarnBtn.addEventListener("click", openGcidDialog);
  el.gcidCancel.addEventListener("click", closeGcidDialog);
  el.gcidSave.addEventListener("click", saveGcid);
  el.gcidInput.addEventListener("keydown", function (e) { if (e.key === "Enter") saveGcid(); });
  el.gcidDialog.addEventListener("click", function (e) { if (e.target === el.gcidDialog) closeGcidDialog(); });

  el.dropzone.addEventListener("click", function (e) {
    if (e.target.closest("button")) return;
    el.fileInput.click();
  });
  el.dropzone.addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); el.fileInput.click(); }
  });
  el.pickBtn.addEventListener("click", function () { el.fileInput.click(); });
  el.demoBtn.addEventListener("click", loadDemo);
  el.fileInput.addEventListener("change", function () {
    if (el.fileInput.files.length) handleFile(el.fileInput.files[0]);
    el.fileInput.value = "";
  });

  ["dragenter", "dragover"].forEach(function (name) {
    el.dropzone.addEventListener(name, function (e) {
      e.preventDefault();
      el.dropzone.classList.add("drag");
    });
  });
  ["dragleave", "drop"].forEach(function (name) {
    el.dropzone.addEventListener(name, function (e) {
      e.preventDefault();
      el.dropzone.classList.remove("drag");
    });
  });
  el.dropzone.addEventListener("drop", function (e) {
    if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
  });

  el.cancelBtn.addEventListener("click", startNew);
  el.retryBtn.addEventListener("click", startNew);
  el.newBtn.addEventListener("click", startNew);

  el.prevBtn.addEventListener("click", function () {
    if (state.current > 0) { state.current--; renderPage(); }
  });
  el.nextBtn.addEventListener("click", function () {
    if (state.current < state.pages.length - 1) { state.current++; renderPage(); }
  });

  el.compareToggle.addEventListener("change", updateGridLayout);
  el.searchInput.addEventListener("input", applySearch);

  el.copyBtn.addEventListener("click", copyText);
  el.txtBtn.addEventListener("click", downloadTxt);
  el.jsonBtn.addEventListener("click", downloadJson);
  el.docxBtn.addEventListener("click", function () { downloadFromServer("docx", "docx"); });
  el.epubBtn.addEventListener("click", function () { downloadFromServer("epub", "epub"); });
  el.mdBtn.addEventListener("click", function () { downloadFromServer("md", "md"); });

  document.addEventListener("keydown", function (e) {
    if (el.resultView.hidden) return;
    if (e.target === el.searchInput) return;
    if (e.key === "ArrowLeft" && !el.nextBtn.disabled) el.nextBtn.click();
    if (e.key === "ArrowRight" && !el.prevBtn.disabled) el.prevBtn.click();
  });
})();
