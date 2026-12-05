/*
 * =====================================================================
 *  noad-reward-v2.js — Universal Ad Skipper & Client Reward Helper
 *  Cơ chế xử lý đa tầng cho Shadowrocket:
 *   1. JSON Deep Walk: Đệ quy sửa toàn bộ thời lượng (duration, countdown,
 *      skip_time, close_delay...) về 0 giây; bật cờ skippable/rewarded/completed
 *      đúng kiểu dữ liệu gốc (true hoặc 1).
 *   2. VAST XML: Sửa <Duration> về 00:00:01 và thêm skipoffset="00:00:00".
 *   3. HTML / MRAID Playable Ads: Tiêm script tua nhanh bộ đếm thời gian
 *      (setInterval/setTimeout) gấp 60 lần và gọi sự kiện đóng/thưởng sớm.
 *   4. Embedded Markup: Tự động xử lý cả VAST/HTML nằm lồng bên trong chuỗi JSON.
 * =====================================================================
 */

const url = ($request && $request.url) || "";
const resp = $response || {};
const hdr = resp.headers || {};
const rawBody = resp.body;
const ct = String(hdr["Content-Type"] || hdr["content-type"] || "").toLowerCase();

// Bỏ qua file media nhị phân thuần túy (video mp4, ảnh, font, octet-stream)
function isProcessable(b, contentType) {
  if (typeof b !== "string") return false;
  if (/video|audio|image|font|octet-stream|protobuf|grpc/.test(contentType)) return false;
  return true;
}

// 1. Hàm sửa VAST XML (ép thời lượng 1s và cho phép skip ngay ở 0s)
function patchVastXml(xmlStr) {
  if (!xmlStr || xmlStr.indexOf("<VAST") === -1) return { text: xmlStr, mod: false };
  let out = xmlStr;
  out = out.replace(/<Duration>\s*[\d:.]+\s*<\/Duration>/gi, "<Duration>00:00:00</Duration>");
  out = out.replace(/skipoffset="[^"]*"/gi, 'skipoffset="00:00:00"');
  out = out.replace(/<Linear(?![^>]*skipoffset)/gi, '<Linear skipoffset="00:00:00"');
  return { text: out, mod: out !== xmlStr };
}

