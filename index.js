// AutoPipe Plugin: csv-viewer
// Delimited data viewer with auto-delimiter detection

(function() {
  // ── Inlined plain-gzip reader ──
// Shared plain-gzip streaming line reader for AutoPipe text viewers.
//
// Unlike BGZF (vcf.gz/bed.gz), a .fastq.gz / .fasta.gz / .csv.gz is a single
// gzip stream with no block index — you cannot jump to an arbitrary offset,
// only read forward. That is fine for a viewer: fetch the file as a stream,
// pipe it through DecompressionStream, and stop once a page is filled. Only
// the leading bytes are ever downloaded, so a multi-GB fastq.gz never lands
// in memory whole.
//
// Exposes window.AutoPipeGz = { available, lineReader(fileUrl) -> { readLines(n) } }.
// Sequential paging only: going back to page 0 reopens the stream from the top.

(function () {
  if (window.AutoPipeGz) return;

  function lineReader(fileUrl) {
    var st = { reader: null, tail: '', eof: false, decoder: new TextDecoder(), done: false };

    function open() {
      return fetch(fileUrl).then(function (resp) {
        if (!resp.ok || !resp.body) throw new Error('fetch failed: ' + resp.status);
        var stream = resp.body.pipeThrough(new DecompressionStream('gzip'));
        st.reader = stream.getReader();
      });
    }

    function pump() {
      if (!st.reader) return open().then(pump);
      return st.reader.read().then(function (r) {
        if (r.done) { st.eof = true; return false; }
        st.tail += st.decoder.decode(r.value, { stream: true });
        return true;
      });
    }

    // Read up to `n` complete lines; fewer means end of stream.
    function readLines(n) {
      var out = [];
      function step() {
        var nl;
        while (out.length < n && (nl = st.tail.indexOf('\n')) >= 0) {
          out.push(st.tail.slice(0, nl));
          st.tail = st.tail.slice(nl + 1);
        }
        if (out.length >= n) return Promise.resolve(out);
        if (st.eof) {
          if (st.tail.length) { out.push(st.tail); st.tail = ''; }
          return Promise.resolve(out);
        }
        return pump().then(step);
      }
      return step();
    }

    // Release the underlying network stream when the reader is discarded.
    function cancel() {
      if (st.reader) { try { st.reader.cancel(); } catch (e) { /* already closed */ } }
    }

    return { readLines: readLines, cancel: cancel, state: st };
  }

  window.AutoPipeGz = {
    available: typeof DecompressionStream !== 'undefined',
    lineReader: lineReader
  };
})();


  var PAGE_SIZE = 100;
  var allRows = [];
  var headers = [];
  var filteredRows = [];
  var sortCol = -1;
  var sortAsc = true;
  var currentPage = 0;
  var filterText = '';
  var rootEl = null;
  var _delim = ',';

  function detectDelimiter(text) {
    var firstLines = text.split('\n').slice(0, 5).join('\n');
    var tabs = (firstLines.match(/\t/g) || []).length;
    var commas = (firstLines.match(/,/g) || []).length;
    return tabs > commas ? '\t' : ',';
  }

  function parseCSV(text, delim) {
    var lines = text.split('\n');
    var rows = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      var row = [];
      var inQuote = false;
      var field = '';
      for (var j = 0; j < line.length; j++) {
        var ch = line[j];
        if (inQuote) {
          if (ch === '"' && line[j + 1] === '"') { field += '"'; j++; }
          else if (ch === '"') { inQuote = false; }
          else { field += ch; }
        } else {
          if (ch === '"') { inQuote = true; }
          else if (ch === delim) { row.push(field); field = ''; }
          else { field += ch; }
        }
      }
      row.push(field);
      rows.push(row);
    }
    return rows;
  }

  function isNumeric(val) {
    if (!val || val === '') return false;
    return !isNaN(parseFloat(val)) && isFinite(val);
  }

  function colStats(rows, col) {
    var nums = [];
    for (var i = 0; i < rows.length; i++) {
      var v = parseFloat(rows[i][col]);
      if (!isNaN(v)) nums.push(v);
    }
    if (nums.length === 0) return null;
    var sum = 0, min = Infinity, max = -Infinity;
    for (var i = 0; i < nums.length; i++) {
      sum += nums[i];
      if (nums[i] < min) min = nums[i];
      if (nums[i] > max) max = nums[i];
    }
    return { sum: sum, avg: sum / nums.length, min: min, max: max, count: nums.length };
  }

  function formatNum(n) { return typeof n === 'number' ? n.toLocaleString() : n; }

  function applyFilter() {
    var ft = filterText.toLowerCase();
    filteredRows = allRows.filter(function(row) {
      if (!ft) return true;
      for (var i = 0; i < row.length; i++) {
        if (row[i].toLowerCase().indexOf(ft) >= 0) return true;
      }
      return false;
    });
    currentPage = 0;
  }

  function doSort(col) {
    if (sortCol === col) { sortAsc = !sortAsc; } else { sortCol = col; sortAsc = true; }
    filteredRows.sort(function(a, b) {
      var va = a[col] || '';
      var vb = b[col] || '';
      var na = parseFloat(va);
      var nb = parseFloat(vb);
      if (!isNaN(na) && !isNaN(nb)) return sortAsc ? na - nb : nb - na;
      return sortAsc ? va.localeCompare(vb) : vb.localeCompare(va);
    });
    currentPage = 0;
  }

  function render() {
    if (!rootEl) return;
    var numCols = headers.length;
    var totalPages = Math.max(1, Math.ceil(_totalRows / PAGE_SIZE));
    var startIdx = currentPage * PAGE_SIZE;
    var pageRows = filteredRows;

    var html = '<div class="csv-plugin">';

    // Summary
    html += '<div class="csv-summary">';
    html += '<span class="stat"><b>' + formatNum(_totalRows) + '</b> rows</span>';
    html += '<span class="stat"><b>' + numCols + '</b> columns</span>';
    if (filteredRows.length !== allRows.length) {
      html += '<span class="stat" style="color:#c62828">(' + formatNum(allRows.length - filteredRows.length) + ' filtered out)</span>';
    }
    html += '</div>';

    // Controls
    html += '<div class="csv-controls">';
    html += '<input type="text" id="csvFilter" placeholder="Search..." value="' + filterText.replace(/"/g, '&quot;') + '">';
    html += '</div>';

    // Table
    html += '<div class="csv-table-wrap" style="max-height:500px;overflow:auto;">';
    html += '<table class="csv-table"><thead><tr>';
    html += '<th>#</th>';
    for (var hi = 0; hi < numCols; hi++) {
      var arrow = '';
      if (sortCol === hi) arrow = '<span class="sort-arrow">' + (sortAsc ? '\u25B2' : '\u25BC') + '</span>';
      html += '<th data-col="' + hi + '">' + (headers[hi] || 'col' + hi) + arrow + '</th>';
    }
    html += '</tr></thead><tbody>';

    for (var ri = 0; ri < pageRows.length; ri++) {
      var row = pageRows[ri];
      html += '<tr>';
      html += '<td style="color:#aaa">' + (startIdx + ri + 1) + '</td>';
      for (var ci = 0; ci < numCols; ci++) {
        var val = row[ci] || '';
        if (isNumeric(val)) {
          html += '<td class="csv-num">' + val + '</td>';
        } else {
          html += '<td>' + val + '</td>';
        }
      }
      html += '</tr>';
    }
    html += '</tbody></table></div>';

    // Pagination
    if (totalPages > 1) {
      html += '<div class="csv-pagination">';
      html += '<button data-page="prev">&laquo; Prev</button>';
      var startP = Math.max(0, currentPage - 3);
      var endP = Math.min(totalPages, startP + 7);
      if (startP > 0) html += '<button data-page="0">1</button><span>...</span>';
      for (var p = startP; p < endP; p++) {
        html += '<button data-page="' + p + '"' + (p === currentPage ? ' class="current"' : '') + '>' + (p + 1) + '</button>';
      }
      if (endP < totalPages) html += '<span>...</span><button data-page="' + (totalPages - 1) + '">' + totalPages + '</button>';
      html += '<button data-page="next">Next &raquo;</button>';
      html += '<span class="page-info">Page ' + (currentPage + 1) + ' of ' + totalPages + '</span>';
      html += '</div>';
    }

    html += '</div>';
    var __sf = rootEl.querySelector('#csvFilter');
    var __sfFocused = !!__sf && document.activeElement === __sf;
    var __sfS = __sfFocused ? __sf.selectionStart : null;
    var __sfE = __sfFocused ? __sf.selectionEnd : null;
    rootEl.innerHTML = html;

    // Events
    var fi = rootEl.querySelector('#csvFilter');
    if (fi) fi.addEventListener('input', function() { filterText = this.value; applyFilter(); render(); });
    if (fi && __sfFocused) { fi.focus(); try { fi.setSelectionRange(__sfS, __sfE); } catch (e) {} }
    var ths = rootEl.querySelectorAll('.csv-table th[data-col]');
    for (var i = 0; i < ths.length; i++) {
      ths[i].addEventListener('click', function() { doSort(parseInt(this.getAttribute('data-col'), 10)); render(); });
    }
    var pbs = rootEl.querySelectorAll('.csv-pagination button');
    for (var i = 0; i < pbs.length; i++) {
      pbs[i].addEventListener('click', function() {
        var pg = this.getAttribute('data-page');
        var tp = Math.ceil(_totalRows / PAGE_SIZE);
        if (pg === 'prev') { if (currentPage > 0) _loadPage(currentPage - 1); }
        else if (pg === 'next') { if (currentPage < tp - 1) _loadPage(currentPage + 1); }
        else { _loadPage(parseInt(pg, 10)); }
      });
    }
  }

  var _totalRows = 0;
  var _savedFileUrl = '';
  var _currentFilename = '';

  function _isGz(name) { return /\.gz$/i.test(name); }

  var _gzCur = null;

  // A .csv.gz is a single gzip stream: read it forward in the browser so no
  // server tool is needed and only the leading bytes download. Sequential
  // paging only (no random seek); plain files keep using /data/.
  function _fetchPage(filename, page) {
    if (_isGz(filename) && window.AutoPipeGz && window.AutoPipeGz.available) {
      return _fetchPageGz(filename, page).catch(function() {
        return _fetchPageServer(filename, page);
      });
    }
    return _fetchPageServer(filename, page);
  }

  function _fetchPageServer(filename, page) {
    return fetch('/data/' + encodeURIComponent(filename) + '?page=' + page + '&page_size=' + PAGE_SIZE)
      .then(function(resp) { return resp.json(); });
  }

  function _gzFileUrl(filename) {
    return (typeof _savedFileUrl !== 'undefined' && _savedFileUrl)
      ? _savedFileUrl : ('/file/' + encodeURIComponent(filename));
  }

  // Pages by line; 1 line(s) per record. Sequential only: reopen from the
  // top unless paging forward from the current cursor.
  function _fetchPageGz(filename, page) {
    var LINES = PAGE_SIZE * 1;
    var reuse = _gzCur && _gzCur.name === filename && _gzCur.page === page - 1;
    if (!reuse) {
      if (_gzCur && _gzCur.rd) _gzCur.rd.cancel();
      _gzCur = { name: filename, page: -1, rd: window.AutoPipeGz.lineReader(_gzFileUrl(filename)) };
      var skip = page * LINES;
      var doSkip = function() {
        if (skip <= 0) return Promise.resolve();
        return _gzCur.rd.readLines(Math.min(skip, LINES)).then(function(ls) {
          if (!ls.length) return; skip -= ls.length; return doSkip();
        });
      };
      return doSkip().then(function() { return _gzTake(page, LINES); });
    }
    return _gzTake(page, LINES);
  }

  function _gzTake(page, LINES) {
    // First page: the leading line is the CSV header, mirroring the server's
    // tail -n +2 behaviour where the header arrives separately.
    var extra = (page === 0 && !_gzCur.header) ? 1 : 0;
    return _gzCur.rd.readLines(LINES + extra).then(function(lines) {
      var header = _gzCur.header;
      if (extra && lines.length) { header = lines.shift(); _gzCur.header = header; }
      _gzCur.page = page;
      return { rows: lines, total: page * PAGE_SIZE + lines.length,
               page: page, page_size: PAGE_SIZE, header: header || '' };
    });
  }

  function _loadPage(page) {
    if (!rootEl) return;
    rootEl.innerHTML = '<div class="ap-loading">Loading...</div>';

    _fetchPage(_currentFilename, page).then(function(data) {
      if (data.error) {
        rootEl.innerHTML = '<p style="color:red;padding:16px;">Error: ' + data.error + '</p>';
        return;
      }
      _totalRows = data.total || _totalRows;
      currentPage = page;

      // Parse header from metadata (first page only)
      // header may be in data.header (bam/vcf style) or data.meta (none style)
      if (page === 0) {
        var headerLine = data.header || data.meta || '';
        if (typeof headerLine === 'string' && headerLine.length > 0) {
          _delim = headerLine.indexOf('\t') >= 0 ? '\t' : ',';
          headers = headerLine.split(_delim).map(function(h) { return h.trim().replace(/^"|"$/g, ''); });
        }
      }

      // Parse data rows.
      // The server always splits raw lines by TAB into arrays. For comma-delimited
      // files this yields a single-element array holding the whole line, so we
      // rejoin with TAB to recover the original line, then split by the delimiter
      // detected from the header (_delim).
      allRows = [];
      if (data.rows) {
        for (var i = 0; i < data.rows.length; i++) {
          var row = data.rows[i];
          var lineStr = Array.isArray(row) ? row.join('\t') : row;
          allRows.push(lineStr.split(_delim));
        }
      }
      filteredRows = allRows.slice();
      sortCol = -1; sortAsc = true; filterText = '';
      render();
    }).catch(function(err) {
      rootEl.innerHTML = '<p style="color:red;padding:16px;">Error: ' + err.message + '</p>';
    });
  }

  window.AutoPipePlugin = {
    render: function(container, fileUrl, filename) {
      rootEl = container;
      _savedFileUrl = fileUrl; _gzCur = null;
      rootEl.innerHTML = '<div class="ap-loading">Loading...</div>';
      allRows = []; headers = []; filteredRows = [];
      sortCol = -1; sortAsc = true; currentPage = 0; filterText = '';
      _currentFilename = filename;
      _loadPage(0);
    },
    destroy: function() { allRows = []; headers = []; filteredRows = []; rootEl = null; }
  };
})();
