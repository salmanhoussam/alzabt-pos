/**
 * The edit screens of the phone page. A save here writes a DRAFT on the till; no product changes until the
 * owner applies the drafts at the desktop.
 *
 * Two tabs at the bottom, «إضافة صنف» and «تعديل الأصناف». The screens are shown and hidden in place, never
 * reloaded, so what is typed in the add form survives a visit to the list and back.
 *
 * 🔴 BACK NEVER LEAVES THE SESSION PAGE. Screens are history entries; one guard entry sits above the first
 * page. Browsers skip entries a page adds without a touch, so the guard is (re)added on the next touch.
 *
 * Every value from the till is written with `textContent`, never as markup.
 */

export const PHONE_EDIT_CSS = `
  .secondary { background:var(--card); color:var(--fg); border:1px solid var(--line); }
  .edit-view { padding-bottom:2rem; }
  .chips { display:flex; flex-wrap:wrap; gap:.4rem; margin:.8rem 0; }
  .chips button { width:auto; margin:0; padding:.45rem .7rem; font-size:.85rem; }
  .chips button[aria-pressed=false] { background:var(--card); color:var(--fg); border:1px solid var(--line); }
  .row-item { text-align:start; margin:.4rem 0; }
  .pager { display:flex; gap:.6rem; margin-top:.8rem; }
  .pager[hidden] { display:none; }
  #itemPhoto { width:100%; max-height:14rem; object-fit:contain; margin-top:.5rem; }
  .pending-row { border-color:var(--accent); border-width:2px; }
  body { padding-bottom:14rem; }
  .tabs { display:flex; gap:.6rem; max-width:34rem; margin:.6rem auto 0; }
  .tabs button { flex:1; margin:0; padding:.7rem .4rem; font-size:.95rem; }
  .tabs button[aria-pressed=false] { background:var(--card); color:var(--fg); border:1px solid var(--line); }
  #editList h2 { font-size:1.3rem; margin:1rem 0; }
  #editItem h2 { font-size:1.1rem; margin:.9rem 0 0; }
  body.editing form#f, body.editing header, body.editing footer #save, body.editing #multi-status { display:none; }
  body.final .edit-view, body.saved .edit-view { display:none; }
`;

/** Lives in the bottom bar: the save of the edit screen, then the two tabs. */
export const PHONE_EDIT_BAR = `<button id="itemSave" type="button" data-testid="phone-edit-save" hidden>حفظ التعديل</button>
  <div class="tabs">
    <button id="tabAdd" type="button" aria-pressed="true" data-testid="phone-tab-add">➕ إضافة صنف</button>
    <button id="editOpen" type="button" aria-pressed="false" data-testid="phone-edit-open">✏️ تعديل الأصناف</button>
  </div>`;

