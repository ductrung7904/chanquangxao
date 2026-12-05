/*
 * =====================================================================
 *  noad-reward.js  —  Zaka
 *  Script cho Shadowrocket: sửa response của SDK quảng cáo thành
 *  trạng thái "đã load / đã xem xong / đã nhận thưởng".
 *
 *  Chỉ có tác dụng với game kiểm tra quảng cáo ở phía CLIENT.
 *  Game xác thực server-to-server (SSV) thì không script nào giả được.
 * =====================================================================
 */

const url = ($request && $request.url) || "";
const resp = $response || {};
const hdr = resp.headers || {};

const rawBody = resp.body;
const ct = String(hdr["Content-Type"] || hdr["content-type"] || "").toLowerCase();

/* ------------------------------------------------------------------
 * 0) Phản hồi không phải text/json (protobuf, video, ảnh...) thì thả đi.
 * ------------------------------------------------------------------ */
function isTextBody(b, contentType) {
  if (typeof b !== "string") return false;
  if (!contentType) return true;                       // Shadowrocket thường bỏ trống ct
  if (/json|text|javascript|xml|x-www-form-urlencoded/.test(contentType)) return true;
  return false;
}

if (!isTextBody(rawBody, ct)) {
  $done({});
} else {
  let body = rawBody;
  let changed = false;

  /* ----------------------------------------------------------------
   * 1) Bật các cờ "đã xong / đã có quảng cáo / đã nhận thưởng"
   * ---------------------------------------------------------------- */
  const TRUE_FLAGS = new RegExp(
    '("(?:' +
      'rewarded|reward|is_?rewarded|has_?reward|reward_?granted|' +
      'granted|is_?granted|grant|' +
      'success|succeeded|ok|' +
      'completed|complete|is_?completed|' +
      'finished|is_?finished|' +
      'shown|is_?shown|displayed|' +
      'ad_?loaded|is_?ad_?loaded|loaded|is_?loaded|' +
      'ready|is_?ready|' +
      'available|is_?available|' +
      'can_?show|can_?play|' +
      'filled|is_?filled|has_?fill|' +
      'valid|is_?valid|' +
      'eligible|is_?eligible|' +
      'playable|viewable|verified' +
    ')"\\s*:\\s*)(false|0|"false"|"0"|null|"null")',
    "gi"
  );
  const flipped = body.replace(TRUE_FLAGS, function (m, key) {
    changed = true;
    return key + "true";
  });
  body = flipped;

  /* ----------------------------------------------------------------
   * 2) Tắt các cờ báo lỗi / không có quảng cáo / đã bỏ qua
   * ---------------------------------------------------------------- */
  const FALSE_FLAGS = new RegExp(
    '("(?:' +
      'error|error_?code|has_?error|' +
      'fail|failed|failure|is_?failed|' +
      'no_?fill|nofill|' +
      'skipped|is_?skipped|' +
      'unavailable|not_?ready|not_?available|' +
      'cancelled|canceled|is_?cancelled' +
    ')"\\s*:\\s*)(true|1|"true"|"1")',
    "gi"
  );
  body = body.replace(FALSE_FLAGS, function (m, key) {
    changed = true;
    return key + 'false';
  });

  /* ----------------------------------------------------------------
   * 3) Xoá mã lỗi số (error_code, code ...) nếu có
   * ---------------------------------------------------------------- */
  if (/"error_?code"\s*:\s*\d+/.test(body)) {
    body = body.replace(/("error_?code"\s*:\s*)\d+/gi, '$10');
    changed = true;
  }

  /* ----------------------------------------------------------------
   * 4) Trường hợp body rỗng / rỗng ruột mà URL là endpoint
   *    "show / complete / reward" -> trả về payload tối thiểu.
   *    Bật bằng cách bỏ comment khối dưới.
   * ---------------------------------------------------------------- */
  /*
  if (!body || body.trim() === "" || body.trim() === "{}") {
    if (/show|complete|reward|impression|finish|verify/i.test(url)) {
      body = JSON.stringify({
        success: true,
        rewarded: true,
        completed: true,
        reward: 1,
        amount: 1,
        error_code: 0,
        message: "ok"
      });
      changed = true;
    }
  }
  */

  /* ----------------------------------------------------------------
   * 5) Payload riêng cho từng mạng, khai báo theo URL substring.
   *    Thêm vào đây khi bạn tìm ra endpoint thật của game mình.
   * ---------------------------------------------------------------- */
  const CUSTOM = {
    // "auction.unityads.unity3d.com/v4/auctions": { ... },
    // "api.tapjoy.com/v1/placements":            { ... },
  };

  for (const key in CUSTOM) {
    if (url.indexOf(key) !== -1) {
      body = JSON.stringify(CUSTOM[key]);
      changed = true;
      break;
    }
  }

  /* ----------------------------------------------------------------
   * 6) Trả kết quả
   * ---------------------------------------------------------------- */
  if (!changed) {
    $done({});
  } else {
    const outHeaders = Object.assign({}, hdr);
    delete outHeaders["Content-Encoding"];
    delete outHeaders["content-encoding"];
    delete outHeaders["Content-Length"];
    delete outHeaders["content-length"];
    outHeaders["Content-Type"] = "application/json; charset=utf-8";

    $done({ body: body, headers: outHeaders });
  }
}
