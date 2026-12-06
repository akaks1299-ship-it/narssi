// 1시간마다 실행: Tuya(스마트라이프) 5개 기기 + 창원 날씨 -> Firestore 저장
import { TuyaContext } from "@tuya/tuya-connector-nodejs";
import admin from "firebase-admin";

const DEVICES = JSON.parse(process.env.DEVICES);        // [{"id":"xxx","name":"거실"}, ...]
const LAT = process.env.LAT || "35.22";                 // 회성동 근처 (필요시 수정)
const LON = process.env.LON || "128.57";

admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = admin.firestore();

const tuya = new TuyaContext({
  baseUrl: process.env.TUYA_BASE_URL || "https://openapi.tuyaus.com", // 한국은 보통 중국/싱가폴/미국 중 계정 데이터센터에 맞춤
  accessKey: process.env.TUYA_ACCESS_ID,
  secretKey: process.env.TUYA_ACCESS_SECRET,
});

const num = (arr, codes) => arr.find(s => codes.includes(s.code))?.value;

async function readDevice(d) {
  // 신형(iot-03) 경로를 먼저 시도하고, 안 되면 구형 경로로 재시도
  const paths = [`/v1.0/iot-03/devices/${d.id}/status`, `/v1.0/devices/${d.id}/status`, `/v2.0/cloud/thing/${d.id}/shadow/properties`];
  for (const path of paths) {
    try {
      const r = await tuya.request({ path, method: "GET" });
      if (!r.success) { console.error(d.name, path, "code:", r.code, "msg:", r.msg); continue; }
      const list = Array.isArray(r.result) ? r.result : (r.result?.properties ?? []);
      console.log(d.name, path, "->", JSON.stringify(list));   // 실제 코드명 확인용
      if (!list.length) continue;                              // 빈 응답이면 다음 경로 시도
      const t = num(list, ["va_temperature", "temp_current", "temperature"]);
      const h = num(list, ["va_humidity", "humidity_value", "humidity"]);
      // 대부분 0.1 단위 정수로 옴 (예: 235 -> 23.5). 기기별로 다르면 /10 조정
      return { name: d.name, t: t == null ? null : t / 10, h: h ?? null };
    } catch (e) { console.error(d.name, path, e.message); }
  }
  return { name: d.name, t: null, h: null };
}

async function readWeather() {
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}&current=temperature_2m,relative_humidity_2m&timezone=Asia%2FSeoul`;
  const j = await (await fetch(u)).json();
  return { t: j.current.temperature_2m, h: j.current.relative_humidity_2m };
}

const now = new Date();
const kst = new Date(now.getTime() + 9 * 3600e3).toISOString().slice(0, 13); // 예: 2026-12-06T14
const devices = await Promise.all(DEVICES.map(readDevice));
const weather = await readWeather();
if (devices.every(d => d.t == null && d.h == null)) { console.error("모든 기기 값이 비어 있어 저장하지 않습니다."); process.exit(1); }

await db.collection("readings").doc(kst).set({
  ts: admin.firestore.Timestamp.fromDate(now),
  devices: Object.fromEntries(devices.map((d, i) => [`d${i}`, d])),
  weather,
});
console.log("saved", kst, JSON.stringify({ devices, weather }));