export const PHONE_EDIT_MARKUP = `
  <section id="editList" class="edit-view" hidden>
    <h2>تعديل الأصناف</h2>
    <p id="editPending" class="note" data-testid="phone-edit-pending"></p>
    <input id="editSearch" type="text" maxlength="200" placeholder="ابحث بالاسم أو الرمز أو الباركود" data-testid="phone-edit-search">
    <div class="media-row">
      <label class="btn-file" for="e-find">📷 دوّر بصورة الباركود</label>
      <input id="e-find" type="file" accept="image/*" capture="environment" hidden>
    </div>
    <div id="editChips" class="chips"></div>
    <p id="editStatus" class="note" role="status" data-testid="phone-edit-status"></p>
    <div id="editRows" data-testid="phone-edit-rows"></div>
    <div id="editPager" class="pager" hidden>
      <button id="editPrev" type="button" class="secondary" data-testid="phone-edit-prev">السابق</button>
      <button id="editNext" type="button" class="secondary" data-testid="phone-edit-next">التالي</button>
    </div>
  </section>

  <section id="editItem" class="edit-view" hidden>
    <button type="button" class="secondary" data-back data-testid="phone-edit-back-list">→ رجوع للقائمة</button>
    <h2 id="itemName" data-testid="phone-edit-name"></h2>
    <p id="itemNotice" class="note bad" hidden data-testid="phone-edit-notice"></p>
    <div id="itemForm" hidden>
      <label for="e-nameAr">الاسم بالعربية</label><input id="e-nameAr" type="text" data-testid="phone-edit-nameAr">
      <label for="e-price">السعر</label><input id="e-price" type="text" class="ltr" inputmode="decimal" data-testid="phone-edit-price">
      <div id="confirmWrap" class="check" hidden>
        <input id="e-confirm" type="checkbox" data-testid="phone-edit-confirm"><label for="e-confirm" style="margin:0">السعر مؤكَّد (شيل علامة المراجعة)</label>
      </div>
      <label>الصورة</label>
      <img id="itemPhoto" alt="" hidden data-testid="phone-edit-photo">
      <div class="media-row">
        <label class="btn-file" for="e-photoTake">📷 التقط صورة</label>
        <input id="e-photoTake" type="file" accept="image/*" capture="environment" data-testid="phone-edit-photo-input" hidden>
        <label class="btn-file" for="e-photoPick">🖼 اختر صورة</label>
        <input id="e-photoPick" type="file" accept="image/*" hidden>
      </div>
      <p id="e-photoStatus" class="note" data-testid="phone-edit-photo-status"></p>
      <label for="e-brand">الماركة</label><input id="e-brand" type="text" list="e-brands" data-testid="phone-edit-brand"><datalist id="e-brands"></datalist>
      <label for="e-categoryId">التصنيف</label><select id="e-categoryId" data-testid="phone-edit-category"></select>
      <label for="e-newCategory">أو تصنيف جديد</label><input id="e-newCategory" type="text" maxlength="100" data-testid="phone-edit-newCategory">
      <label for="e-barcode">الباركود</label><input id="e-barcode" type="text" class="ltr" inputmode="numeric" data-testid="phone-edit-barcode">
      <div class="media-row">
        <label class="btn-file" for="e-scan">📷 صوّر الباركود</label>
        <input id="e-scan" type="file" accept="image/*" capture="environment" hidden>
      </div>
      <label for="e-descriptionAr">الوصف بالعربية</label><textarea id="e-descriptionAr" data-testid="phone-edit-descAr"></textarea>
      <label for="e-nameEn">الاسم بالإنجليزية</label><input id="e-nameEn" type="text" class="ltr">
      <label for="e-baseUnit">الوحدة</label><select id="e-baseUnit"></select>
      <label for="e-sku">رمز الصنف (SKU)</label><input id="e-sku" type="text" class="ltr">
      <label for="e-descriptionEn">الوصف بالإنجليزية</label><textarea id="e-descriptionEn" class="ltr"></textarea>
      <div class="check"><input id="e-isOnlineVisible" type="checkbox"><label for="e-isOnlineVisible" style="margin:0">يظهر في الكاتالوج الإلكتروني</label></div>
      <p id="itemStatus" class="note" role="status" data-testid="phone-edit-item-status"></p>
      <p class="note">البيع بيضل على القديم لحد ما تطبّق التعديلات من الكمبيوتر.</p>
    </div>
  </section>
`;

/** Back handling for every multi-product phone page, with or without the edit screens. */
export const PHONE_BACK_SCRIPT = `
(function () {
  "use strict";
  var armed = false;
  function arm() {
    if (armed) return;
    armed = true;
    if (!history.state) history.pushState({ v: "add" }, "");
  }
  function view(v) { if (window.phoneView) window.phoneView(v); }
  history.replaceState(null, "");
  ["click", "keydown", "touchend"].forEach(function (name) { document.addEventListener(name, arm, true); });
  window.addEventListener("popstate", function (e) {
    var v = e.state && e.state.v;
    if (!v) {
      history.pushState({ v: "add" }, "");
      armed = false;
      view("add");
      var status = document.getElementById("multi-status");
      status.textContent = "أنت على الصفحة الأولى. للخروج اضغط «إنهاء الجلسة» في الأسفل.";
      status.scrollIntoView({ block: "center" });
      return;
    }
    if (v === "item") { history.back(); return; }
    view(v);
  });
})();
`;

