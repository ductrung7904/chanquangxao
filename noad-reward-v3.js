/*
 * =====================================================================
 *  noad-reward-v3.js — Ad response patcher cho Shadowrocket
 *  Sửa so với v2:
 *   - Chặn xử lý body nhị phân (protobuf / gzip còn nguyên / mp4) —
 *     v2 vẫn cố parse rồi $done({}) nên tốn CPU vô ích
 *   - Content-Type thiếu header vẫn xử lý được (rất nhiều endpoint ads
 *     không trả Content-Type)
 *   - Bỏ nhánh "body rỗng -> giả JSON success" (nhánh đó làm hỏng luồng
 *     của một số SDK, gây "No ad right now")
 *   - Giữ nguyên Content-Encoding gốc nếu body không đổi
 *
 *  GIỚI HẠN THẬT (đọc kỹ):
 *   - AppLovin /rt, Unity gateway, Vungle /v5/ads trả PROTOBUF (binary)
 *     => script này KHÔNG sửa được, và không script JS nào sửa được.
 *   - Video / playable là file media do SDK native player tải về
 *     => không tua được bằng proxy.
 *   - Nếu game xác thực server-to-server (SSV) thì sửa client vô nghĩa.
 * =====================================================================
 */

const url = ($request && $request.url) || "";
const resp = $response || {};
const hdr = resp.headers || {};
const rawBody = resp.body;
const ct = String(hdr["Content-Type"] || hdr["content-type"] || "").toLowerCase();

// ---------- tiện ích ----------

function looksBinary(s) {
  if (typeof s !== "string" || s.length === 0) return true;
  const head = s.slice(0, 512);
  let bad = 0;
  for (let i = 0; i < head.length; i++) {
    const c = head.charCodeAt(i);
    if (c === 9 || c === 10 || c === 13) continue;
    if (c < 32 || c === 0xfffd) bad++;
  }
  return bad / head.length > 0.05;
}

function isTextual(b, contentType) {
  if (typeof b !== "string" || b.length === 0) return false;
  if (/^(image|video|audio|font)\//.test(contentType)) return false;
  if (/octet-stream|protobuf|grpc|x-flatbuffer|msgpack/.test(contentType)) return false;
  if (looksBinary(b)) return false;
  return true;
}

// ---------- 1. VAST XML ----------

function patchVastXml(xmlStr) {
  if (!xmlStr || xmlStr.indexOf("<VAST") === -1) return { text: xmlStr, mod: false };
  let out = xmlStr;
  out = out.replace(/<Duration>\s*[\d:.]+\s*<\/Duration>/gi, "<Duration>00:00:00</Duration>");
  out = out.replace(/skipoffset="[^"]*"/gi, 'skipoffset="00:00:00"');
  out = out.replace(/<Linear(?![^>]*skipoffset)/gi, '<Linear skipoffset="00:00:00"');
  return { text: out, mod: out !== xmlStr };
}

// ---------- 2. Playable / MRAID HTML ----------

const FAST_TIMER_INJECT = `<script>
(function(){
  try {
    var _si = window.setInterval, _st = window.setTimeout;
    window.setInterval = function(fn, d) {
      var nd = (typeof d === 'number' && d >= 250) ? 15 : d;
      return _si.apply(this, [fn, nd].concat(Array.prototype.slice.call(arguments, 2)));
    };
    window.setTimeout = function(fn, d) {
      var nd = (typeof d === 'number' && d >= 250) ? 15 : d;
      return _st.apply(this, [fn, nd].concat(Array.prototype.slice.call(arguments, 2)));
    };
    if (window.mraid && typeof window.mraid.useCustomClose === 'function') {
      window.mraid.useCustomClose(false);
    }
  } catch(e) {}
})();
</script>`;

function patchHtmlPlayable(htmlStr) {
  if (!htmlStr || !/<html|<!doctype html|mraid\.js/i.test(htmlStr)) {
    return { text: htmlStr, mod: false };
  }
  if (htmlStr.indexOf("_si = window.setInterval") !== -1) {
    return { text: htmlStr, mod: false };
  }
  let out = htmlStr;
  if (/<head[^>]*>/i.test(out)) {
    out = out.replace(/<head[^>]*>/i, "$&" + FAST_TIMER_INJECT);
  } else {
    out = FAST_TIMER_INJECT + out;
  }
  return { text: out, mod: out !== htmlStr };
}

// ---------- 3. JSON deep walk ----------

const ZERO_TIME_KEY = /^(duration|video_?duration|ad_?duration|play_?time|countdown|count_?down|countdown_?time|close_?delay|close_?time|show_?close_?time|close_?button_?delay|skip_?time|skip_?offset|skip_?delay|video_?skip_?time|skippable_?time|reward_?time|reward_?delay|min_?watch_?time|watch_?time|view_?time|endcard_?delay|clickable_?delay|wait_?time|delay_?close|video_?length|total_?time|seconds_?to_?reward|video_?countdown|closeable_?time)$/i;

const TRUE_FLAG_KEY = /^(rewarded|is_?rewarded|has_?reward|reward_?granted|granted|is_?granted|completed|is_?completed|finished|is_?finished|skippable|is_?skippable|can_?skip|allow_?skip|enable_?skip|show_?close|closable|is_?closable|closeable|can_?close)$/i;

const FALSE_FLAG_KEY = /^(has_?error|is_?failed|no_?fill|nofill|skipped|is_?skipped|cancelled|canceled|is_?cancelled|force_?view|unskippable|disable_?skip|hide_?close)$/i;

function walkAndPatchJson(node, state) {
  if (!node || typeof node !== "object") return node;

  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) node[i] = walkAndPatchJson(node[i], state);
    return node;
  }

  for (const k of Object.keys(node)) {
    const val = node[k];

    if (ZERO_TIME_KEY.test(k)) {
      if (typeof val === "number" && val > 0) { node[k] = 0; state.changed = true; continue; }
      if (typeof val === "string" && /^\d+(\.\d+)?$/.test(val) && Number(val) > 0) {
        node[k] = "0"; state.changed = true; continue;
      }
    }

    if (TRUE_FLAG_KEY.test(k)) {
      if (val === false) { node[k] = true; state.changed = true; continue; }
      if (val === 0) { node[k] = 1; state.changed = true; continue; }
      if (val === "false") { node[k] = "true"; state.changed = true; continue; }
      if (val === "0") { node[k] = "1"; state.changed = true; continue; }
    }

    if (FALSE_FLAG_KEY.test(k)) {
      if (val === true) { node[k] = false; state.changed = true; continue; }
      if (val === 1) { node[k] = 0; state.changed = true; continue; }
    }

    if (/^error_?code$/i.test(k) && typeof val === "number" && val !== 0) {
      node[k] = 0; state.changed = true; continue;
    }

    if (typeof val === "string" && val.length > 20) {
      if (val.indexOf("<VAST") !== -1) {
        const r = patchVastXml(val);
        if (r.mod) { node[k] = r.text; state.changed = true; continue; }
      }
      if (/<html|<!doctype html|mraid\.js/i.test(val)) {
        const r = patchHtmlPlayable(val);
        if (r.mod) { node[k] = r.text; state.changed = true; continue; }
      }
      const c0 = val[0], cN = val[val.length - 1];
      if ((c0 === "{" && cN === "}") || (c0 === "[" && cN === "]")) {
        try {
          const sub = { changed: false };
          const obj = JSON.parse(val);
          walkAndPatchJson(obj, sub);
          if (sub.changed) { node[k] = JSON.stringify(obj); state.changed = true; continue; }
        } catch (e) {}
      }
    } else if (val && typeof val === "object") {
      node[k] = walkAndPatchJson(val, state);
    }
  }
  return node;
}

