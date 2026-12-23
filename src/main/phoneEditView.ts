/**
 * The edit screens of the phone page (slice E1: browse and open; nothing is written).
 *
 * One home page: the add form, with «تعديل صنف» under it. The screens are shown and hidden in place, never
 * reloaded, so what is typed in the add form survives a visit to the list and back.
 *
 * 🔴 BACK NEVER LEAVES THE SESSION PAGE. Screens are history entries; one guard entry sits above the first
 * page. Browsers skip entries a page adds without a touch, so the guard is (re)added on the next touch.
 *
 * Every value from the till is written with `textContent`, never as markup.
 */

export const PHONE_EDIT_CSS = `
  .secondary { background:var(--card); color:var(--fg); border:1px solid var(--line); }
  #editOpen { margin:1rem 0 7rem; }
  .edit-view { padding-bottom:2rem; }
  .chips { display:flex; flex-wrap:wrap; gap:.4rem; margin:.8rem 0; }
  .chips button { width:auto; margin:0; padding:.45rem .7rem; font-size:.85rem; }
  .chips button[aria-pressed=false] { background:var(--card); color:var(--fg); border:1px solid var(--line); }
  .row-item { text-align:start; margin:.4rem 0; }
  .pager { display:flex; gap:.6rem; margin-top:.8rem; }
  #itemPhoto { width:100%; max-height:14rem; object-fit:contain; }
  dt { color:var(--muted); font-size:.8rem; margin-top:.7rem; }
  dd { margin:0; font-weight:600; }
  body.editing form#f, body.editing footer, body.editing #editOpen, body.editing #multi-status { display:none; }
  body.final #editOpen, body.final .edit-view, body.saved #editOpen, body.saved .edit-view { display:none; }
`;

export const PHONE_EDIT_MARKUP = `
  <button id="editOpen" type="button" class="secondary" data-testid="phone-edit-open">✏️ تعديل صنف</button>

  <section id="editList" class="edit-view" hidden>
    <button type="button" class="secondary" data-back data-testid="phone-edit-back-add">→ رجوع للإضافة</button>
    <input id="editSearch" type="text" maxlength="200" placeholder="ابحث بالاسم أو الرمز أو الباركود" data-testid="phone-edit-search">
    <div id="editChips" class="chips"></div>
    <p id="editStatus" class="note" role="status" data-testid="phone-edit-status"></p>
    <div id="editRows" data-testid="phone-edit-rows"></div>
    <div class="pager">
      <button id="editPrev" type="button" class="secondary" data-testid="phone-edit-prev">السابق</button>
      <button id="editNext" type="button" class="secondary" data-testid="phone-edit-next">التالي</button>
    </div>
  </section>

  <section id="editItem" class="edit-view" hidden>
    <button type="button" class="secondary" data-back data-testid="phone-edit-back-list">→ رجوع للقائمة</button>
    <h2 id="itemName" data-testid="phone-edit-name"></h2>
    <img id="itemPhoto" alt="" hidden data-testid="phone-edit-photo">
    <dl id="itemFields" data-testid="phone-edit-fields"></dl>
    <p class="note">هذه الصفحة للعرض فقط حالياً. التعديل والحفظ في النسخة القادمة.</p>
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

  function show(view) {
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
        b.className = "secondary row-item";
        b.textContent = p.nameAr + " — " + p.priceDecimal;
        b.setAttribute("data-testid", "phone-edit-row");
        b.addEventListener("click", function () { open(p.id); });
        rows.appendChild(b);
      });
    });
  }

  function field(label, value) {
    var dt = document.createElement("dt"), dd = document.createElement("dd");
    dt.textContent = label;
    dd.textContent = value === null || value === "" ? "—" : value;
    $("itemFields").appendChild(dt);
    $("itemFields").appendChild(dd);
  }

  function open(id) {
    history.pushState({ v: "item" }, "");
    show("item");
    window.scrollTo(0, 0);
    var run = ++itemRun;
    $("itemName").textContent = "جاري التحميل…";
    $("itemFields").textContent = "";
    $("itemPhoto").hidden = true;
    $("itemPhoto").removeAttribute("src");
    ask("item", { id: id }, function (res, error) {
      if (run !== itemRun) return;
      if (error) { $("itemName").textContent = error; return; }
      var p = res.item;
      $("itemName").textContent = p.nameAr;
      field("السعر", p.priceDecimal + (p.priceNeedsReview ? " (للمراجعة)" : ""));
      field("الماركة", p.brand);
      field("التصنيف", res.categoryName);
      field("الباركود", p.barcode);
      field("الوصف", p.descriptionAr);
      field("الرمز", p.sku);
      field("الاسم بالإنكليزية", p.nameEn);
      if (!p.hasPhoto) return;
      ask("photo", { id: id }, function (photo) {
        if (run !== itemRun || !photo || !photo.dataUrl) return;
        $("itemPhoto").src = photo.dataUrl;
        $("itemPhoto").hidden = false;
      });
    });
  }

  $("editOpen").addEventListener("click", function () {
    history.pushState({ v: "list" }, "");
    show("list");
    window.scrollTo(0, 0);
    load();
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
})();
`;
