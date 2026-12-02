/* S06 出货通知单导入模式 — 挂在发票号查询 S06 子菜单 */
(function (global) {
  var jobs = [];
  var hist = [];
  var currentId = "";
  var filterConfirmed = false;
  var meta = { date: "", factory: "", fileName: "" };
  var storedFills = {};
  var page = 1;
  var pageSize = 100;
  var PAGE_SIZES = [50, 100, 200, 500];
  var loadedSig = "";
  var tplByPort = {};
  var queried = false;

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function storeKey(kind) {
    var u = (global.currentUser && currentUser.username) || "GUEST";
    return "invoice-s06-notice-" + kind + "-" + String(u).toUpperCase();
  }
  function jobKey(j) {
    return String((j && j.po) || "") + "|" + String((j && j.ho) || "") + "|" + String((j && j.port) || "");
  }
  function fillKey(j) {
    return jobKey(j) + (j && j.isTail ? "|t|" + String(j.cartonFrom || "") : "");
  }
  function persist() {
    try {
      var fills = {};
      jobs.forEach(function (j) {
        if (!j) return;
        if (!(j.dims || j.gw || j.qtyCtn || j.cartonFrom || j.cartonTotal || j.confirmed || j.isTail || (j.layout && j.layout !== "auto"))) return;
        fills[fillKey(j)] = {
          dims: j.dims || "", gw: j.gw || "", qtyCtn: j.qtyCtn || "",
          cartonFrom: j.cartonFrom || "", cartonTotal: j.cartonTotal || "", cartonTo: j.cartonTo || "",
          layout: j.layout || "auto", confirmed: !!j.confirmed, tpl: j.tpl || "",
          isTail: !!j.isTail, isFullSplit: !!j.isFullSplit,
          qtyMismatchOk: !!j.qtyMismatchOk, shortShip: !!j.shortShip
        };
      });
      storedFills = fills;
      localStorage.setItem(storeKey("jobs"), JSON.stringify({ meta: meta, fills: fills }));
    } catch (e) {}
  }
  function persistHist() {
    try { localStorage.setItem(storeKey("hist"), JSON.stringify(hist.slice(0, 3000))); } catch (e) {}
  }
  function loadStore() {
    storedFills = {};
    try {
      var raw = JSON.parse(localStorage.getItem(storeKey("jobs")) || "null");
      if (raw && raw.meta) meta = raw.meta;
      if (raw && raw.fills && typeof raw.fills === "object" && !Array.isArray(raw.fills)) storedFills = raw.fills;
      else if (raw && Array.isArray(raw.jobs)) {
        raw.jobs.forEach(function (j) {
          if (!j) return;
          storedFills[fillKey(j)] = j;
        });
      }
    } catch (e) { storedFills = {}; }
    try {
      var h = JSON.parse(localStorage.getItem(storeKey("hist")) || "[]");
      hist = Array.isArray(h) ? h : [];
    } catch (e) { hist = []; }
  }
  function uid() { return "n" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function findJob(id) {
    for (var i = 0; i < jobs.length; i++) if (jobs[i].id === id) return jobs[i];
    return null;
  }
  function parseNoticeName(filename) {
    var base = String(filename || "").replace(/\.(xlsx|xlsm|xls)$/i, "").trim();
    var m = base.match(/^S06出货通知单-DD(\d{1,2}\.\d{1,2})-(.+)$/i);
    if (!m) return null;
    return { date: m[1], factory: String(m[2]).trim(), fileName: filename };
  }
  function asCode(v) {
    if (v == null || v === "") return "";
    if (typeof v === "number") {
      if (!isFinite(v)) return "";
      if (Math.abs(v - Math.round(v)) < 1e-6) return String(Math.round(v));
      return String(v);
    }
    var s = String(v).trim().replace(/,/g, "");
    if (!s) return "";
    if (/e/i.test(s) && !isNaN(Number(s))) {
      var n = Number(s);
      if (isFinite(n) && Math.abs(n - Math.round(n)) < 1e-6) return String(Math.round(n));
    }
    if (/^\d+\.0+$/.test(s)) return s.replace(/\.0+$/, "");
    return String(v).trim();
  }
  function headerMap(row) {
    var map = {};
    for (var i = 0; i < row.length; i++) {
      var k = String(row[i] == null ? "" : row[i]).replace(/\s+/g, "").toLowerCase();
      if (k) map[k] = i;
    }
    return map;
  }
  function col(map, names) {
    for (var i = 0; i < names.length; i++) {
      var k = names[i].replace(/\s+/g, "").toLowerCase();
      if (map[k] != null) return map[k];
    }
    return -1;
  }
  function cell(row, idx) {
    if (idx < 0) return "";
    return asCode(row[idx]);
  }
  function layoutText(job) {
    if (!job || !job.dims || !global.S06Mark) return "";
    var L = S06Mark.layoutOf(job);
    if (L === "2") return "一开二 20×13";
    if (L === "4") return "一开四 13.9×9.6";
    return "尺寸格式不对";
  }
  function tplForPort(port) {
    if (Object.prototype.hasOwnProperty.call(tplByPort, port)) return tplByPort[port];
    var code = "";
    try {
      var det = global.S06Mark ? S06Mark.detectTemplate(port) : null;
      code = det ? det.code : "";
    } catch (e) {}
    tplByPort[port] = code;
    return code;
  }
  function setStatus(msg, warn) {
    var el = $("s06i-status");
    if (!el) return;
    el.textContent = msg || "";
    el.style.color = warn ? "#c05621" : "#047857";
  }
  function fltVal(key) {
    try {
      if (typeof filters !== "undefined" && filters && filters[key] != null) return String(filters[key]).trim();
    } catch (e) {}
    return "";
  }
  function addDaysYmd(ymd, n) {
    var s = String(ymd || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return "";
    var d = new Date(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
    if (isNaN(d.getTime())) return "";
    d.setDate(d.getDate() + n);
    var mm = String(d.getMonth() + 1);
    var dd = String(d.getDate());
    if (mm.length < 2) mm = "0" + mm;
    if (dd.length < 2) dd = "0" + dd;
    return d.getFullYear() + "-" + mm + "-" + dd;
  }
  function noticeDeliveryDate(v) {
    return addDaysYmd(v, -10);
  }
  function contains(val, q) {
    if (!q) return true;
    return String(val || "").toLowerCase().indexOf(q.toLowerCase()) >= 0;
  }
  function visibleJobs() {
    if (!queried) return [];
    var po = fltVal("po");
    var ho = fltVal("ho");
    var range = fltVal("range");
    var port = fltVal("port");
    var tpl = fltVal("tpl");
    var from = fltVal("deliveryDateFrom");
    var to = fltVal("deliveryDateTo");
    return jobs.filter(function (j) {
      if (filterConfirmed && !j.confirmed) return false;
      if (!contains(j.po, po)) return false;
      if (!contains(j.ho, ho)) return false;
      if (!contains(j.range, range)) return false;
      if (!contains(j.port, port)) return false;
      if (!contains(j.tpl, tpl)) return false;
      var d = String(j.shipDate || "").slice(0, 10);
      if (from && (!d || d < from)) return false;
      if (to && (!d || d > to)) return false;
      return true;
    });
  }
  function fillFilters() {}
  function renderPager(total) {
    var el = $("s06i-pager");
    if (!el) return;
    var pages = Math.max(1, Math.ceil(total / pageSize));
    if (page > pages) page = pages;
    var start = total ? (page - 1) * pageSize + 1 : 0;
    var end = Math.min(total, page * pageSize);
    var opts = PAGE_SIZES.map(function (n) {
      return "<option value=\"" + n + "\"" + (n === pageSize ? " selected" : "") + ">" + n + "条/页</option>";
    }).join("");
    var btns = (typeof pageButtons === "function") ? pageButtons(page, pages) : "";
    el.innerHTML = "<span><select class=\"pageSize\">" + opts + "</select> 共 " + total + " 条</span>"
      + "<span><button class=\"pg\" data-p=\"prev\"" + (page <= 1 ? " disabled" : "") + ">‹</button>"
      + btns
      + "<button class=\"pg\" data-p=\"next\"" + (page >= pages ? " disabled" : "") + ">›</button>"
      + " 第 " + start + "-" + end + " 条 / 共 " + total + " 条</span>";
    var sel = el.querySelector(".pageSize");
    if (sel) sel.onchange = function (e) {
      pageSize = Number(e.target.value) || 100;
      page = 1;
      renderTable();
    };
    el.querySelectorAll(".pg").forEach(function (btn) {
      btn.onclick = function () {
        if (btn.disabled) return;
        if (btn.getAttribute("data-p") === "prev") page = Math.max(1, page - 1);
        else if (btn.getAttribute("data-p") === "next") page = Math.min(pages, page + 1);
        else if (btn.getAttribute("data-n")) page = Number(btn.getAttribute("data-n"));
        renderTable();
      };
    });
  }
  function renderTable() {
    var tb = document.querySelector("#s06i-table tbody");
    if (!tb) return;
    var list = visibleJobs();
    var pages = Math.max(1, Math.ceil(list.length / pageSize));
    if (page > pages) page = pages;
    var start = (page - 1) * pageSize;
    var slice = list.slice(start, start + pageSize);
    var html = "";
    slice.forEach(function (j) {
      html += "<tr data-id=\"" + esc(j.id) + "\" class=\"" + (j.id === currentId ? "s06i-on" : "") + (j.confirmed ? " s06i-ok" : "") + "\">"
        + "<td class=\"num\"><input type=\"checkbox\" class=\"chk s06i-chk\"" + (j.checked ? " checked" : "") + "></td>"
        + "<td>" + esc(j.tpl || "") + "</td>"
        + "<td>" + esc(j.port || "") + "</td>"
        + "<td>" + esc(j.po || "") + "</td>"
        + "<td>" + esc(j.ho || "") + "</td>"
        + "<td>" + esc(j.range || "") + "</td>"
        + "<td>" + esc(j.qtyOrder || "") + "</td>"
        + "<td>" + esc(j.dims || "") + "</td>"
        + "<td>" + esc(j.gw || "") + "</td>"
        + "<td>" + esc(j.qtyCtn || "") + "</td>"
        + "<td>" + esc((j.cartonFrom || "") + (j.cartonTotal ? (" OF " + j.cartonTotal) : "")) + "</td>"
        + "<td>" + esc(layoutText(j)) + "</td>"
        + "<td>" + (j.confirmed ? "已确认" : "") + "</td>"
        + "</tr>";
    });
    tb.innerHTML = html || "<tr><td colspan=\"13\" class=\"empty\">" + (queried ? "该日期范围内没有跟单数据" : "请先选择客户交货日期，再点确认") + "</td></tr>";
    renderPager(list.length);
    syncCheckAll(slice);
  }
  function currentSlice() {
    var list = visibleJobs();
    var start = (page - 1) * pageSize;
    return list.slice(start, start + pageSize);
  }
  function syncCheckAll(slice) {
    var all = $("s06i-check-all");
    if (!all) return;
    var list = slice || currentSlice();
    var n = 0;
    for (var i = 0; i < list.length; i++) if (list[i].checked) n++;
    all.checked = list.length > 0 && n === list.length;
    all.indeterminate = n > 0 && n < list.length;
  }
  function fillEditor(job) {
    var empty = $("s06i-empty");
    var ed = $("s06i-editor-form");
    if (!job) {
      if (empty) empty.style.display = "";
      if (ed) ed.style.display = "none";
      return;
    }
    if (empty) empty.style.display = "none";
    if (ed) ed.style.display = "";
    $("s06i-f-po").value = job.po || "";
    $("s06i-f-ho").value = job.ho || "";
    $("s06i-f-range").value = job.range || "";
    $("s06i-f-tpl").value = job.tpl || "";
    $("s06i-f-meta").value = job.port || "";
    $("s06i-f-qty-order").value = job.qtyOrder || "";
    $("s06i-f-dims").value = job.dims || "";
    $("s06i-f-gw").value = job.gw || "";
    $("s06i-f-qty").value = job.qtyCtn || "";
    $("s06i-f-from").value = job.cartonFrom || "";
    $("s06i-f-total").value = job.cartonTotal || "";
    $("s06i-f-layout").value = job.layout || "auto";
    $("s06i-f-layout-result").value = layoutText(job);
    $("s06i-submit-status").textContent = "";
  }
  function readEditor() {
    var job = findJob(currentId);
    if (!job) return null;
    job.range = $("s06i-f-range").value.trim();
    job.tpl = $("s06i-f-tpl").value;
    job.dims = $("s06i-f-dims").value.trim();
    job.gw = $("s06i-f-gw").value.trim();
    job.qtyCtn = $("s06i-f-qty").value.trim();
    job.cartonFrom = $("s06i-f-from").value.trim();
    job.cartonTotal = $("s06i-f-total").value.trim();
    job.layout = $("s06i-f-layout").value || "auto";
    if (global.S06Mark) {
      if (job.gw) job.gw = S06Mark.withKg(job.gw).replace(/ KG$/i, "");
    }
    persist();
    $("s06i-f-layout-result").value = layoutText(job);
    return job;
  }
  function selectJob(id) {
    currentId = id;
    fillEditor(findJob(id));
    renderTable();
  }
  function recallHistory(newJobs) {
    if (!newJobs.length || !hist.length) return;
    var map = {};
    for (var i = 0; i < hist.length; i++) {
      var hk = String(hist[i].po || "") + "|" + String(hist[i].ho || "");
      if (!map[hk]) map[hk] = hist[i];
    }
    var n = 0;
    newJobs.forEach(function (j) {
      if (j.dims) return;
      var last = map[String(j.po || "") + "|" + String(j.ho || "")];
      if (!last) return;
      if (!j.dims && last.dims) j.dims = last.dims;
      if (!j.gw && last.gw) j.gw = last.gw;
      if (!j.qtyCtn && last.qtyCtn) j.qtyCtn = last.qtyCtn;
      if (!j.cartonTotal && last.cartonTotal) j.cartonTotal = last.cartonTotal;
      n++;
    });
    if (n) setStatus("有 " + n + " 条曾填写过，已带出上次箱规。请核对。");
  }
  function pushHist(job, action) {
    hist.unshift({
      id: uid(),
      at: new Date().toISOString().slice(0, 19).replace("T", " "),
      action: action,
      date: job.shipDate || meta.date || "",
      factory: meta.factory || "",
      ho: job.ho, po: job.po, range: job.range, port: job.port, tpl: job.tpl,
      dims: job.dims, gw: job.gw, qtyCtn: job.qtyCtn,
      carton: (job.cartonFrom || "") + "/" + (job.cartonTotal || ""),
      layout: job.layout
    });
    persistHist();
  }

  function sheetToRows(ws) {
    var rows = [];
    ws.eachRow({ includeEmpty: true }, function (row) {
      var arr = [];
      row.eachCell({ includeEmpty: true }, function (cell, col) {
        var v = cell.value;
        if (v && typeof v === "object") {
          if (v.text) v = v.text;
          else if (v.result != null) v = v.result;
          else if (v.richText) v = v.richText.map(function (x) { return x.text; }).join("");
        }
        arr[col - 1] = v == null ? "" : v;
      });
      rows.push(arr);
    });
    return rows;
  }

  function followRows() {
    var sets = global.packingSets;
    if (!sets && typeof packingSets !== "undefined") sets = packingSets;
    var rows = (sets && sets.s06 && sets.s06.noticeRows) || [];
    if (rows.length) return rows;
    var pack = (sets && sets.s06 && sets.s06.rows) || [];
    var seen = {};
    var out = [];
    pack.forEach(function (r) {
      var po = String(r.po || "").trim();
      var ho = String(r.ho || "").trim();
      var port = String(r.country || r.port || "").trim();
      if (!po && !ho) return;
      var key = po + "|" + ho + "|" + port;
      if (seen[key]) return;
      seen[key] = 1;
      out.push({
        po: po, ho: ho, port: port,
        range: String(r.range || "").trim(),
        qtyOrder: String(r.qtyOrder || r.totalPcs || "").trim(),
        customer: String(r.customer || "").trim(),
        deliveryDate: String(r.deliveryDate || "").slice(0, 10),
        dims: "", gw: "", qtyCtn: "", cartonFrom: "", cartonTotal: "",
        viewers: String(r.viewers || "").trim(),
        supplier: String(r.supplier || r.viewers || "").trim()
      });
    });
    return out;
  }
  function packHint(po, ho, port) {
    var pack = (global.packingSets && packingSets.s06 && packingSets.s06.rows) || [];
    var hit = null;
    for (var i = 0; i < pack.length; i++) {
      var r = pack[i];
      if (String(r.po || "").trim() !== po || String(r.ho || "").trim() !== ho) continue;
      var p = String(r.country || r.port || "").trim();
      if (port && p && p !== port) continue;
      hit = r;
      if (!port || p === port) break;
    }
    return hit;
  }
  function loadFromFollow() {
    var from = fltVal("deliveryDateFrom");
    var to = fltVal("deliveryDateTo");
    if (!from || !to) {
      queried = false;
      jobs = [];
      setStatus("请先选择客户交货日期（开始和结束），再点确认。", true);
      renderTable();
      return;
    }
    var rows = followRows();
    if (!rows.length) {
      queried = true;
      jobs = [];
      setStatus("没有跟单数据。请管理员先点「更新数据」拉取跟单列表。", true);
      renderTable();
      return;
    }
    rows = rows.map(function (r) {
      var copy = Object.assign({}, r);
      copy.deliveryDate = noticeDeliveryDate(r.deliveryDate) || String(r.deliveryDate || "").slice(0, 10);
      return copy;
    }).filter(function (r) {
      var d = String(r.deliveryDate || "").slice(0, 10);
      if (!d) return false;
      if (d < from || d > to) return false;
      return true;
    });
    var sig = from + "|" + to + "|" + rows.length;
    if (loadedSig === sig && jobs.length) {
      queried = true;
      renderTable();
      return;
    }
    loadedSig = sig;
    queried = true;
    var byKey = {};
    var extras = [];
    jobs.forEach(function (j) {
      if (j && j.isTail) extras.push(j);
      else byKey[jobKey(j)] = j;
    });
    var next = [];
    var added = 0;
    var newJobs = [];
    rows.forEach(function (r) {
      var po = String(r.po || "").trim();
      var ho = String(r.ho || "").trim();
      var port = String(r.port || "").trim();
      if (!po && !ho) return;
      var key = po + "|" + ho + "|" + port;
      var old = byKey[key] || storedFills[key];
      var pack = packHint(po, ho, port);
      var packTotal = pack ? String(pack.cartonTotal || pack.qtp || "").trim() : "";
      var job = {
        id: old ? old.id : uid(),
        po: po, ho: ho, port: port,
        range: String(r.range || "").trim(),
        customer: String(r.customer || "").trim(),
        supplier: String(r.supplier || r.viewers || "").trim(),
        qtyOrder: String(r.qtyOrder || "").trim(),
        tpl: (old && old.tpl) || tplForPort(port),
        dims: old ? String(old.dims || "") : String(r.dims || ""),
        gw: old ? String(old.gw || "") : String(r.gw || ""),
        qtyCtn: old ? String(old.qtyCtn || "") : String(r.qtyCtn || ""),
        cartonFrom: old ? String(old.cartonFrom || "") : String(r.cartonFrom || (packTotal ? "1" : "")),
        cartonTotal: old ? String(old.cartonTotal || "") : String(r.cartonTotal || packTotal || ""),
        layout: old ? (old.layout || "auto") : "auto",
        checked: byKey[key] ? !!byKey[key].checked : false,
        confirmed: old ? !!old.confirmed : false,
        shipDate: noticeDeliveryDate(r.deliveryDate) || String(r.deliveryDate || "").slice(0, 10),
        isFullSplit: old ? !!old.isFullSplit : false,
        cartonTo: old ? (old.cartonTo || "") : "",
        qtyMismatchOk: old ? !!old.qtyMismatchOk : false,
        shortShip: old ? !!old.shortShip : false
      };
      if (!old) { added++; newJobs.push(job); }
      next.push(job);
      delete byKey[key];
    });
    Object.keys(byKey).forEach(function (k) {
      var j = byKey[k];
      if (j && (j.confirmed || j.dims || j.gw || j.qtyCtn)) next.push(j);
    });
    extras.forEach(function (j) { next.push(j); });
    jobs = next;
    if (newJobs.length && hist.length) recallHistory(newJobs);
    page = 1;
    renderTable();
    if (typeof updateNoticeTime === "function") updateNoticeTime();
  }

  async function importFile(file) {
    if (typeof ExcelJS === "undefined") throw new Error("Excel 组件未加载");
    var wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await file.arrayBuffer());
    var ws = null;
    wb.worksheets.forEach(function (s) {
      if (!ws && /跟单|出货|通知/.test(s.name || "")) ws = s;
    });
    if (!ws) ws = wb.worksheets[0];
    if (!ws) throw new Error("Excel 里没有工作表");
    var rows = sheetToRows(ws);
    var headIdx = -1, map = null, r;
    for (r = 0; r < Math.min(rows.length, 12); r++) {
      var m = headerMap(rows[r]);
      if (col(m, ["PO"]) >= 0 && col(m, ["HO"]) >= 0) { headIdx = r; map = m; break; }
    }
    if (headIdx < 0) throw new Error("找不到表头：需要包含 PO 和 HO 两列");
    var iPo = col(map, ["PO", "PONumber", "采购单号"]);
    var iHo = col(map, ["HO", "货号", "RefNumber", "Reference"]);
    var iRange = col(map, ["Range", "RANGE"]);
    var iPort = col(map, ["目的港", "港口", "Destination", "Territory"]);
    var iCust = col(map, ["客户", "Customer"]);
    var iQty = col(map, ["签约数量", "数量", "Order Qty", "QTY", "订单数量"]);
    var seen = {};
    jobs.forEach(function (j) { seen[j.po + "|" + j.ho + "|" + j.port] = 1; });
    var added = 0, skipped = 0, newJobs = [];
    for (r = headIdx + 1; r < rows.length; r++) {
      var row = rows[r] || [];
      var po = cell(row, iPo);
      var ho = cell(row, iHo);
      if (!po && !ho) continue;
      var port = cell(row, iPort);
      var key = po + "|" + ho + "|" + port;
      if (seen[key]) { skipped++; continue; }
      seen[key] = 1;
      var det = S06Mark.detectTemplate(port);
      var job = {
        id: uid(), po: po, ho: ho, range: cell(row, iRange), port: port,
        customer: cell(row, iCust), qtyOrder: cell(row, iQty),
        tpl: det ? det.code : "", dims: "", gw: "", qtyCtn: "",
        cartonFrom: "", cartonTotal: "", layout: "auto",
        checked: false, confirmed: false, shipDate: ""
      };
      jobs.push(job);
      newJobs.push(job);
      added++;
    }
    var parsed = parseNoticeName(file.name);
    if (parsed) meta = parsed;
    else meta = { fileName: file.name, date: "", factory: "" };
    newJobs.forEach(function (j) { j.shipDate = meta.date || ""; });
    persist();
    recallHistory(newJobs);
    fillFilters();
    if (newJobs[0]) selectJob(newJobs[0].id);
    else renderTable();
    var msg = "导入新增 " + added + " 条" + (skipped ? "，跳过重复 " + skipped + " 条" : "") + "。";
    if (parsed) setStatus(msg + " 出货日 " + parsed.date + " · 工厂 " + parsed.factory);
    else setStatus(msg + " 文件名应为 S06出货通知单-DDMM.DD-工厂名（DD=Delivery Date）。", true);
  }

  function applyTailSplit(job, plan, shortShip) {
    if (shortShip) {
      job.qtyMismatchOk = true;
      job.shortShip = true;
      return;
    }
    job.cartonFrom = "1";
    job.cartonTotal = String(plan.total);
    job.cartonTo = String(plan.full);
    job.isFullSplit = true;
    var tail = JSON.parse(JSON.stringify(job));
    tail.id = uid();
    tail.isTail = true;
    tail.isFullSplit = false;
    tail.qtyCtn = String(plan.rem);
    tail.cartonFrom = String(plan.full + 1);
    tail.cartonTo = String(plan.total);
    tail.cartonTotal = String(plan.total);
    tail.checked = true;
    tail.confirmed = false;
    jobs.splice(jobs.indexOf(job) + 1, 0, tail);
  }

  function checkedJobs() {
    return visibleJobs().filter(function (j) { return j.checked; });
  }

  function submitPreview() {
    var job = readEditor();
    if (!job) { setStatus("请先点清单里的一行。", true); return; }
    var list = [job];
    var plan = S06Mark.tailPlan && S06Mark.tailPlan(job);
    if (plan) {
      ask("货号 " + (job.ho || job.po) + " 有尾箱：满箱 " + plan.full + " × " + plan.per + "，尾数 " + plan.rem + "。\n确定=拆行；放弃=短数出货。", function () {
        applyTailSplit(job, plan, false);
        persist();
        runValidate([job].concat(jobs.filter(function (j) { return j.isTail && j.ho === job.ho && j.po === job.po; })));
      });
      return;
    }
    runValidate(list);
  }
  function runValidate(list) {
    var result = S06Mark.validateJobs(list);
    if (result.errors.length) {
      $("s06i-submit-status").textContent = result.errors[0];
      ask(result.errors.slice(0, 8).join("\n"));
      return;
    }
    S06Mark.reviewJobs(list, {
      confirmMismatch: function (msg) {
        return new Promise(function (resolve) {
          ask(msg, function () { resolve(true); });
        });
      }
    }).then(function () {
      list.forEach(function (j) { j.confirmed = true; pushHist(j, "确认"); });
      persist();
      renderTable();
      setStatus("已确认 " + list.length + " 条，可导出 PDF。");
    }).catch(function (e) {
      if (String(e.message || "").indexOf("返回") >= 0) return;
      ask(e.message || "预览失败");
    });
  }

  function previewSelected() {
    var list = checkedJobs();
    if (!list.length) { ask("请先勾选要预览的行"); return; }
    var bad = list.filter(function (j) { return !j.dims || !j.tpl; });
    if (bad.length) { ask("勾选行还有未填尺寸或未识别模板的，请先提交预览。"); return; }
    S06Mark.reviewJobs(list, {}).catch(function (e) {
      if (String(e.message || "").indexOf("返回") >= 0) return;
      ask(e.message || "预览失败");
    });
  }
  function exportConfirmed() {
    var selected = checkedJobs();
    selected.forEach(function (j) {
      if (j.dims && j.gw && j.qtyCtn && j.cartonFrom && j.cartonTotal && j.tpl) j.confirmed = true;
    });
    var list = selected.filter(function (j) { return j.confirmed; });
    var skip = selected.length ? (selected.length - list.length) : 0;
    if (!list.length) {
      list = jobs.filter(function (j) { return j.confirmed; });
      skip = 0;
    }
    if (!list.length) { ask("请先勾选要导出的行，并填完尺寸/毛重/每箱/箱号/模板。"); return; }
    var name = "S06箱唛-DD" + (meta.date || "") + (meta.factory ? "-" + meta.factory : "");
    S06Mark.exportFromJobs(list, { fileName: name }).then(function (info) {
      list.forEach(function (j) { pushHist(j, "导出"); });
      persist();
      renderTable();
      setStatus("已导出 " + info.pages + " 页：" + info.name + "（" + list.length + " 条" + (skip ? "，未填完 " + skip + " 条不导出" : "") + "）");
    }).catch(function (e) { ask(e.message || "导出失败"); });
  }

  var bound = false;
  function wireToolbar() {
    if ($("s06i-btn-preview")) $("s06i-btn-preview").onclick = previewSelected;
    if ($("s06i-btn-pdf")) $("s06i-btn-pdf").onclick = exportConfirmed;
    if ($("s06i-btn-clear")) $("s06i-btn-clear").onclick = function () {
      ask("清空本页已填箱规和确认状态？跟单行会重新带出。", function () {
        jobs = []; currentId = ""; persist();
        if (queried) loadFromFollow();
        else { renderTable(); fillEditor(null); }
      });
    };
    if ($("s06i-btn-batch")) $("s06i-btn-batch").onclick = function () {
      var vis = visibleJobs();
      var ready = vis.filter(function (j) {
        return j.dims && j.gw && j.qtyCtn && j.cartonFrom && j.cartonTotal && j.tpl;
      });
      if (!ready.length) {
        ask("当前列表里没有填完箱规/毛重/每箱/箱号/模板的行，无法确认。");
        return;
      }
      var n = 0;
      ready.forEach(function (j) {
        if (!j.confirmed) { j.confirmed = true; j.checked = true; n++; }
      });
      persist();
      renderTable();
      ask(n ? ("已批量确认 " + n + " 条，可导出 PDF。") : "当前可确认的行都已确认过。");
    };
    if ($("s06i-btn-confirmed")) {
      $("s06i-btn-confirmed").textContent = filterConfirmed ? "全部列" : "已确认列";
      $("s06i-btn-confirmed").onclick = function () {
        filterConfirmed = !filterConfirmed;
        this.textContent = filterConfirmed ? "全部列" : "已确认列";
        page = 1;
        renderTable();
      };
    }
  }
  function bind() {
    loadStore();
    wireToolbar();
    if (bound) {
      if (queried) loadFromFollow();
      else renderTable();
      if (currentId) fillEditor(findJob(currentId));
      return;
    }
    bound = true;
    var file = $("s06i-file");
    if ($("s06i-btn-import")) $("s06i-btn-import").onclick = function () {
      if (typeof runQuery === "function") runQuery();
      else loadFromFollow();
    };
    if ($("s06i-btn-import-file") && file) $("s06i-btn-import-file").onclick = function () { file.click(); };
    if (file) file.onchange = function () {
      var f = file.files && file.files[0];
      file.value = "";
      if (!f) return;
      importFile(f).catch(function (e) { ask(e.message || "导入失败"); });
    };
    var allChk = $("s06i-check-all");
    if (allChk) allChk.onchange = function () {
      var on = this.checked;
      currentSlice().forEach(function (j) { j.checked = on; });
      renderTable();
    };
    document.querySelector("#s06i-table tbody").onclick = function (ev) {
      var tr = ev.target.closest ? ev.target.closest("tr") : null;
      if (!tr || !tr.getAttribute("data-id")) return;
      var id = tr.getAttribute("data-id");
      if (ev.target.classList && ev.target.classList.contains("s06i-chk")) {
        var job = findJob(id);
        if (job) job.checked = ev.target.checked;
        persist();
        return;
      }
      selectJob(id);
    };
    ["s06i-f-range", "s06i-f-tpl", "s06i-f-dims", "s06i-f-gw", "s06i-f-qty", "s06i-f-from", "s06i-f-total", "s06i-f-layout"].forEach(function (id) {
      var el = $(id);
      if (!el) return;
      el.onchange = el.onblur = function () { readEditor(); renderTable(); };
    });
    if ($("s06i-btn-submit")) $("s06i-btn-submit").onclick = submitPreview;
    queried = false;
    jobs = [];
    loadedSig = "";
    currentId = "";
    fillEditor(null);
    renderTable();
    setStatus("请先选择客户交货日期，再点确认。");
    if (typeof updateNoticeTime === "function") updateNoticeTime();
  }

  global.S06NoticeImport = {
    bind: bind,
    query: function () { loadFromFollow(); },
    reset: function () {
      queried = false;
      jobs = [];
      loadedSig = "";
      currentId = "";
      filterConfirmed = false;
      fillEditor(null);
      renderTable();
      setStatus("请先选择客户交货日期，再点确认。");
    },
    reload: function () { if (queried) loadFromFollow(); else renderTable(); },
    jobs: function () { return jobs; },
    isQueried: function () { return !!queried; }
  };
})(window);