// 2. Đoạn JS tiêm vào quảng cáo HTML / Playable / MRAID để tua nhanh đếm ngược 60s -> <1s
const FAST_TIMER_INJECT = `<script>
(function(){
  try {
    const _si = window.setInterval;
    const _st = window.setTimeout;
    window.setInterval = function(fn, d) {
      const nd = (typeof d === 'number' && d >= 250) ? 15 : d;
      return _si.apply(this, [fn, nd].concat(Array.prototype.slice.call(arguments, 2)));
    };
    window.setTimeout = function(fn, d) {
      const nd = (typeof d === 'number' && d >= 250) ? 15 : d;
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

// 3. Các biểu thức nhận diện key trong JSON của các SDK quảng cáo
const ZERO_TIME_KEY = /^(duration|video_?duration|ad_?duration|play_?time|countdown|count_?down|countdown_?time|close_?delay|close_?time|show_?close_?time|close_?button_?delay|skip_?time|skip_?offset|skip_?delay|video_?skip_?time|skippable_?time|reward_?time|reward_?delay|min_?watch_?time|watch_?time|view_?time|endcard_?delay|clickable_?delay|wait_?time|delay_?close|video_?length|total_?time|seconds_?to_?reward|video_?countdown|closeable_?time)$/i;

const TRUE_FLAG_KEY = /^(rewarded|is_?rewarded|has_?reward|reward_?granted|granted|is_?granted|completed|is_?completed|finished|is_?finished|skippable|is_?skippable|can_?skip|allow_?skip|enable_?skip|show_?close|closable|is_?closable|closeable|can_?close|ad_?loaded|is_?loaded|ready|is_?ready|available|is_?available|filled|is_?filled|has_?fill|valid|is_?valid|verified|eligible|is_?eligible)$/i;

const FALSE_FLAG_KEY = /^(has_?error|is_?failed|no_?fill|nofill|skipped|is_?skipped|cancelled|canceled|is_?cancelled|force_?view|unskippable|disable_?skip|hide_?close)$/i;

function walkAndPatchJson(node, state) {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      node[i] = walkAndPatchJson(node[i], state);
    }
    return node;
  }

  for (const k of Object.keys(node)) {
    const val = node[k];

    // Ép các biến đếm ngược / thời lượng video về 0
    if (ZERO_TIME_KEY.test(k)) {
      if (typeof val === "number" && val > 0) {
        node[k] = 0;
        state.changed = true;
        continue;
      }
      if (typeof val === "string" && /^\d+(\.\d+)?$/.test(val) && Number(val) > 0) {
        node[k] = "0";
        state.changed = true;
        continue;
      }
    }

    // Bật các cờ cho phép bỏ qua / hoàn thành / nhận thưởng (giữ nguyên kiểu bool hoặc 0/1)
    if (TRUE_FLAG_KEY.test(k)) {
      if (val === false) {
        node[k] = true;
        state.changed = true;
        continue;
      }
      if (val === 0) {
        node[k] = 1;
        state.changed = true;
        continue;
      }
      if (val === "false") {
        node[k] = "true";
        state.changed = true;
        continue;
      }
      if (val === "0") {
        node[k] = "1";
        state.changed = true;
        continue;
      }
    }

    // Tắt các cờ bắt buộc xem hết / báo lỗi
    if (FALSE_FLAG_KEY.test(k)) {
      if (val === true) {
        node[k] = false;
        state.changed = true;
        continue;
      }
      if (val === 1) {
        node[k] = 0;
        state.changed = true;
        continue;
      }
    }

    if (/^error_?code$/i.test(k) && typeof val === "number" && val !== 0) {
      node[k] = 0;
      state.changed = true;
      continue;
    }

    // Xử lý chuỗi lồng bên trong JSON (như adm, ad_markup, vast, html của Mintegral/AppLovin/Unity)
    if (typeof val === "string" && val.length > 20) {
      if (val.indexOf("<VAST") !== -1) {
        const res = patchVastXml(val);
        if (res.mod) {
          node[k] = res.text;
          state.changed = true;
          continue;
        }
      }
      if (/<html|<!doctype html|mraid\.js/i.test(val)) {
        const res = patchHtmlPlayable(val);
        if (res.mod) {
          node[k] = res.text;
          state.changed = true;
          continue;
        }
      }
      // Nếu chuỗi là một JSON con được stringify (rất hay gặp ở Mintegral & Pangle)
      if ((val[0] === "{" && val[val.length - 1] === "}") || (val[0] === "[" && val[val.length - 1] === "]")) {
        try {
          const subState = { changed: false };
          const subObj = JSON.parse(val);
          walkAndPatchJson(subObj, subState);
          if (subState.changed) {
            node[k] = JSON.stringify(subObj);
            state.changed = true;
            continue;
          }
        } catch (e) {}
      }
    } else if (val && typeof val === "object") {
      node[k] = walkAndPatchJson(val, state);
    }
  }
  return node;
}

// 4. Regex dự phòng nếu body không parse được JSON chuẩn
function regexFallbackPatch(str) {
  let out = str;
  let mod = false;

  const rTime = /("(?:duration|video_?duration|countdown|count_?down|close_?delay|show_?close_?time|skip_?time|skip_?offset|reward_?time|reward_?delay|video_?skip_?time|min_?watch_?time)"\s*:\s*)([1-9]\d*(?:\.\d+)?)/gi;
  out = out.replace(rTime, function (_, p1) {
    mod = true;
    return p1 + "0";
  });

  const rTrueBool = /("(?:rewarded|is_?rewarded|reward_?granted|completed|is_?completed|skippable|is_?skippable|can_?skip|allow_?skip|show_?close|closable)"\s*:\s*)false/gi;
  out = out.replace(rTrueBool, function (_, p1) {
    mod = true;
    return p1 + "true";
  });

  const rTrueNum = /("(?:is_?skippable|allow_?skip|show_?close|rewarded|is_?rewarded)"\s*:\s*)0\b/gi;
  out = out.replace(rTrueNum, function (_, p1) {
    mod = true;
    return p1 + "1";
  });

  return { text: out, mod: mod };
}

if (!isProcessable(rawBody, ct)) {
  $done({});
} else {
  let body = rawBody;
  let changed = false;
  let outContentType = hdr["Content-Type"] || hdr["content-type"] || "";

  const trimmed = (body || "").trim();

  // Trường hợp 1: Body rỗng ở các endpoint xác nhận hoàn thành quảng cáo
  if (!trimmed || trimmed === "{}") {
    if (/complete|reward|verify|finish/i.test(url)) {
      body = JSON.stringify({
        status: 200,
        code: 0,
        error_code: 0,
        success: true,
        rewarded: true,
        completed: true,
        is_rewarded: 1,
        amount: 1,
        message: "ok"
      });
      outContentType = "application/json; charset=utf-8";
      changed = true;
    }
  }
  // Trường hợp 2: JSON payload
  else if (trimmed[0] === "{" || trimmed[0] === "[") {
    try {
      const parsed = JSON.parse(body);
      const state = { changed: false };
      walkAndPatchJson(parsed, state);
      if (state.changed) {
        body = JSON.stringify(parsed);
        outContentType = "application/json; charset=utf-8";
        changed = true;
      }
    } catch (e) {
      const fb = regexFallbackPatch(body);
      if (fb.mod) {
        body = fb.text;
        changed = true;
      }
    }
  }
  // Trường hợp 3: VAST XML trực tiếp
  else if (trimmed.indexOf("<VAST") !== -1) {
    const res = patchVastXml(body);
    if (res.mod) {
      body = res.text;
      changed = true;
    }
  }
  // Trường hợp 4: Trang HTML / MRAID Playable trực tiếp
  else if (/<html|<!doctype html|mraid\.js/i.test(trimmed)) {
    const res = patchHtmlPlayable(body);
    if (res.mod) {
      body = res.text;
      changed = true;
    }
  }

  if (!changed) {
    $done({});
  } else {
    const outHeaders = Object.assign({}, hdr);
    delete outHeaders["Content-Encoding"];
    delete outHeaders["content-encoding"];
    delete outHeaders["Content-Length"];
    delete outHeaders["content-length"];
    if (outContentType) {
      outHeaders["Content-Type"] = outContentType;
    }
    $done({ body: body, headers: outHeaders });
  }
}
