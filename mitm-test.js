/*
 * mitm-test.js — Test MITM + Script của Shadowrocket có CHẠY hay không
 *
 * CÁCH TEST (30 giây):
 *   1. Import game-noad-v3.conf, active nó, bật MITM, đã trust CA
 *   2. Mở Safari, vào:  https://httpbin.org/json
 *   3. Kết quả:
 *      - Thấy {"mitm":"OK","ts":...}         => MITM + script CHẠY ĐÚNG
 *      - Vẫn thấy JSON slideshow gốc          => MITM KHÔNG chạy (xem CHAN-DOAN)
 *      - Báo lỗi chứng chỉ / không vào được   => CA chưa trust, hoặc pinning
 *
 * File này KHÔNG can thiệp gì vào quảng cáo, an toàn 100%.
 */

const url = ($request && $request.url) || "";

if (/httpbin\.org|jsonplaceholder\.typicode\.com/.test(url)) {
  $done({
    body: JSON.stringify({
      mitm: "OK",
      message: "Shadowrocket da giai ma TLS va chay script thanh cong",
      url: url,
      ts: new Date().toISOString()
    }),
    headers: { "Content-Type": "application/json; charset=utf-8" }
  });
} else {
  $done({});
}