export const PHONE_EDIT_SCRIPT = `
(function () {
  "use strict";
  var FILTERS = [["all","الكل"],["priceReview","سعر للمراجعة"],["noPhoto","بلا صورة"],["noBrand","بلا ماركة"],["noCategory","بلا تصنيف"]];
  var $ = function (id) { return document.getElementById(id); };
  var query = { filter: "all", search: "", page: 0 };
  var listRun = 0, itemRun = 0, timer = null;

  var current = "add", item = null, newPhoto = false, busy = false;

  // The edit save sits in the bottom bar, so it is shown only over a loaded item.
  function bar() {
    $("itemSave").hidden = current !== "item" || item === null;
    $("tabAdd").setAttribute("aria-pressed", String(current === "add"));
    $("editOpen").setAttribute("aria-pressed", String(current !== "add"));
  }

  function show(view) {
    current = view;
    bar();
    document.body.classList.toggle("editing", view !== "add");
    $("editList").hidden = view !== "list";
    $("editItem").hidden = view !== "item";
  }

  // Called by the Back handling below.
  window.phoneView = function (v) {
    show(v);
    if (v === "list") load();
  };

  function ask(what, payload, done) {
    var xhr = new XMLHttpRequest();
    xhr.open("POST", window.location.pathname + "/edit/" + what, true);
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.timeout = 30000;
    xhr.onload = function () {
      var res = null;
      try { res = JSON.parse(xhr.responseText); } catch (e) { res = null; }
      if (xhr.status === 200 && res && res.ok) { done(res, null); return; }
      if (xhr.status === 404) { window.phoneEnded(res && res.message); return; }
      done(null, (res && res.message) || "تعذّر التحميل.");
    };
    xhr.onerror = xhr.ontimeout = xhr.onabort = function () { done(null, "انقطع الاتصال بالصندوق. حاول مرة أخرى."); };
    xhr.send(JSON.stringify(payload));
  }

  function load() {
    var run = ++listRun;
    $("editStatus").textContent = "جاري التحميل…";
    ask("list", query, function (res, error) {
      if (run !== listRun) return;
      var rows = $("editRows");
      rows.textContent = "";
      if (error) { $("editStatus").textContent = error; return; }
      query.page = res.page;
      $("editStatus").textContent = res.total + " صنف · صفحة " + (res.page + 1) + " من " + res.pageCount;
      $("editPending").textContent = res.pendingCount ? "تعديلات بانتظار التطبيق على الكمبيوتر: " + res.pendingCount : "";
      $("editPager").hidden = res.pageCount <= 1;
      $("editPrev").disabled = res.page === 0;
      $("editNext").disabled = res.page + 1 >= res.pageCount;
      $("editChips").textContent = "";
      FILTERS.forEach(function (f) {
        var chip = document.createElement("button");
        chip.type = "button";
        chip.textContent = f[1] + " (" + res.counts[f[0]] + ")";
        chip.setAttribute("aria-pressed", String(query.filter === f[0]));
        chip.setAttribute("data-testid", "phone-edit-filter-" + f[0]);
        chip.addEventListener("click", function () { query.filter = f[0]; query.page = 0; load(); });
        $("editChips").appendChild(chip);
      });
      res.rows.forEach(function (p) {
        var b = document.createElement("button");
        b.type = "button";
        b.className = "secondary row-item" + (p.pending ? " pending-row" : "");
        b.textContent = p.nameAr + " — " + p.priceDecimal + (p.pending ? " · معدَّل ✓" : "");
        b.setAttribute("data-testid", "phone-edit-row");
        b.addEventListener("click", function () { open(p.id); });
        rows.appendChild(b);
      });
    });
  }

  var TEXT = ["nameAr","nameEn","price","brand","categoryId","barcode","sku","baseUnit","descriptionAr","descriptionEn"];
  var UNITS = { piece: "حبة", box: "علبة", pack: "ربطة", kg: "كيلو", meter: "متر", other: "أخرى" };
  function option(select, value, label) {
    var o = document.createElement("option");
    o.value = value;
    o.textContent = label;
    select.appendChild(o);
  }

  function note(id, text, cls) {
    $(id).textContent = text;
    $(id).className = "note" + (cls ? " " + cls : "");
  }

  function fill(res) {
    var draft = res.draft && !res.draft.stale ? res.draft : null;
    var values = {};
    Object.keys(res.values).forEach(function (k) { values[k] = res.values[k]; });
    var changes = draft ? draft.changes : {};
    Object.keys(changes).forEach(function (k) { if (k in values) values[k] = changes[k]; });
    $("e-categoryId").textContent = "";
    option($("e-categoryId"), "", "بدون تصنيف");
    res.categories.forEach(function (c) { option($("e-categoryId"), c.id, c.nameAr); });
    $("e-baseUnit").textContent = "";
    res.units.forEach(function (u) { option($("e-baseUnit"), u, UNITS[u] || u); });
    $("e-brands").textContent = "";
    res.brands.forEach(function (b) { option($("e-brands"), b, ""); });
    TEXT.forEach(function (k) { $("e-" + k).value = values[k]; });
    $("e-isOnlineVisible").checked = values.isOnlineVisible === true;
    $("e-newCategory").value = changes.newCategory || "";
    $("confirmWrap").hidden = !res.item.priceNeedsReview;
    $("e-confirm").checked = changes.confirmPrice === true;
    $("e-scan").value = $("e-photoTake").value = $("e-photoPick").value = "";
    $("itemName").textContent = res.item.nameAr;
    $("itemNotice").hidden = !(res.draft && res.draft.stale);
    $("itemNotice").textContent = "تعديلك السابق ما عاد ينطبّق لأن الصنف تغيّر على الصندوق. هذه القيم الحالية.";
    note("e-photoStatus", draft && draft.hasPhoto ? "في صورة جديدة بانتظار التطبيق." : "", "");
    note("itemStatus", "", "");
    $("itemForm").hidden = false;
    bar();
  }

  function open(id) {
    history.pushState({ v: "item" }, "");
    show("item");
    window.scrollTo(0, 0);
    var run = ++itemRun;
    item = null;
    bar();
    newPhoto = false;
    $("itemName").textContent = "جاري التحميل…";
    $("itemForm").hidden = true;
    $("itemNotice").hidden = true;
    $("itemPhoto").hidden = true;
    $("itemPhoto").removeAttribute("src");
    ask("item", { id: id }, function (res, error) {
      if (run !== itemRun) return;
      if (error) { $("itemName").textContent = error; return; }
      item = res;
      fill(res);
      if (!res.item.hasPhoto && !(res.draft && res.draft.hasPhoto)) return;
      ask("photo", { id: id }, function (photo) {
        if (run !== itemRun || newPhoto || !photo || !photo.dataUrl) return;
        $("itemPhoto").src = photo.dataUrl;
        $("itemPhoto").hidden = false;
      });
    });
  }

  // The till normalises and reads images; the phone only sends the file the camera produced.
  function send(path, file, headers, done) {
    var xhr = new XMLHttpRequest();
    xhr.open("POST", window.location.pathname + path, true);
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.setRequestHeader("X-Phone-Product-Key", window.phoneProductKey());
    Object.keys(headers).forEach(function (k) { xhr.setRequestHeader(k, headers[k]); });
    xhr.timeout = 60000;
    xhr.onload = function () {
      var res = null;
      try { res = JSON.parse(xhr.responseText); } catch (e) { res = null; }
      if (xhr.status === 404) { window.phoneEnded(); return; }
      done(xhr.status === 200 && res && res.ok ? res : null, res && res.message);
    };
    xhr.onerror = xhr.ontimeout = xhr.onabort = function () { done(null, "انقطع الاتصال بالصندوق. حاول مرة أخرى."); };
    xhr.send(file);
  }

  function lock(on) {
    busy = on;
    $("itemSave").disabled = on;
  }

  function sendPhoto(input) {
    var file = input.files && input.files[0];
    if (!file || busy || !item) return;
    var run = itemRun;
    lock(true);
    note("e-photoStatus", "جارٍ إرسال الصورة…", "");
    send("/edit/upload", file, { "X-Phone-Edit-Item": item.item.id }, function (res, message) {
      lock(false);
      if (run !== itemRun) return;
      if (!res) { note("e-photoStatus", message || "حاول مرة أخرى", "bad"); return; }
      newPhoto = true;
      note("e-photoStatus", "الصورة وصلت. اضغط «حفظ التعديل».", "ok");
      var reader = new FileReader();
      reader.onload = function () {
        if (run !== itemRun || String(reader.result).indexOf("data:image/") !== 0) return;
        $("itemPhoto").src = reader.result;
        $("itemPhoto").hidden = false;
      };
      reader.readAsDataURL(file);
    });
  }

  function scan(input, done) {
    var file = input.files && input.files[0];
    if (!file || busy) return;
    lock(true);
    send("/barcode", file, {}, function (res, message) {
      lock(false);
      input.value = "";
      done(res && res.found ? res.value : null, message);
    });
  }

  function save() {
    if (busy || !item) return;
    var values = { isOnlineVisible: $("e-isOnlineVisible").checked };
    TEXT.forEach(function (k) { values[k] = $("e-" + k).value; });
    var run = itemRun;
    lock(true);
    note("itemStatus", "جارٍ الحفظ…", "");
    // Sending the same form again after a lost answer is safe: the till keeps one receipt per request key.
    ask("save", {
      id: item.item.id, requestKey: item.requestKey,
      draftId: item.draft ? item.draft.id : null, draftSeq: item.draft ? item.draft.seq : 0,
      revision: item.revision, values: values, newCategory: $("e-newCategory").value,
      confirmPrice: !$("confirmWrap").hidden && $("e-confirm").checked, usePhoto: newPhoto
    }, function (res, error) {
      lock(false);
      if (run !== itemRun) return;
      if (error) { note("itemStatus", error, "bad"); return; }
      history.back();
    });
  }

  $("itemSave").addEventListener("click", save);
  $("e-price").addEventListener("input", function () { if (!$("confirmWrap").hidden) $("e-confirm").checked = true; });
  ["e-photoTake", "e-photoPick"].forEach(function (id) { $(id).addEventListener("change", function () { sendPhoto($(id)); }); });
  $("e-scan").addEventListener("change", function () {
    scan($("e-scan"), function (value, message) {
      if (value) $("e-barcode").value = value;
      else note("itemStatus", message || "ما قدرنا نقرأ الباركود.", "bad");
    });
  });
  $("e-find").addEventListener("change", function () {
    scan($("e-find"), function (value, message) {
      if (!value) { note("editStatus", message || "ما قدرنا نقرأ الباركود.", "bad"); return; }
      $("editSearch").value = value;
      query.search = value;
      query.filter = "all";
      query.page = 0;
      load();
    });
  });

  function openList() {
    history.pushState({ v: "list" }, "");
    show("list");
    window.scrollTo(0, 0);
    load();
  }
  $("editOpen").addEventListener("click", function () {
    if (current === "add") openList();
    else if (current === "item") history.back();
    else window.scrollTo(0, 0);
  });
  $("tabAdd").addEventListener("click", function () {
    if (current === "item") history.go(-2);
    else if (current === "list") history.back();
  });
  Array.prototype.forEach.call(document.querySelectorAll("[data-back]"), function (b) {
    b.addEventListener("click", function () { history.back(); });
  });
  $("editSearch").addEventListener("input", function () {
    clearTimeout(timer);
    timer = setTimeout(function () { query.search = $("editSearch").value; query.page = 0; load(); }, 300);
  });
  $("editPrev").addEventListener("click", function () { query.page -= 1; load(); });
  $("editNext").addEventListener("click", function () { query.page += 1; load(); });

  // The landing page's «تعديل الأصناف» arrives here. Back from the list goes to the add form, as after a tap.
  if (window.location.hash === "#edit") {
    history.replaceState(null, "");
    history.pushState({ v: "add" }, "");
    openList();
  }
})();
`;