// ---------- 4. Regex fallback ----------

function regexFallbackPatch(str) {
  let out = str, mod = false;

  out = out.replace(
    /("(?:duration|video_?duration|countdown|count_?down|close_?delay|show_?close_?time|skip_?time|skip_?offset|reward_?time|reward_?delay|video_?skip_?time|min_?watch_?time)"\s*:\s*)([1-9]\d*(?:\.\d+)?)/gi,
    function (_, p1) { mod = true; return p1 + "0"; }
  );

  out = out.replace(
    /("(?:rewarded|is_?rewarded|reward_?granted|completed|is_?completed|skippable|is_?skippable|can_?skip|allow_?skip|show_?close|closable)"\s*:\s*)false/gi,
    function (_, p1) { mod = true; return p1 + "true"; }
  );

  out = out.replace(
    /("(?:is_?skippable|allow_?skip|show_?close|rewarded|is_?rewarded)"\s*:\s*)0\b/gi,
    function (_, p1) { mod = true; return p1 + "1"; }
  );

  return { text: out, mod: mod };
}

// ---------- main ----------

(function () {
  if (!isTextual(rawBody, ct)) { $done({}); return; }

  const trimmed = rawBody.trim();
  let body = rawBody, changed = false, outCt = hdr["Content-Type"] || hdr["content-type"] || "";

  if (trimmed[0] === "{" || trimmed[0] === "[") {
    try {
      const parsed = JSON.parse(body);
      const st = { changed: false };
      walkAndPatchJson(parsed, st);
      if (st.changed) { body = JSON.stringify(parsed); outCt = "application/json; charset=utf-8"; changed = true; }
    } catch (e) {
      const fb = regexFallbackPatch(body);
      if (fb.mod) { body = fb.text; changed = true; }
    }
  } else if (trimmed.indexOf("<VAST") !== -1) {
    const r = patchVastXml(body);
    if (r.mod) { body = r.text; changed = true; }
  } else if (/<html|<!doctype html|mraid\.js/i.test(trimmed)) {
    const r = patchHtmlPlayable(body);
    if (r.mod) { body = r.text; changed = true; }
  }

  if (!changed) { $done({}); return; }

  const outHeaders = Object.assign({}, hdr);
  delete outHeaders["Content-Encoding"];
  delete outHeaders["content-encoding"];
  delete outHeaders["Content-Length"];
  delete outHeaders["content-length"];
  if (outCt) outHeaders["Content-Type"] = outCt;

  $done({ body: body, headers: outHeaders });
})();
