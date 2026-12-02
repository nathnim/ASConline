/*!
 * ACS Core – Thuật toán phát hiện trùng lặp văn bản
 * Shingling (n-gram từ) + Winnowing fingerprint (kiểu MOSS) + gióng hàng đoạn trùng
 * + phân bổ nguồn ưu tiên (kiểu Turnitin: mỗi từ chỉ tính cho 1 nguồn).
 * © TS. Đặng Minh Tân – Bộ môn Đường bộ – Sân bay, Khoa Công trình và Môi trường, Trường ĐH Giao thông Vận tải
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ACS = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Tham số cố định cho fingerprint lưu trong kho (KHÔNG đổi sau khi đã có dữ liệu)
  var INDEX_FP = { k: 5, w: 4, strip: true, version: 'fp1' };

  var DEFAULTS = {
    k: 5,               // độ dài shingle (số âm tiết/từ)
    minWords: 8,        // đoạn trùng ngắn hơn số từ này bị bỏ qua
    gapTol: 3,          // cho phép chênh lệch tối đa n từ giữa hai đoạn trùng liền kề (bắt sửa chữ nhẹ)
    strip: true,        // bỏ dấu tiếng Việt khi so (bắt trường hợp xoá dấu)
    excludeQuotes: true,
    excludeBib: true,
    minSourcePct: 0     // bỏ nguồn có tỷ lệ < x%
  };

  function nfc(s) { return (s || '').normalize ? s.normalize('NFC') : (s || ''); }

  function stripDiacritics(s) {
    return s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
  }

  /** Tách từ, giữ vị trí ký tự trong văn bản gốc (đã NFC) */
  function tokenize(text, strip) {
    var re = /[\p{L}\p{N}]+/gu, m, out = [];
    while ((m = re.exec(text))) {
      var w = m[0].toLowerCase();
      if (strip) w = stripDiacritics(w);
      out.push({ w: w, s: m.index, e: m.index + m[0].length });
    }
    return out;
  }

  function fnv1a(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return h >>> 0;
  }

  function shingleKeys(tokens, k) {
    var n = tokens.length - k + 1, keys = new Array(Math.max(0, n));
    for (var i = 0; i < n; i++) {
      var a = tokens[i].w;
      for (var j = 1; j < k; j++) a += ' ' + tokens[i + j].w;
      keys[i] = a;
    }
    return keys;
  }

  /** Winnowing: chọn hash nhỏ nhất (phải nhất) trong mỗi cửa sổ w */
  function winnow(hashes, w) {
    var out = [], last = -1;
    if (hashes.length <= w) {
      if (!hashes.length) return out;
      var mi = 0; for (var q = 1; q < hashes.length; q++) if (hashes[q] <= hashes[mi]) mi = q;
      return [hashes[mi]];
    }
    for (var i = 0; i + w <= hashes.length; i++) {
      var minIdx = i;
      for (var j = i + 1; j < i + w; j++) if (hashes[j] <= hashes[minIdx]) minIdx = j;
      if (minIdx !== last) { out.push(hashes[minIdx]); last = minIdx; }
    }
    return out;
  }

  /** Fingerprint dùng cho kho (chuỗi base36, cách nhau dấu phẩy, đã loại trùng) */
  function indexFingerprint(text) {
    var toks = tokenize(nfc(text), INDEX_FP.strip);
    var keys = shingleKeys(toks, INDEX_FP.k);
    var hs = keys.map(fnv1a);
    var set = {}, arr = [];
    winnow(hs, INDEX_FP.w).forEach(function (h) { var s = h.toString(36); if (!set[s]) { set[s] = 1; arr.push(s); } });
    return { fp: arr.join(','), count: arr.length, words: toks.length, textHash: textHash(toks) };
  }

  function textHash(toks) {
    var h1 = 0x811c9dc5, h2 = 0x01234567;
    for (var i = 0; i < toks.length; i++) {
      var s = toks[i].w;
      for (var j = 0; j < s.length; j++) {
        h1 ^= s.charCodeAt(j); h1 = Math.imul(h1, 0x01000193);
        h2 = Math.imul(h2 ^ s.charCodeAt(j), 0x5bd1e995);
      }
      h1 ^= 32; h1 = Math.imul(h1, 0x01000193);
    }
    return ((h1 >>> 0).toString(16) + (h2 >>> 0).toString(16) + '_' + toks.length);
  }

  /** Vùng loại trừ: trích dẫn trong ngoặc kép & phần tài liệu tham khảo */
  function exclusionRanges(text, opt) {
    var quotes = [], bibStart = -1, m;
    if (opt.excludeQuotes) {
      var re = /“[^”]{1,3000}”|"[^"\n]{1,3000}"|«[^»]{1,3000}»|„[^“”]{1,3000}[“”]/g;
      while ((m = re.exec(text))) quotes.push([m.index, m.index + m[0].length]);
    }
    if (opt.excludeBib) {
      var rb = /^[ \t]*(?:[IVX0-9]+[.)]?\s*)?(tài liệu tham khảo|danh mục tài liệu tham khảo|danh mục các tài liệu tham khảo|references|reference list|bibliography|works cited)\s*:?[ \t]*$/gim;
      while ((m = rb.exec(text))) {
        if (m.index > text.length * 0.3) bibStart = m.index; // tránh dòng trong mục lục
      }
    }
    return { quotes: quotes, bibStart: bibStart };
  }

  /** Chuẩn bị tài liệu: token + cờ loại trừ */
  function prepare(text, opt) {
    opt = Object.assign({}, DEFAULTS, opt || {});
    text = nfc(text);
    var toks = tokenize(text, opt.strip);
    var ex = exclusionRanges(text, opt);
    var excl = new Uint8Array(toks.length); // 1 = trích dẫn, 2 = TLTK
    var qi = 0, nBib = 0, nQuote = 0;
    for (var i = 0; i < toks.length; i++) {
      var s = toks[i].s;
      if (ex.bibStart >= 0 && s >= ex.bibStart) { excl[i] = 2; nBib++; continue; }
      while (qi < ex.quotes.length && ex.quotes[qi][1] <= s) qi++;
      if (qi < ex.quotes.length && ex.quotes[qi][0] <= s) { excl[i] = 1; nQuote++; }
    }
    return { text: text, tokens: toks, excl: excl, keys: shingleKeys(toks, opt.k), opt: opt,
             nBib: nBib, nQuote: nQuote, bibStart: ex.bibStart };
  }

  function prepareSource(text, opt) {
    opt = Object.assign({}, DEFAULTS, opt || {});
    text = nfc(text);
    var toks = tokenize(text, opt.strip);
    var keys = shingleKeys(toks, opt.k), map = new Map();
    for (var i = 0; i < keys.length; i++) {
      var l = map.get(keys[i]); if (l) { if (l.length < 50) l.push(i); } else map.set(keys[i], [i]);
    }
    return { text: text, tokens: toks, map: map };
  }

  /** Gióng hàng tài liệu Q với nguồn S → danh sách đoạn trùng (theo chỉ số từ) */
  function align(Q, S, opt) {
    opt = Object.assign({}, DEFAULTS, Q.opt, opt || {});
    var k = opt.k, keys = Q.keys, excl = Q.excl, runs = [], cur = null;
    for (var i = 0; i < keys.length; i++) {
      var bad = false;
      for (var t = 0; t < k; t++) if (excl[i + t]) { bad = true; break; }
      var pos = bad ? null : S.map.get(keys[i]);
      if (pos) {
        if (cur && i === cur.qLast + 1 && pos.indexOf(cur.sLast + 1) >= 0) {
          cur.qLast = i; cur.sLast = cur.sLast + 1; continue;
        }
        if (cur) runs.push(cur);
        var sp = pos[0];
        if (cur) { // chọn vị trí nguồn gần đường chéo trước
          var best = Infinity;
          for (var p = 0; p < pos.length; p++) { var d = Math.abs(pos[p] - (cur.sLast + (i - cur.qLast))); if (d < best) { best = d; sp = pos[p]; } }
        }
        cur = { qFirst: i, qLast: i, sFirst: sp, sLast: sp };
      } else if (cur) { runs.push(cur); cur = null; }
    }
    if (cur) runs.push(cur);
    // đổi sang khoảng từ [qs,qe] inclusive
    var segs = runs.map(function (r) { return { qs: r.qFirst, qe: r.qLast + k - 1, ss: r.sFirst, se: r.sLast + k - 1 }; });
    segs.sort(function (a, b) { return a.qs - b.qs; });
    // gộp đoạn liền kề có khoảng hở nhỏ (bắt sửa/thay vài chữ)
    var merged = [];
    segs.forEach(function (g) {
      var m = merged[merged.length - 1];
      if (m && g.qs - m.qe - 1 <= opt.gapTol && Math.abs((g.ss - m.se) - (g.qs - m.qe)) <= opt.gapTol + 2 && g.ss >= m.ss) {
        m.qe = Math.max(m.qe, g.qe); m.se = Math.max(m.se, g.se);
      } else if (m && g.qs <= m.qe) {
        if (g.qe > m.qe) { m.qe = g.qe; m.se = Math.max(m.se, g.se); }
      } else merged.push(Object.assign({}, g));
    });
    return merged.filter(function (g) { return g.qe - g.qs + 1 >= opt.minWords; });
  }

  /**
   * Phân tích đầy đủ: Q (đã prepare) với danh sách nguồn [{id,title,type,url,text}]
   * Trả về báo cáo: chỉ số tương đồng, nguồn xếp hạng, phân đoạn tô màu.
   */
  function analyze(Q, sources, opt) {
    opt = Object.assign({}, DEFAULTS, Q.opt, opt || {});
    var n = Q.tokens.length;
    var denom = 0;
    for (var i = 0; i < n; i++) if (Q.excl[i] !== 2) denom++;
    var cand = [];
    sources.forEach(function (src, idx) {
      if (src.disabled || !src.text) return;
      var S = src._prep || (src._prep = prepareSource(src.text, opt));
      var segs = align(Q, S, opt);
      if (!segs.length) return;
      var mask = new Uint8Array(n), raw = 0;
      segs.forEach(function (g) { for (var x = g.qs; x <= g.qe && x < n; x++) if (!mask[x] && Q.excl[x] !== 2) { mask[x] = 1; raw++; } });
      cand.push({ idx: idx, src: src, segs: segs, mask: mask, raw: raw });
    });
    // phân bổ tham lam: nguồn nào phủ nhiều từ chưa gán nhất được chọn trước
    var owner = new Int32Array(n).fill(-1), ranked = [], pool = cand.slice();
    while (pool.length) {
      var bestI = -1, bestC = 0;
      for (var c = 0; c < pool.length; c++) {
        var cnt = 0, mk = pool[c].mask;
        for (var x = 0; x < n; x++) if (mk[x] && owner[x] < 0) cnt++;
        pool[c].credit = cnt;
        if (cnt > bestC) { bestC = cnt; bestI = c; }
      }
      if (bestI < 0 || bestC < opt.minWords) break;
      var chosen = pool.splice(bestI, 1)[0];
      var pct = denom ? chosen.credit / denom * 100 : 0;
      if (pct < opt.minSourcePct) continue;
      var rank = ranked.length;
      for (var y = 0; y < n; y++) if (chosen.mask[y] && owner[y] < 0) owner[y] = rank;
      chosen.rank = rank; chosen.pct = pct;
      ranked.push(chosen);
    }
    // phân đoạn hiển thị
    var spans = [], matched = 0;
    for (var z = 0; z < n; z++) {
      var o = owner[z];
      if (o >= 0) matched++;
      var last = spans[spans.length - 1];
      if (last && last.rank === o && last.te === z - 1) { last.te = z; last.e = Q.tokens[z].e; }
      else spans.push({ rank: o, ts: z, te: z, s: Q.tokens[z].s, e: Q.tokens[z].e });
    }
    spans = spans.filter(function (s) { return s.rank >= 0; });
    // gắn đoạn nguồn tương ứng cho từng span
    spans.forEach(function (sp) {
      var r = ranked[sp.rank], best = null;
      r.segs.forEach(function (g) { if (g.qs <= sp.te && g.qe >= sp.ts && (!best || (g.qe - g.qs) > (best.qe - best.qs))) best = g; });
      if (best) {
        var st = r.src._prep.tokens;
        var off = Math.max(0, sp.ts - best.qs);
        var a = Math.min(st.length - 1, best.ss + off), b = Math.min(st.length - 1, best.ss + off + (sp.te - sp.ts));
        sp.srcS = st[a].s; sp.srcE = st[b].e;
      }
    });
    return {
      similarity: denom ? matched / denom * 100 : 0,
      words: n, countedWords: denom, matchedWords: matched,
      quoteWords: Q.nQuote, bibWords: Q.nBib,
      sources: ranked.map(function (r) {
        return { rank: r.rank, id: r.src.id, title: r.src.title, type: r.src.type, url: r.src.url, author: r.src.author,
                 pct: r.pct, words: r.credit, rawWords: r.raw, segments: r.segs.length, srcIndex: r.idx, partial: !!r.src.partial, hits: r.src.hits || 0 };
      }),
      spans: spans
    };
  }

  /** So chéo nhanh giữa hai văn bản: tỷ lệ phần A nằm trong B (containment) */
  function containment(Aprep, Bprep) {
    var setB = Bprep._set || (Bprep._set = new Set(Bprep.keys)), hit = 0, tot = 0;
    for (var i = 0; i < Aprep.keys.length; i++) {
      var bad = false; for (var t = 0; t < Aprep.opt.k; t++) if (Aprep.excl[i + t]) { bad = true; break; }
      if (bad) continue; tot++; if (setB.has(Aprep.keys[i])) hit++;
    }
    return tot ? hit / tot * 100 : 0;
  }

  /** Chọn câu tiêu biểu để tra cứu web */
  function pickQueries(text, n, opt) {
    opt = Object.assign({}, DEFAULTS, opt || {});
    text = nfc(text);
    var ex = exclusionRanges(text, opt);
    var body = ex.bibStart >= 0 ? text.slice(0, ex.bibStart) : text;
    var sents = body.split(/(?<=[.!?…;])\s+|\n+/).map(function (s) { return s.trim(); })
      .filter(function (s) {
        var w = s.split(/\s+/).length;
        return w >= 10 && w <= 60 && !/^[“"«]/.test(s) && /\p{L}/u.test(s) && (s.match(/\d/g) || []).length < s.length * 0.3;
      });
    if (!sents.length) return [];
    var step = Math.max(1, sents.length / n), out = [];
    for (var i = 0; i < sents.length && out.length < n; i += step) {
      var words = sents[Math.floor(i)].replace(/[“”"«»()\[\]]/g, '').split(/\s+/);
      var st = words.length > 16 ? Math.floor((words.length - 14) / 2) : 0;
      out.push(words.slice(st, st + 14).join(' '));
    }
    return out;
  }

  /**
   * Cắt bài thành các cụm L từ liên tiếp (không vượt qua xuống dòng, bỏ trích dẫn & TLTK)
   * để tìm CHÍNH XÁC trên công cụ tìm kiếm – cách Turnitin quét Internet.
   * n = số cụm muốn lấy (rải đều toàn bài); n <= 0 → lấy hết (phủ toàn bài).
   */
  function webChunks(text, n, opt) {
    opt = Object.assign({}, DEFAULTS, opt || {}, { excludeQuotes: true, excludeBib: true });
    var L = opt.chunkWords || 10;
    text = nfc(text);
    var ex = exclusionRanges(text, opt), end = ex.bibStart >= 0 ? ex.bibStart : text.length;
    var re = /\S+/g, m, words = [], qi = 0;
    while ((m = re.exec(text)) && m.index < end) {
      while (qi < ex.quotes.length && ex.quotes[qi][1] <= m.index) qi++;
      var inQ = qi < ex.quotes.length && ex.quotes[qi][0] <= m.index;
      words.push({ w: m[0], s: m.index, e: m.index + m[0].length, q: inQ });
    }
    var wins = [], i = 0;
    while (i + L <= words.length) {
      var seg = words.slice(i, i + L), brk = -1, letters = 0;
      for (var j = 0; j < seg.length; j++) {
        if (seg[j].q || (j && /\n/.test(text.slice(seg[j - 1].e, seg[j].s)))) { brk = seg[j].q ? j + 1 : j; break; }
        if (/\p{L}{2,}/u.test(seg[j].w)) letters++;
      }
      if (brk >= 0) { i += Math.max(1, brk); continue; }   // bắt đầu lại sau chỗ xuống dòng / trích dẫn
      i += L;
      if (letters < L * 0.7) continue;
      var phrase = seg.map(function (x) { return x.w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''); })
        .filter(Boolean).join(' ').replace(/"/g, '');
      if (phrase.split(' ').length >= L - 2) wins.push(phrase);
    }
    if (!n || n <= 0 || n >= wins.length) return wins;
    var out = [], step = wins.length / n;
    for (var k = 0; k < n; k++) out.push(wins[Math.floor(k * step + step / 2)]);
    return out;
  }

  function detectLang(text) {
    var sample = (text || '').slice(0, 5000);
    var vi = (sample.match(/[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/gi) || []).length;
    var letters = (sample.match(/\p{L}/gu) || []).length || 1;
    return vi / letters > 0.03 ? 'vi' : 'en';
  }

  return {
    INDEX_FP: INDEX_FP, DEFAULTS: DEFAULTS, nfc: nfc, stripDiacritics: stripDiacritics,
    tokenize: tokenize, fnv1a: fnv1a, winnow: winnow, indexFingerprint: indexFingerprint,
    prepare: prepare, prepareSource: prepareSource, align: align, analyze: analyze,
    containment: containment, pickQueries: pickQueries, webChunks: webChunks, detectLang: detectLang
  };
});
